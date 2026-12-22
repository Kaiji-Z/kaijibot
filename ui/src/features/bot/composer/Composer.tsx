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
import { draftOf, type ComposerDraft, type DraftTarget } from "../../../state/draftStore.ts";
import { useStores } from "../../../state/stores-context.tsx";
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
// send puts the text back in the box with an inline error — nothing is lost.
//
// Shape: a card that holds the text and the send button, with a small toolbar on its bottom
// edge. The pickers (a bot after @, the slash commands) open as popovers above the card.

export type ComposerMode = "send" | "steer" | "queue";

export type SendOutcome =
  | { kind: "sent" }
  | { kind: "new-topic" }
  | { kind: "reset" }
  | { kind: "failed"; error: string };

export type HandoffTarget = { id: string; name: string };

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

export function Composer({
  sessionKey,
  botName,
  running,
  model,
  thinkingLevel,
  handoffTargets,
  onSend,
  onSubmit,
  onHandoff,
  onNewTopic,
}: {
  sessionKey: string;
  botName: string;
  running: boolean;
  model?: string;
  thinkingLevel?: string;
  /** The OTHER bots, for the @ mention picker (spec §7.4). Empty → the picker says so. */
  handoffTargets?: HandoffTarget[];
  onSend: (text: string) => void;
  /** A message that starts a turn, heard as it leaves, as the gateway takes it, or as it fails.
   *  A listener gets the message on the timeline at once: the box empties when it leaves and
   *  takes the words back when the gateway does not take them. */
  onSubmit?: (phase: SubmitPhase, info: SubmitInfo) => void;
  /** Fires instead of chat.send while a @ chip is armed (spec §7.4: 转交给). */
  onHandoff?: (toAgentId: string, message: string) => void;
  onNewTopic: () => void;
}) {
  const { t } = useI18n();
  const connection = useGatewayConnection();
  const targets = handoffTargets ?? [];
  const handleHandoff = onHandoff ?? (() => {});
  // What is in hand belongs to THIS conversation (spec §14.4): the draft store keeps it by
  // session key, so another conversation opens with its own (or nothing), and coming back finds
  // it as it was. Every write names the key it belongs to — a send that finishes after the page
  // moved on clears the draft it was sent from, not the new conversation's.
  const drafts = useStores().drafts;
  const draft = drafts((state) => state.byKey[sessionKey]);
  const text = draft?.text ?? "";
  const mode: ComposerMode = draft && isComposerMode(draft.mode) ? draft.mode : "steer";
  const think = draft?.think ?? thinkingLevel ?? "auto";
  // What the box last picked with /model for THIS conversation wins over the bot's configured
  // model — the chip says what the next turn will actually run on.
  const currentModel = draft?.model ?? model ?? null;
  /** The @-picked bot (§7.4); send becomes 转交给 <B>. */
  const handoffTo = draft?.handoffTo ?? null;
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [panel, setPanel] = useState(false);
  const [thinkOpen, setThinkOpen] = useState(false);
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
  const setThink = (value: string) => setDraft(sessionKey, { think: value });
  const setHandoffTo = (value: DraftTarget | null) => setDraft(sessionKey, { handoffTo: value });
  const recorderRef = useRef<VoiceRecorder | null>(null);
  /** The conversation a recording in progress belongs to; its words go back to that one's box. */
  const recorderKeyRef = useRef<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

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

  // The @ mention picker (§7.4): the trailing @token while typing chooses a bot.
  const mentionQuery = useMemo(() => {
    if (handoffTo) {
      return null;
    }
    const match = /(?:^|\s)@([^@\s]*)$/.exec(text);
    return match ? (match[1] ?? "") : null;
  }, [text, handoffTo]);
  const mentionMatches = useMemo(() => {
    if (mentionQuery === null) {
      return [];
    }
    const query = mentionQuery.toLowerCase();
    return targets.filter(
      (target) =>
        target.id.toLowerCase().includes(query) || target.name.toLowerCase().includes(query),
    );
  }, [mentionQuery, handoffTargets]);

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
    () => searchChatCommands(slashQuery).slice(0, slashQuery ? 8 : undefined),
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
      await resetSession(connection.request, { key: sessionKey, reason: "reset" });
      return { kind: "reset" };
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
      // The page may have moved to another conversation while the gateway answered: the model
      // lands on the draft it was picked for.
      const pickedFor = sessionKey;
      await patchSession(connection.request, { key: pickedFor, model: next });
      setDraft(pickedFor, { model: next });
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
      // The page may have moved to another conversation while the gateway answered: the level
      // lands on the draft it was picked for.
      const pickedFor = sessionKey;
      await patchSession(connection.request, { key: pickedFor, thinkingLevel: level });
      setDraft(pickedFor, { think: level });
      return { kind: "sent" };
    }
    return null;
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
      if (handoffTo) {
        // The @ chip routes this as a handoff (§7.4) — not a chat.send. A handoff brief
        // carries text only: attachments would be silently dropped (review finding).
        if (attachments.length > 0) {
          setError(t("composer.attachmentsSendOnly"));
          return;
        }
        handleHandoff(handoffTo.id, raw);
        setDraft(key, { handoffTo: null, text: "" });
        return;
      }
      if (raw.startsWith("/")) {
        const [name, ...restParts] = raw.slice(1).split(/\s+/);
        const command = searchChatCommands(name ?? "").find((entry) => entry.name === (name ?? ""));
        const rest = restParts.join(" ");
        if (command?.local) {
          const outcome = await applyLocal(command, rest);
          if (outcome?.kind === "failed") {
            setError(outcome.error);
            return;
          }
          setDraft(key, { text: "" });
          if (outcome?.kind === "new-topic") {
            onNewTopic();
          }
          return;
        }
        // Pass-through: the gateway's executor runs it.
        await dispatch(
          (idempotencyKey) =>
            sendChat(connection.request, { sessionKey, message: raw, idempotencyKey }),
          { runId: true, steer: false },
        );
        setDraft(key, { text: "" });
        onSend(raw);
        return;
      }
      const apiAttachments = buildApiAttachments(attachments);
      // Only chat.send carries attachments (sessions.steer/send have no field): steer/queue
      // with a picked image would lose it, so it refuses and keeps the draft intact.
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

  const pickMention = (target: HandoffTarget) => {
    setHandoffTo(target);
    // Strip the trailing @token that opened the picker.
    setText((current) => current.replace(/(?:^|\s)@[^@\s]*$/, ""));
  };

  const sendLabel = handoffTo
    ? t("handoff.sendTo", { name: handoffTo.name })
    : running
      ? t(`action.${effectiveMode}`)
      : t("action.send");

  return (
    <div className="composer" data-testid="composer">
      <div className="composer__stack">
        <div className="composer__deck">
          {mentionQuery !== null ? (
            <div className="composer__panel" role="listbox" aria-label={t("handoff.pickerLabel")}>
              {mentionMatches.map((target) => (
                <button
                  key={target.id}
                  type="button"
                  role="option"
                  aria-selected={false}
                  className="composer__command"
                  data-testid={`mention-option-${target.id}`}
                  onClick={() => pickMention(target)}
                >
                  <span className="composer__command-name">{target.name}</span>
                  <span className="composer__command-desc">{t("handoff.pickerDesc")}</span>
                </button>
              ))}
              {mentionMatches.length === 0 ? (
                <div className="composer__command" data-testid="mention-empty">
                  {t("handoff.pickerEmpty")}
                </div>
              ) : null}
            </div>
          ) : null}
          {slashActive && mentionQuery === null ? (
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
                  <span className="composer__command-desc">{command.desc}</span>
                </button>
              ))}
              {matches.length === 0 ? (
                <div className="composer__command">{t("composer.noMatch")}</div>
              ) : null}
            </div>
          ) : null}

          <div className="composer__card">
            {handoffTo ? (
              <div className="composer__handoff-chip" data-testid="handoff-chip">
                <span>{t("handoff.chipLabel", { name: handoffTo.name })}</span>
                <button
                  type="button"
                  aria-label={t("handoff.chipRemove")}
                  data-testid="handoff-chip-remove"
                  onClick={() => setHandoffTo(null)}
                >
                  <X aria-hidden="true" />
                </button>
              </div>
            ) : null}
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
                      aria-label={`remove ${attachment.name}`}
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
                onChange={(event) => {
                  const next = event.target.value;
                  setText(next);
                  // Typing "/" opens the panel; anything else closes it (the toolbar button
                  // opens it over whatever is in the box).
                  setPanel(next.startsWith("/"));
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
                onClick={() => setThinkOpen((open) => !open)}
              >
                {t("composer.thinkChip")}: {think}
              </button>
              {/* The model's whole name stays in the title; the line under it can only show so
                  much on a phone, where the chip used to be cut mid-glyph with no way to read
                  it (baseline screenshot 390, S4). */}
              <span
                className="composer__chip composer__chip--static"
                title={currentModel ?? t("composer.modelDefault")}
                data-testid="composer-model-chip"
              >
                {t("composer.modelChip")}:
                <span className="composer__chip__value">
                  {currentModel ?? t("composer.modelDefault")}
                </span>
              </span>
              <button
                type="button"
                className="composer__chip composer__chip--slash touch-hit"
                aria-label={t("composer.commands")}
                aria-expanded={panel}
                data-testid="composer-slash"
                onClick={() => setPanel((open) => !open)}
              >
                <Slash aria-hidden="true" />
              </button>
            </form>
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
                onClick={() => {
                  setThink(level);
                  setThinkOpen(false);
                  void patchSession(connection.request, {
                    key: sessionKey,
                    thinkingLevel: level,
                  }).catch(() => {});
                }}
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
