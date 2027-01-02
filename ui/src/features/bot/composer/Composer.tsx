import { ArrowUp, Mic, Paperclip, Square } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useGatewayConnection } from "../../../app/useGatewayConnection.ts";
import { searchChatCommands, type ChatCommand } from "../../../domain/chat-commands.ts";
import { useI18n } from "../../../i18n/index.ts";
import { setAcpSessionModel } from "../../../rpc/acp.ts";
import { abortChat, sendChat } from "../../../rpc/chat.ts";
import { patchSession, resetSession, sendSession, steerSession } from "../../../rpc/sessions.ts";
import { draftOf, focusAskOf, type ComposerDraft } from "../../../state/draftStore.ts";
import { useStores } from "../../../state/stores-context.tsx";
import { ATTACHMENT_ACCEPT, buildApiAttachments, frameBytesOf, megabytes } from "./attachments.ts";
import {
  AttachmentStrip,
  ModeChips,
  ResetConfirm,
  SlashPanel,
  ThinkPanel,
} from "./ComposerPanels.tsx";
import { runLocalCommand } from "./local-commands.ts";
import { ModelPicker, useModelCatalog } from "./ModelPicker.tsx";
import type { PickerVendor } from "./picker-options.ts";
import { SlashCommandIcon } from "./SlashCommandIcon.tsx";
import type { ComposerMode, SendOutcome, SubmitInfo, SubmitPhase } from "./types.ts";
import { useAcpBackends, useBackendModels } from "./use-backend-models.ts";
import { useAttachmentPicker } from "./useAttachmentPicker.ts";
import { useVoiceInput } from "./useVoiceInput.ts";

export type { ComposerMode, SendOutcome, SubmitInfo, SubmitPhase } from "./types.ts";

// The composer (spec 5.6): one text box, three send modes (idle → chat.send, running → 补一句
// by default with 排队 one chip away), the `/` command panel (local commands handled here,
// pass-through sent verbatim), and the model / thinking chips behind sessions.patch. A failed
// send puts the text back in the box with an inline error — nothing is lost. `/reset` clears
// the context, so it asks first: the first send arms an inline confirm, the second clears.
//
// Shape: a card that holds the text and the send button, with a small toolbar on its bottom
// edge. The slash commands and the model picker open as a popover above the card. Bots work
// together through rooms only (operator decision 2026-12-22): there is no @ handoff here.
// The presentational parts, the attachment picker, the mic input and the local `/` commands
// live in the sibling modules (ComposerPanels.tsx, useAttachmentPicker.ts, useVoiceInput.ts,
// local-commands.ts), keeping this file to the state the whole composer shares.

function isComposerMode(value: string | undefined): value is ComposerMode {
  return value === "send" || value === "steer" || value === "queue";
}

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
  defaultModel,
  vendor,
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
  /** The vendor's own agent the conversation runs on, with the account's models; null when it
   *  runs on KaijiBot's own models (asked by the page). */
  vendor?: PickerVendor | null;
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
  /** The stop key's request is on its way. It waits for the run to end, not for a second tap. */
  const [stopping, setStopping] = useState(false);
  const [panel, setPanel] = useState(false);
  const [thinkOpen, setThinkOpen] = useState(false);
  /** The model picker's popover; what it lists is fetched by useModelCatalog, first open. */
  const [modelOpen, setModelOpen] = useState(false);
  /** `/reset` was sent once: the inline confirm is showing until 清空 or 取消. */
  const [resetArmed, setResetArmed] = useState(false);
  /** A file the gateway would not take, said in words (chat-parity C7); not a send's failure. */
  const [notice, setNotice] = useState<string | null>(null);
  // A run that ended while its stop was still out takes the key's wait with it: the next run
  // starts with the key ready.
  useEffect(() => {
    if (!running) {
      setStopping(false);
    }
  }, [running]);
  const setDraft = (key: string, partial: Partial<ComposerDraft>) => {
    drafts.getState().patch(key, partial);
  };
  const setText = (value: string | ((current: string) => string)) => {
    const current = draftOf(drafts.getState(), sessionKey).text;
    setDraft(sessionKey, { text: typeof value === "function" ? value(current) : value });
  };
  const setMode = (value: ComposerMode) => setDraft(sessionKey, { mode: value });
  const { attachments, setAttachments, pickFiles } = useAttachmentPicker({ setNotice, setError });
  const { recording, toggleMic } = useVoiceInput({
    request: connection.request,
    sessionKey,
    getText: (key) => draftOf(drafts.getState(), key).text,
    setDraft,
    onError: (message) => setError(message),
  });
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  // 编辑 (chat-parity C2) filled the box with a message's words: the page asks this composer
  // for the keyboard, and each new ask is answered once — coming back to a conversation where
  // it was asked before must not pop the keyboard up again.
  const focusAsk = drafts((state) => focusAskOf(state, sessionKey));
  const focusHandled = useRef(0);
  useEffect(() => {
    if (focusAsk === focusHandled.current) {
      return;
    }
    focusHandled.current = focusAsk;
    const input = inputRef.current;
    input?.focus();
    // The words just went in: the caret waits after them.
    const end = draftOf(drafts.getState(), sessionKey).text.length;
    input?.setSelectionRange(end, end);
  }, [focusAsk, sessionKey, drafts]);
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
      setNotice(null);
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

  const applyLocal = (command: ChatCommand, rest: string): Promise<SendOutcome | null> =>
    runLocalCommand({
      command,
      rest,
      request: connection.request,
      sessionKey,
      t,
      onArmReset: () => setResetArmed(true),
    });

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

  // The model picker: the gateway's allowed models (`models.list`), grouped by provider and
  // fetched once per composer the first time the chip opens (ModelPicker.tsx). The vendor side
  // of its agent row (.goal/SPEC-model-picker-vendor.md): the registered backends, and the
  // readings of a vendor's models for this conversation — asked for when the vendor's agent is
  // opened, never moving the conversation.
  const modelCatalog = useModelCatalog(modelOpen, currentModel, defaultModel);
  const backends = useAcpBackends(modelOpen);
  const { states: backendModels, ask: askBackendModels } = useBackendModels(sessionKey);
  const openModelPicker = () => {
    setModelOpen(!modelOpen);
    setPanel(false);
  };
  /**
   * A pick that crosses between KaijiBot's models and a vendor's agent goes the way the command
   * goes — `/model …` sent in the conversation — and not through `sessions.patch`: the switch
   * writes its acknowledgement into the transcript, the line the next turn's handover excerpt
   * is read against, and a release closes the vendor's session, which a patch leaves running.
   * The reply is the conversation's to see, as it is from the keyboard.
   */
  const sendPickerCommand = async (command: string) => {
    const pickedFor = sessionKey;
    setModelOpen(false);
    setBusy(true);
    setError(null);
    try {
      await sendChat(connection.request, {
        sessionKey: pickedFor,
        message: command,
        idempotencyKey: newSendId(),
      });
    } catch (cause) {
      setError(String(cause).slice(0, 200));
    } finally {
      setBusy(false);
    }
  };
  // One of KaijiBot's models patches the session — the same call `/model` makes — unless the
  // conversation runs on a vendor's agent: there the command takes it back first.
  const pickModel = async (ref: string) => {
    if (vendor) {
      await sendPickerCommand(`/model ${ref}`);
      return;
    }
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
  // One of a vendor's models. A conversation already on the vendor, with its session live,
  // switches that session and keeps the choice — what `/acp model` does. Any other conversation
  // moves there by the command (the probe that read the list was closed; there is no session to
  // switch) — `switchAcpConversation` starts one, sets the model and keeps the choice.
  const pickVendorModel = async (backend: string, modelId: string) => {
    const live =
      vendor !== null &&
      vendor !== undefined &&
      vendor.backend === backend &&
      vendor.reason !== "ACP_SESSION_NOT_FOUND";
    if (!live) {
      await sendPickerCommand(`/model ${backend}/${modelId}`);
      return;
    }
    const pickedFor = sessionKey;
    setModelOpen(false);
    setBusy(true);
    setError(null);
    try {
      await setAcpSessionModel(connection.request, pickedFor, modelId);
    } catch (cause) {
      setError(String(cause).slice(0, 200));
    } finally {
      setBusy(false);
    }
  };
  // 「恢复默认」 on a conversation moved to a vendor goes back by the command too: `/model
  // default` is no release (dispatch-acp-command-bypass.ts), the bot's default model is.
  const pickDefaultModel = async () => {
    if (vendor && defaultModel) {
      await sendPickerCommand(`/model ${defaultModel}`);
      return;
    }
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
    setNotice(null);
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
      // Each image within 5 MB can still be too much together (chat-parity C7): the gateway's
      // socket takes one frame of up to the limit it announced at hello, and closes on a bigger
      // one with nothing said but "gateway closed (1009)". The whole frame is weighed here
      // before it leaves; held back, everything stays in the box and the line says the total
      // and the limit.
      const frameLimit = connection.maxPayloadBytes;
      const tooMuchTogether = (): boolean => {
        if (!apiAttachments || frameLimit === null) {
          return false;
        }
        const frameBytes = frameBytesOf(attachments, raw);
        if (frameBytes <= frameLimit) {
          return false;
        }
        setNotice(
          t("composer.attachmentsTogetherTooLarge", {
            size: megabytes(frameBytes),
            limit: megabytes(frameLimit, "down"),
          }),
        );
        return true;
      };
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
        if (tooMuchTogether()) {
          return;
        }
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
        if (tooMuchTogether()) {
          return;
        }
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

  /**
   * The composer's stop key (chat-parity B1): one tap stops the session's run — the request
   * `/stop` sends — while the process block's and the step bar's stops keep their two taps.
   */
  const stopRun = async () => {
    if (stopping) {
      return;
    }
    setStopping(true);
    try {
      await abortChat(connection.request, { sessionKey });
    } catch (cause) {
      setError(String(cause).slice(0, 200));
    } finally {
      setStopping(false);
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
          {slashActive ? <SlashPanel matches={matches} onPick={pickCommand} /> : null}
          {modelOpen ? (
            <ModelPicker
              catalog={modelCatalog}
              currentModel={currentModel}
              defaultModel={defaultModel}
              onPick={(ref) => void pickModel(ref)}
              onPickDefault={() => void pickDefaultModel()}
              onPickVendor={(backend, modelId) => void pickVendorModel(backend, modelId)}
              agents={{ backends, vendor: vendor ?? null, backendModels }}
              onAskBackend={askBackendModels}
              onSendCommand={(command) => void sendPickerCommand(command)}
            />
          ) : null}

          <div className="composer__card">
            {running ? <ModeChips mode={mode} onMode={setMode} /> : null}
            {attachments.length > 0 ? (
              <AttachmentStrip
                attachments={attachments}
                onRemove={(id) =>
                  setAttachments((current) => current.filter((entry) => entry.id !== id))
                }
              />
            ) : null}
            <form className="composer__input-row" onSubmit={(event) => void submit(event)}>
              <input
                ref={fileInputRef}
                type="file"
                accept={ATTACHMENT_ACCEPT}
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
              {/* The input row's right end: while a run is on, the stop key stands beside the send
                  key — both icon-only, the mode's word staying in the DOM as each button's name.
                  The pair is one flex item of the grid (see `.composer__actions`): the text box
                  gives way to it, never the other way around. */}
              <div className="composer__actions">
                {running ? (
                  <button
                    type="button"
                    className="composer__stop touch-hit"
                    aria-label={t("action.stop")}
                    disabled={stopping}
                    data-testid="composer-stop"
                    onClick={() => void stopRun()}
                  >
                    <Square aria-hidden="true" />
                    <span className="sr-only">{t("action.stop")}</span>
                  </button>
                ) : null}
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
              </div>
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
                <SlashCommandIcon />
              </button>
            </form>
            {resetArmed ? (
              <ResetConfirm
                busy={busy}
                cancelRef={resetCancelRef}
                onConfirm={() => void confirmReset()}
                onCancel={cancelReset}
              />
            ) : null}
            {error ? (
              <p className="composer__error" role="alert" data-testid="composer-error">
                {t("composer.sendFailed", { error })}
              </p>
            ) : null}
            {notice ? (
              <p className="composer__error" role="alert" data-testid="composer-error">
                {notice}
              </p>
            ) : null}
          </div>
        </div>
        {thinkOpen ? <ThinkPanel think={think} onPick={(level) => void pickThink(level)} /> : null}
      </div>
    </div>
  );
}
