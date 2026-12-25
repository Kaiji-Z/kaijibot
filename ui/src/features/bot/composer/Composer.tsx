import { ArrowUp, Mic, Paperclip, Slash, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { useMemo } from "react";
import { useGatewayConnection } from "../../../app/useGatewayConnection.ts";
import {
  searchChatCommands,
  THINK_LEVELS,
  type ChatCommand,
} from "../../../domain/chat-commands.ts";
import { useI18n } from "../../../i18n/index.ts";
import { abortChat, sendChat } from "../../../rpc/chat.ts";
import { patchSession, resetSession, sendSession, steerSession } from "../../../rpc/sessions.ts";
import {
  fetchConfiguredProviders,
  fetchModelsCatalog,
  type ModelCatalogEntry,
} from "../../../rpc/system-data.ts";
import { draftOf, type ComposerDraft } from "../../../state/draftStore.ts";
import { useStores } from "../../../state/stores-context.tsx";
import { modelRefOf, providerIdsOf, providerOfRef } from "../../model-config/model-fields.ts";
import {
  buildApiAttachments,
  blobToBase64Content,
  readAttachmentFile,
  type Attachment,
} from "./attachments.ts";
import { VoiceRecorder } from "./recorder.ts";

// The composer (spec 5.6): one text box, three send modes (idle → chat.send, running → 补一句
// by default with 排队 one chip away), the `/` command panel (local commands handled here,
// pass-through sent verbatim), and the model / thinking chips behind sessions.patch. A failed
// send puts the text back in the box with an inline error — nothing is lost. `/reset` clears
// the context, so it asks first: the first send arms an inline confirm, the second clears.
//
// Shape: a card that holds the text and the send button, with a small toolbar on its bottom
// edge. The slash commands and the model picker open as a popover above the card. Bots work
// together through rooms only (operator decision 2026-12-22): there is no @ handoff here.

export type ComposerMode = "send" | "steer" | "queue";

export type SendOutcome =
  | { kind: "sent" }
  | { kind: "new-topic" }
  | { kind: "reset" }
  /** Nothing went out: the box keeps its text (a confirm is waiting for the second tap). */
  | { kind: "held" }
  | { kind: "failed"; error: string };

function isComposerMode(value: string | undefined): value is ComposerMode {
  return value === "send" || value === "steer" || value === "queue";
}

/** What becomes of a message that starts a turn (spec §14.5 发出即显示). */
export type SubmitPhase = "sending" | "sent" | "failed";

export type SubmitInfo = {
  text: string;
  /** This send's own id — the same string is its `chat.send` idempotency key. */
  sendId: string;
  /** The run the gateway started for it; null when the request does not say. */
  runId: string | null;
  /** A steer: it joins the turn in progress instead of starting one. */
  steer: boolean;
};

/** Enter sends on a keyboard; a phone keyboard keeps Enter as a line break (the button sends). */
function enterSends(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia("(pointer: fine)").matches;
}

function newSendId(): string {
  return `ui-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/** `chat.send`'s run is the caller's idempotency key; the answer says so too. */
function runIdOf(answer: unknown, fallback: string): string {
  const runId = (answer as { runId?: unknown } | null)?.runId;
  return typeof runId === "string" && runId ? runId : fallback;
}

/** One row of the model picker: the catalog entry plus the `provider/model` it is picked by. */
type ModelOption = { ref: string; model: ModelCatalogEntry };

/**
 * `models.list` without the full catalog is the bot's model allowlist — but an install without
 * one gets the gateway's whole catalog instead (1,727 models over 46 providers, measured
 * 2026-12-22), which nobody picks from. Past this size the picker keeps only `keep` providers
 * (the ones that hold a key, and the ones the session and the bot run on).
 */
const WHOLE_CATALOG_FLOOR = 60;

/** The catalog in provider groups, each in the gateway's own order (first appearance). */
function modelOptionsOf(catalog: ModelCatalogEntry[], keep: readonly string[] = []): ModelOption[] {
  const shown =
    keep.length > 0 ? catalog.filter((model) => keep.includes(model.provider ?? "")) : catalog;
  // A keep list that matches nothing (a provider the catalog does not know) must not empty the
  // picker.
  const list = keep.length > 0 && shown.length === 0 ? catalog : shown;
  return providerIdsOf(list).flatMap((provider) =>
    list
      .filter((model) => (model.provider ?? "") === provider)
      .map((model) => ({ ref: modelRefOf(model), model })),
  );
}

export function Composer({
  sessionKey,
  botName,
  running,
  model,
  defaultModel,
  thinkingLevel,
  onSend,
  onSubmit,
  onNewTopic,
  onReset,
}: {
  sessionKey: string;
  botName: string;
  running: boolean;
  /** What the next turn will run on: the session's own model, else the bot's configured one. */
  model?: string;
  /** The bot's configured model — what the picker's 「恢复默认」 returns to. */
  defaultModel?: string;
  /** The session's thinking level as the gateway holds it (`/think`, `sessions.patch`). */
  thinkingLevel?: string;
  onSend: (text: string) => void;
  /** A message that starts a turn, heard as it leaves, as the gateway takes it, or as it fails.
   *  A listener gets the message on the timeline at once: the box empties when it leaves and
   *  takes the words back when the gateway does not take them. */
  onSubmit?: (phase: SubmitPhase, info: SubmitInfo) => void;
  onNewTopic: () => void;
  /** The context was cleared (`/reset` after its confirm). */
  onReset?: () => void;
}) {
  const { t } = useI18n();
  const connection = useGatewayConnection();
  // What is in hand belongs to THIS conversation (spec §14.4): the draft store keeps it by
  // session key, so another one opens with its own (or nothing), and coming back finds it as
  // it was. Every write names the key it belongs to — a send that finishes after the page moved
  // on clears the draft it was sent from, not the new conversation's.
  const drafts = useStores().drafts;
  const draft = drafts((state) => state.byKey[sessionKey]);
  const text = draft?.text ?? "";
  const mode: ComposerMode = draft && isComposerMode(draft.mode) ? draft.mode : "steer";
  // The session's thinking level and model as the gateway holds them — the page hands the
  // session row down, and the row follows every pick through `sessions.changed` (operator
  // 2026-12-22: the chips must say what the next turn really runs on, after a reload too).
  // A session without a level of its own runs the auto router.
  const think = thinkingLevel ?? "auto";
  const currentModel = model ?? null;
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [panel, setPanel] = useState(false);
  const [thinkOpen, setThinkOpen] = useState(false);
  /** The model picker's popover; its catalog is fetched the first time it opens. */
  const [modelOpen, setModelOpen] = useState(false);
  const [modelCatalog, setModelCatalog] = useState<ModelCatalogEntry[] | null>(null);
  /** The providers the picker shows when the catalog came back whole (see WHOLE_CATALOG_FLOOR). */
  const [modelKeep, setModelKeep] = useState<readonly string[]>([]);
  const [modelFailed, setModelFailed] = useState<string | null>(null);
  /** `/reset` was sent once: the inline confirm is showing until 清空 or 取消. */
  const [resetArmed, setResetArmed] = useState(false);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [recording, setRecording] = useState(false);
  const setDraft = (key: string, partial: Partial<ComposerDraft>) => {
    drafts.getState().patch(key, partial);
  };
  const setText = (value: string | ((current: string) => string)) => {
    const current = draftOf(drafts.getState(), sessionKey).text;
    setDraft(sessionKey, { text: typeof value === "function" ? value(current) : value });
  };
  const setMode = (value: ComposerMode) => setDraft(sessionKey, { mode: value });
  const recorderRef = useRef<VoiceRecorder | null>(null);
  /** The conversation a recording in progress belongs to; its words go back to that one's box. */
  const recorderKeyRef = useRef<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  /** The confirm's safe answer: the question takes the keyboard and offers 取消 first. */
  const resetCancelRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (resetArmed) {
      resetCancelRef.current?.focus();
    }
  }, [resetArmed]);

  // Files picked and an error shown belong to the conversation they happened in: another one
  // starts with none of them (the box's own draft is kept per conversation by the store).
  const seenKey = useRef(sessionKey);
  useEffect(() => {
    if (seenKey.current !== sessionKey) {
      seenKey.current = sessionKey;
      setAttachments([]);
      setError(null);
      setPanel(false);
      setThinkOpen(false);
      setModelOpen(false);
      setResetArmed(false);
    }
  }, [sessionKey]);

  // The field starts two lines tall and grows with its text, up to the cap the CSS sets.
  useLayoutEffect(() => {
    const input = inputRef.current;
    if (!input) {
      return;
    }
    input.style.height = "auto";
    input.style.height = `${input.scrollHeight}px`;
  }, [text]);

  const pickFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) {
      return;
    }
    try {
      const next = await Promise.all([...files].slice(0, 4).map(readAttachmentFile));
      setAttachments((current) => [...current, ...next].slice(0, 4));
    } catch (cause) {
      setError(String(cause).slice(0, 200));
    }
  };

  const transcribe = async (blob: Blob, key: string) => {
    try {
      const { audioBase64, mimeType } = await blobToBase64Content(blob);
      const response = await connection.request<{ text?: string }>("stt.transcribe", {
        audioBase64,
        ...(mimeType ? { mimeType } : {}),
      });
      const heard = (response.text ?? "").trim();
      if (heard) {
        const current = draftOf(drafts.getState(), key).text;
        setDraft(key, { text: current ? `${current} ${heard}` : heard });
      }
    } catch (cause) {
      setError(String(cause).slice(0, 200));
    }
  };

  const toggleMic = () => {
    if (recording) {
      const recorder = recorderRef.current;
      const recordedFor = recorderKeyRef.current ?? sessionKey;
      recorderRef.current = null;
      recorderKeyRef.current = null;
      setRecording(false);
      if (recorder) {
        void recorder.stop().then((blob) => {
          if (blob) {
            void transcribe(blob, recordedFor);
          }
        });
      }
      return;
    }
    const recorder = new VoiceRecorder({
      onStart: () => setRecording(true),
      onStop: () => setRecording(false),
      onError: (message) => {
        setRecording(false);
        recorderRef.current = null;
        recorderKeyRef.current = null;
        setError(message);
      },
    });
    recorderRef.current = recorder;
    recorderKeyRef.current = sessionKey;
    void recorder.start().then((started) => {
      if (!started) {
        recorderRef.current = null;
        setRecording(false);
      } else {
        setRecording(true);
      }
    });
  };

  // The slash panel (spec §5.6): the input shows the query when it starts with `/`; the toolbar
  // button opens the same panel over whatever is in the box (an empty box lists every command).
  const slashQuery = text.startsWith("/") ? text : "";
  // A typed query narrows the list to the first eight; the toolbar button over an empty box
  // lists every command (the panel itself scrolls).
  const matches = useMemo(
    () =>
      searchChatCommands(slashQuery, (command) => t(command.descKey)).slice(
        0,
        slashQuery ? 8 : undefined,
      ),
    [slashQuery],
  );
  const slashActive = panel;

  const effectiveMode: ComposerMode = running ? mode : "send";

  const applyLocal = async (command: ChatCommand, rest: string): Promise<SendOutcome | null> => {
    if (command.name === "new") {
      await resetSession(connection.request, { key: sessionKey, reason: "new" });
      return { kind: "new-topic" };
    }
    if (command.name === "reset") {
      // Clearing the context cannot be taken back: the first send only arms the confirm.
      setResetArmed(true);
      return { kind: "held" };
    }
    if (command.name === "stop") {
      // /stop is the step bar's stop twin (§5.11): no runId → the gateway aborts every run
      // of the session (it used to fall through here and silently send nothing).
      await abortChat(connection.request, { sessionKey });
      return { kind: "sent" };
    }
    if (command.name === "model") {
      const next = rest.trim();
      if (!next) {
        return { kind: "failed", error: t("composer.modelUsage") };
      }
      // The row follows through `sessions.changed`; the request names this conversation.
      await patchSession(connection.request, { key: sessionKey, model: next });
      return { kind: "sent" };
    }
    if (command.name === "think") {
      const level = rest.trim().toLowerCase();
      if (!level || !THINK_LEVELS.includes(level as (typeof THINK_LEVELS)[number])) {
        return {
          kind: "failed",
          error: t("composer.thinkLevels", { levels: THINK_LEVELS.join("/") }),
        };
      }
      await patchSession(connection.request, { key: sessionKey, thinkingLevel: level });
      return { kind: "sent" };
    }
    return null;
  };

  /** 清空: the second tap on `/reset`. The words belong to the conversation they were typed in. */
  const confirmReset = async () => {
    const key = sessionKey;
    setResetArmed(false);
    setBusy(true);
    setError(null);
    try {
      await resetSession(connection.request, { key, reason: "reset" });
      setDraft(key, { text: "" });
      onReset?.();
    } catch (cause) {
      setError(String(cause).slice(0, 200));
    } finally {
      setBusy(false);
      inputRef.current?.focus();
    }
  };
  /** 取消: the question goes and the keyboard is back in the box, where the words still are. */
  const cancelReset = () => {
    setResetArmed(false);
    inputRef.current?.focus();
  };

  // The model picker: the gateway's allowlisted catalog (`models.list`), fetched once per
  // composer the first time the chip opens. One of them patches the session — the same call
  // `/model` makes — and 「恢复默认」 clears the session's own model with an explicit null.
  const modelOptions = useMemo(
    () => (modelCatalog ? modelOptionsOf(modelCatalog, modelKeep) : []),
    [modelCatalog, modelKeep],
  );
  const openModelPicker = () => {
    const opening = !modelOpen;
    setModelOpen(opening);
    setPanel(false);
    // Every OPEN retries a failed pull: one refusal used to close the picker for the page's
    // lifetime — the error stayed and nothing asked again (review 2026-12-23).
    if (opening && modelCatalog === null) {
      setModelFailed(null);
      const runningOn = [currentModel, defaultModel]
        .map((ref) => providerOfRef(ref))
        .filter((provider) => provider !== "");
      fetchModelsCatalog(connection.request, false)
        .then(async (catalog) => {
          setModelCatalog(catalog);
          if (catalog.length <= WHOLE_CATALOG_FLOOR) {
            return;
          }
          // The whole catalog came back: keep the providers that hold a key and the ones this
          // session and the bot run on. Without the status call that is still the latter two,
          // and a keep list the catalog does not match shows everything (modelOptionsOf).
          const configured = await fetchConfiguredProviders(connection.request).catch(
            () => [] as string[],
          );
          setModelKeep([...new Set([...runningOn, ...configured])]);
        })
        .catch((cause: unknown) => setModelFailed(String(cause).slice(0, 200)));
    }
  };
  const pickModel = async (ref: string) => {
    // The request names the conversation the pick was made in; the row follows it through
    // `sessions.changed`.
    const pickedFor = sessionKey;
    setModelOpen(false);
    setBusy(true);
    setError(null);
    try {
      await patchSession(connection.request, { key: pickedFor, model: ref });
    } catch (cause) {
      setError(String(cause).slice(0, 200));
    } finally {
      setBusy(false);
    }
  };
  const pickDefaultModel = async () => {
    const pickedFor = sessionKey;
    setModelOpen(false);
    setBusy(true);
    setError(null);
    try {
      await patchSession(connection.request, { key: pickedFor, model: null });
    } catch (cause) {
      setError(String(cause).slice(0, 200));
    } finally {
      setBusy(false);
    }
  };
  /** One of the thinking chips: the same call `/think` makes. A refused level says so inline —
   *  the chip used to swallow the failure and still show the pick. */
  const pickThink = async (level: string) => {
    const pickedFor = sessionKey;
    setThinkOpen(false);
    setBusy(true);
    setError(null);
    try {
      await patchSession(connection.request, { key: pickedFor, thinkingLevel: level });
    } catch (cause) {
      setError(String(cause).slice(0, 200));
    } finally {
      setBusy(false);
    }
  };

  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    const raw = text.trim();
    if (!raw || busy) {
      return;
    }
    setBusy(true);
    setError(null);
    // The panel has served its purpose once something went out; typing "/" reopens it.
    setPanel(false);
    // The words belong to the conversation they were typed in; every write below names it, so a
    // send that finishes after the page moved on empties that box, not the new conversation's.
    const key = sessionKey;
    // A message is on the timeline from the moment it leaves (spec §14.5) when the page
    // listens: `sending` before the request, `sent` with the run it started, `failed` when the
    // gateway did not take it — then the words come back to the box.
    const attachmentsAtSend = attachments;
    const announce = (phase: SubmitPhase, sendId: string, runId: string | null, steer: boolean) => {
      if (!onSubmit) {
        return;
      }
      onSubmit(phase, { text: raw, sendId, runId, steer });
      if (phase === "sending") {
        setAttachments([]);
        setDraft(key, { text: "" });
      } else if (phase === "failed") {
        setAttachments(attachmentsAtSend);
        const left = draftOf(drafts.getState(), key).text;
        setDraft(key, { text: left.trim() ? left : raw });
      }
    };
    /**
     * The request of a message that starts — or joins — a turn, announced around; a send's id
     * is its idempotency key.
     */
    const dispatch = async (
      send: (idempotencyKey: string) => Promise<unknown>,
      known: { runId: boolean; steer: boolean },
    ) => {
      const sendId = newSendId();
      announce("sending", sendId, null, known.steer);
      let answer: unknown;
      try {
        answer = await send(sendId);
      } catch (cause) {
        announce("failed", sendId, null, known.steer);
        throw cause;
      }
      announce("sent", sendId, known.runId ? runIdOf(answer, sendId) : null, known.steer);
    };
    try {
      // Only chat.send carries attachments (sessions.steer/send have no field).
      const apiAttachments = buildApiAttachments(attachments);
      if (raw.startsWith("/")) {
        const [name, ...restParts] = raw.slice(1).split(/\s+/);
        // Typed in any case: `/Reset` is `/reset`. The lookup used to be exact, so a capitalized
        // local command missed and left as chat text (review 2026-12-23).
        const command = searchChatCommands(name ?? "").find(
          (entry) => entry.name === (name ?? "").toLowerCase(),
        );
        const rest = restParts.join(" ");
        if (command?.local) {
          const outcome = await applyLocal(command, rest);
          if (outcome?.kind === "failed") {
            setError(outcome.error);
            return;
          }
          if (outcome?.kind === "held") {
            // The confirm is showing; the words stay in the box until the second tap.
            return;
          }
          setResetArmed(false);
          setDraft(key, { text: "" });
          if (outcome?.kind === "new-topic") {
            onNewTopic();
          }
          return;
        }
        // Pass-through: the gateway's executor runs it — through chat.send, the one request
        // that carries attachments. A picked image used to vanish from here without a word.
        await dispatch(
          (idempotencyKey) =>
            sendChat(connection.request, {
              sessionKey,
              message: raw,
              idempotencyKey,
              ...(apiAttachments ? { attachments: apiAttachments } : {}),
            }),
          { runId: true, steer: false },
        );
        setDraft(key, { text: "" });
        onSend(raw);
        return;
      }
      // Steer or queue with a picked image would lose it, so it refuses and keeps the draft
      // intact.
      if (apiAttachments && effectiveMode !== "send") {
        setError(t("composer.attachmentsSendOnly"));
        return;
      }
      if (effectiveMode === "send") {
        await dispatch(
          (idempotencyKey) =>
            sendChat(connection.request, {
              sessionKey,
              message: raw,
              idempotencyKey,
              ...(apiAttachments ? { attachments: apiAttachments } : {}),
            }),
          { runId: true, steer: false },
        );
        onSend(raw);
      } else if (effectiveMode === "steer") {
        // A steer joins the turn in progress: it starts no turn of its own, so none is queued
        // for it — but its words are on the timeline from the moment they leave.
        await dispatch(() => steerSession(connection.request, { key: sessionKey, message: raw }), {
          runId: false,
          steer: true,
        });
        onSend(raw);
      } else {
        // A queued message runs after the current turn; the request names no run.
        await dispatch(() => sendSession(connection.request, { key: sessionKey, message: raw }), {
          runId: false,
          steer: false,
        });
        onSend(raw);
      }
      setAttachments([]);
      setDraft(key, { text: "" });
    } catch (cause) {
      setError(String(cause).slice(0, 200));
      // The text stays in the box.
    } finally {
      setBusy(false);
    }
  };

  const pickCommand = (command: ChatCommand) => {
    setText(`/${command.name} `);
    setPanel(false);
    inputRef.current?.focus();
  };

  const sendLabel = running ? t(`action.${effectiveMode}`) : t("action.send");

  return (
    <div className="composer" data-testid="composer">
      <div className="composer__stack">
        <div className="composer__deck">
          {slashActive ? (
            <div className="composer__panel" role="listbox" aria-label={t("composer.panelLabel")}>
              {matches.map((command) => (
                <button
                  key={command.name}
                  type="button"
                  role="option"
                  aria-selected={false}
                  className="composer__command"
                  onClick={() => pickCommand(command)}
                >
                  <span className="composer__command-name">/{command.name}</span>
                  <span className="composer__command-desc">{t(command.descKey)}</span>
                </button>
              ))}
              {matches.length === 0 ? (
                <div className="composer__command">{t("composer.noMatch")}</div>
              ) : null}
            </div>
          ) : null}
          {modelOpen ? (
            <div
              className="composer__panel composer__panel--models"
              role="listbox"
              aria-label={t("composer.modelPickerLabel")}
              data-testid="model-picker"
            >
              {modelFailed ? (
                <div className="composer__command" role="alert">
                  {t("composer.modelLoadFailed", { error: modelFailed })}
                </div>
              ) : null}
              {modelCatalog === null && modelFailed === null ? (
                <div className="composer__command">{t("info.loading")}</div>
              ) : null}
              {modelCatalog !== null && modelOptions.length === 0 ? (
                <div className="composer__command">{t("composer.modelPickerEmpty")}</div>
              ) : null}
              {modelKeep.length > 0 ? (
                // The whole catalog came back (no model allowlist): say why the list is short.
                <div className="composer__command">{t("composer.modelPickerNarrowed")}</div>
              ) : null}
              {defaultModel && currentModel !== defaultModel ? (
                <button
                  type="button"
                  role="option"
                  aria-selected={false}
                  className="composer__command"
                  data-testid="model-option-default"
                  onClick={() => void pickDefaultModel()}
                >
                  <span className="composer__command-name">
                    {t("composer.modelUseDefault", { model: defaultModel })}
                  </span>
                </button>
              ) : null}
              {modelOptions.map((option) => (
                <button
                  key={option.ref}
                  type="button"
                  role="option"
                  aria-selected={option.ref === currentModel}
                  className={`composer__command${option.ref === currentModel ? " is-selected" : ""}`}
                  data-testid={`model-option-${option.ref}`}
                  onClick={() => void pickModel(option.ref)}
                >
                  <span className="composer__command-name">
                    {option.model.name ?? option.model.id}
                    {option.ref === currentModel ? " ✓" : ""}
                  </span>
                  <span className="composer__command-desc">{option.ref}</span>
                </button>
              ))}
            </div>
          ) : null}

          <div className="composer__card">
            {running ? (
              <div className="composer__modes" role="group" aria-label={t("composer.modeLabel")}>
                {(["steer", "queue"] as const).map((key) => (
                  <button
                    key={key}
                    type="button"
                    className={`filter-chip${mode === key ? " is-active" : ""}`}
                    aria-pressed={mode === key}
                    onClick={() => setMode(key)}
                  >
                    {t(`action.${key}`)}
                  </button>
                ))}
              </div>
            ) : null}
            {attachments.length > 0 ? (
              <div className="composer__attachments" data-testid="composer-attachments">
                {attachments.map((attachment) => (
                  <span key={attachment.id} className="composer__attachment">
                    <img src={attachment.dataUrl} alt={attachment.name} />
                    <button
                      type="button"
                      aria-label={t("composer.removeAttachment", { name: attachment.name })}
                      onClick={() =>
                        setAttachments((current) =>
                          current.filter((entry) => entry.id !== attachment.id),
                        )
                      }
                    >
                      <X aria-hidden="true" />
                    </button>
                  </span>
                ))}
              </div>
            ) : null}
            <form className="composer__input-row" onSubmit={(event) => void submit(event)}>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                multiple
                hidden
                onChange={(event) => {
                  void pickFiles(event.target.files);
                  event.target.value = "";
                }}
              />
              <button
                type="button"
                className="composer__tool composer__tool--attach touch-hit"
                aria-label={t("composer.attach")}
                data-testid="composer-attach"
                onClick={() => fileInputRef.current?.click()}
              >
                <Paperclip aria-hidden="true" />
              </button>
              <button
                type="button"
                className={`composer__tool composer__tool--mic touch-hit${recording ? " is-recording" : ""}`}
                aria-label={t("composer.mic")}
                data-testid="composer-mic"
                onClick={toggleMic}
              >
                <Mic aria-hidden="true" />
              </button>
              <textarea
                ref={inputRef}
                className="composer__input"
                value={text}
                rows={2}
                placeholder={t("composer.placeholder", { name: botName })}
                // The placeholder is a hint that goes away as the reader types; the box keeps
                // its name (accessibility scan 2026-12-23).
                aria-label={t("composer.placeholder", { name: botName })}
                onChange={(event) => {
                  const next = event.target.value;
                  setText(next);
                  // Typing "/" opens the panel; anything else closes it (the toolbar button
                  // opens it over whatever is in the box).
                  setPanel(next.startsWith("/"));
                  // Editing the words away from /reset takes the confirm back with them.
                  if (!next.trim().startsWith("/reset")) {
                    setResetArmed(false);
                  }
                }}
                onKeyDown={(event) => {
                  // Shift+Enter breaks the line; the Enter that confirms an IME candidate is
                  // not a send (isComposing, and the 229 composition keycode some browsers
                  // fire without setting it).
                  if (
                    event.key !== "Enter" ||
                    event.shiftKey ||
                    event.nativeEvent.isComposing ||
                    event.keyCode === 229
                  ) {
                    return;
                  }
                  if (!enterSends()) {
                    return;
                  }
                  event.preventDefault();
                  void submit();
                }}
                data-testid="composer-input"
              />
              {/* Icon-only: the mode's word stays in the DOM as the button's name. */}
              <button
                type="submit"
                className="composer__send"
                aria-label={sendLabel}
                disabled={busy || !text.trim()}
                data-testid="composer-send"
              >
                <ArrowUp aria-hidden="true" />
                <span className="sr-only">{sendLabel}</span>
              </button>
              {/* The rest of the toolbar (see the grid in index.css): the session's thinking
                  level, its model and the slash commands, on the card's bottom edge. */}
              <button
                type="button"
                className={`composer__chip composer__chip--think touch-hit${thinkOpen ? " is-open" : ""}`}
                aria-expanded={thinkOpen}
                data-testid="composer-think"
                onClick={() => {
                  setThinkOpen((open) => !open);
                  setModelOpen(false);
                }}
              >
                {/* Both chips' whole text is one span that ends in an ellipsis when the toolbar
                    is short (a flex container's own text cannot): on a 320 px phone at the largest
                    text size 「Model:」 used to spill over the slash button beside it. */}
                <span className="composer__chip__value">
                  {t("composer.thinkChip")}: {think}
                </span>
              </button>
              {/* The model's whole name stays in the title; the line under it can only show so
                  much on a phone, where the chip used to be cut mid-glyph with no way to read
                  it (baseline screenshot 390, S4). The chip opens the picker (operator
                  2026-12-22: it has to be really clickable and selectable). */}
              <button
                type="button"
                className={`composer__chip composer__chip--model touch-hit${modelOpen ? " is-open" : ""}`}
                aria-haspopup="listbox"
                aria-expanded={modelOpen}
                title={currentModel ?? t("composer.modelDefault")}
                data-testid="composer-model-chip"
                onClick={openModelPicker}
              >
                <span className="composer__chip__value">
                  {t("composer.modelChip")}: {currentModel ?? t("composer.modelDefault")}
                </span>
              </button>
              <button
                type="button"
                className="composer__chip composer__chip--slash touch-hit"
                aria-label={t("composer.commands")}
                aria-expanded={panel}
                data-testid="composer-slash"
                onClick={() => {
                  setPanel((open) => !open);
                  setModelOpen(false);
                }}
              >
                <Slash aria-hidden="true" />
              </button>
            </form>
            {resetArmed ? (
              <div
                className="composer__confirm"
                role="group"
                aria-label={t("composer.resetAsk")}
                data-testid="composer-reset-confirm"
              >
                <span>{t("composer.resetAsk")}</span>
                <button
                  type="button"
                  className="btn btn-push"
                  data-variant="danger"
                  disabled={busy}
                  data-testid="composer-reset-yes"
                  onClick={() => void confirmReset()}
                >
                  {t("composer.resetYes")}
                </button>
                <button
                  type="button"
                  className="btn"
                  ref={resetCancelRef}
                  data-testid="composer-reset-no"
                  onClick={cancelReset}
                >
                  {t("composer.resetCancel")}
                </button>
              </div>
            ) : null}
            {error ? (
              <p className="composer__error" role="alert" data-testid="composer-error">
                {t("composer.sendFailed", { error })}
              </p>
            ) : null}
          </div>
        </div>
        {thinkOpen ? (
          <div className="composer__think" role="group" aria-label={t("composer.thinkChip")}>
            {THINK_LEVELS.map((level) => (
              <button
                key={level}
                type="button"
                className={`filter-chip${think === level ? " is-active" : ""}`}
                aria-pressed={think === level}
                onClick={() => void pickThink(level)}
              >
                {level}
              </button>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}
