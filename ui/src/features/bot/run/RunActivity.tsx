import { ChevronRight } from "lucide-react";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { MarkdownView } from "../../../components/MarkdownView.tsx";
import { formatDuration } from "../../../domain/bot-status.ts";
import { formatStepSummary, summarizeRun } from "../../../domain/run-steps.ts";
import type { TimelineEntry } from "../../../domain/timeline.ts";
import type { ToolPart, WorkPart } from "../../../domain/types.ts";
import { partsFromRun, stepsOfParts } from "../../../domain/work-block.ts";
import { gatewayEventBus } from "../../../gateway/event-bus.ts";
import type { AgentEventPayload } from "../../../gateway/frames.ts";
import { useI18n } from "../../../i18n/index.ts";
import { useConnectionStore } from "../../../state/connectionStore.ts";
import { useStoresOptional } from "../../../state/stores-context.tsx";
import { CopyButton } from "../timeline/CopyButton.tsx";
import { SpeakButton } from "../timeline/SpeakButton.tsx";
import { thinkingWindow } from "./thinking-window.ts";
import { WorkParts } from "./WorkParts.tsx";

// A turn's work (spec §14.5): one line that says what the bot did, opening into the parts in
// the order they happened. While the turn runs the line counts the seconds, the parts stand
// open, and the last of them is the thought or the tool in progress; once it is over the line
// folds to 「处理 · 12 秒 · 读取 1」 and opens on request. A failed turn gets the recovery card
// (retry re-sends the last user message verbatim); an aborted one marks the line 已停止 and
// keeps the text.
//
// The parts come from the turn's rows (`domain/work-block.ts`) — the same while it runs and
// after a reload — with the run's own events laid over them. A run whose rows this page does
// not read (another thread of the bot) still lists its steps.

type RunEntry = TimelineEntry & { kind: "activity" };

const NO_SUBSCRIBE = () => () => {};

/** The latest moment a part ended: where the next thought begins. */
function lastEndOf(parts: WorkPart[]): number | undefined {
  let last: number | undefined;
  for (const part of parts) {
    if (part.kind === "text") {
      continue;
    }
    const end = part.endedAt ?? part.startedAt;
    if (end !== undefined) {
      last = Math.max(last ?? 0, end);
    }
  }
  return last;
}

export function RunActivity({
  entry,
  retry,
  onRetry,
  onStop,
  streaming = false,
  speaker,
}: {
  entry: RunEntry;
  /** The verbatim text of the user's last message, when a retry may re-send it. */
  retry?: { text: string } | null;
  onRetry?: (message: string) => void;
  /** Stops this run (two taps); offered while it runs. */
  onStop?: () => void;
  /** The reply's text is on screen streaming below: the bot is writing, not thinking. */
  streaming?: boolean;
  /** The name of the bot doing the work, where one timeline shows several (a room). */
  speaker?: string;
}) {
  const { t } = useI18n();
  const run = entry.run;
  const block = entry.block;
  const parts = useMemo(() => block?.parts ?? partsFromRun(run), [block, run]);
  const state = block?.state ?? run.state;
  const running = state === "running";
  const queued = block?.queued === true;

  // The gateway says through its health snapshot whether it is still starting (gateway follow-up
  // #1): a turn queued meanwhile says so instead of only 「waiting to start」. Rendered outside
  // the app's stores, there is no word either way.
  const stores = useStoresOptional();
  const gatewayBooting = useSyncExternalStore(
    stores ? stores.boot.subscribe : NO_SUBSCRIBE,
    () => stores?.boot.getState().booting === true,
  );
  // The link to the gateway is anything but up — reconnecting, the auth refused, or connecting
  // with no socket yet (a refused token the client retries by itself): the turn's state is the
  // last that was heard of it, and the words that streamed went with the socket. No thought is
  // synthesized then: a clock over nothing reads as work no one can see (a phone, 2026-12-27).
  const linkUp = useConnectionStore((state) => state.status === "connected");

  // Open while the turn runs and folded once it is over, unless the reader says otherwise.
  const [toggled, setToggled] = useState<boolean | null>(null);
  const open = toggled ?? running;

  // The seconds of a running line, and of the thought or the tool in progress.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) {
      return;
    }
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);

  // The delta buffer (§5.11 performance rule): bus frames land here and flush once per
  // animation frame; the global stores never see a delta. The thought keeps its tail only
  // (thinking-window.ts) and a count of everything that streamed: the row counts the thought,
  // not the buffer — it used to read 4000 字 from the moment the window filled, and a thought
  // that went on looked stuck (reported 2026-12-25).
  const [live, setLive] = useState<{
    thinkingText: string;
    thinkingChars: number;
    outputs: Record<string, string>;
  }>(() => ({ thinkingText: "", thinkingChars: 0, outputs: {} }));
  const buffer = useRef({
    thinkingText: "",
    thinkingChars: 0,
    outputs: {} as Record<string, string>,
  });
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    const flush = () => {
      rafRef.current = null;
      const b = buffer.current;
      setLive({
        thinkingText: thinkingWindow(b.thinkingText),
        thinkingChars: b.thinkingChars,
        outputs: { ...b.outputs },
      });
    };
    const schedule = () => {
      if (rafRef.current === null) {
        rafRef.current = requestAnimationFrame(flush);
      }
    };
    const off = gatewayEventBus.on<AgentEventPayload>("agent", (payload) => {
      if (payload.runId !== run.runId) {
        return;
      }
      const data = (payload.data ?? {}) as Record<string, unknown>;
      if (payload.stream === "thinking") {
        const delta =
          typeof data.delta === "string"
            ? data.delta
            : typeof data.text === "string"
              ? data.text
              : "";
        if (delta) {
          buffer.current.thinkingText = thinkingWindow(buffer.current.thinkingText + delta);
          buffer.current.thinkingChars += delta.length;
          schedule();
        }
        return;
      }
      if (payload.stream === "command_output") {
        const callId =
          typeof data.toolCallId === "string"
            ? data.toolCallId
            : typeof data.itemId === "string"
              ? data.itemId
              : "";
        const delta =
          typeof data.output === "string"
            ? data.output
            : typeof data.delta === "string"
              ? data.delta
              : typeof data.text === "string"
                ? data.text
                : "";
        if (callId && delta) {
          buffer.current.outputs[callId] = ((buffer.current.outputs[callId] ?? "") + delta).slice(
            -8000,
          );
          schedule();
        }
      }
    });
    return () => {
      off();
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [run.runId]);

  // The thought in progress: the turn runs, its reply is not streaming, no tool is running,
  // and no thought row landed last (a landed thought is a call that is over). The gateway
  // sends a Control UI session no thinking stream (evidence R36), so this row is a clock.
  const toolRunning = parts.some(
    (part): part is ToolPart => part.kind === "tool" && part.status === "running",
  );
  const thinkingLive =
    linkUp && running && !queued && !streaming && !toolRunning && parts.at(-1)?.kind !== "thinking";
  const liveThought: WorkPart | null = thinkingLive
    ? {
        kind: "thinking",
        text: "",
        live: true,
        startedAt: lastEndOf(parts) ?? block?.startedAt ?? run.startedAt,
      }
    : null;
  const shown: WorkPart[] = liveThought ? [...parts, liveThought] : parts;

  // The line: what the bot is doing (or did) and how long it took; once over, what it did.
  const start = block?.startedAt ?? run.startedAt;
  const end = block?.endedAt ?? run.endedAt;
  const elapsed = running && start !== undefined ? Math.max(0, now - start) : null;
  const total =
    !running && start !== undefined && end !== undefined && end - start >= 1000
      ? end - start
      : null;
  // What the line says the turn did counts the block's parts — the rows are the record; the
  // run's own steps stand in only for a run whose rows this page does not read.
  const summary = formatStepSummary(
    summarizeRun({
      ...run,
      steps: block ? stepsOfParts(block.parts) : run.steps,
      thinkingMs: Math.max(run.thinkingMs ?? 0, block?.thinkingMs ?? 0),
    }),
    t,
  );
  const line = [
    speaker,
    queued
      ? gatewayBooting
        ? t("work.queuedWhileBooting")
        : t("work.queued")
      : running
        ? t("work.processing")
        : t("work.done"),
    elapsed !== null ? formatDuration(elapsed, t) : null,
    total !== null ? formatDuration(total, t) : null,
    running ? null : summary || null,
    state === "aborted" ? t("run.stopped") : null,
    // A failed turn says so on its line: a refused first call leaves no time and no parts, and
    // 「处理」 alone reads as unfinished (recorded 2026-12-22).
    state === "failed" ? t("bot.state.error") : null,
  ]
    .filter((word) => word)
    .join(" · ");
  // The gateway is retrying this run after a failed attempt: the line is running again, and
  // this says why it was red a moment ago.
  const retrying = running && (run.retries ?? 0) > 0 && !queued;

  const [copied, setCopied] = useState(false);
  const copyError = () => {
    const text = run.errorText ?? "";
    if (!text) {
      return;
    }
    void navigator.clipboard?.writeText(text).then(
      () => {
        setCopied(true);
      },
      () => {},
    );
  };

  return (
    <div
      className={`activity-block${running ? " is-running" : ""}`}
      data-run-id={run.runId}
      data-state={queued ? "queued" : state}
      data-testid="activity-block"
    >
      <div className="activity-block__head">
        <button
          type="button"
          className="activity-block__toggle"
          aria-expanded={open}
          data-testid="activity-toggle"
          onClick={() => setToggled(!open)}
        >
          <span className="activity-block__chevron" aria-hidden="true">
            {running ? <span className="activity-block__spinner" /> : <ChevronRight />}
          </span>
          <span className="activity-block__summary">{line}</span>
        </button>
        {/* A queued turn has nothing in flight to stop; its run starts on its own. */}
        {running && !queued && onStop ? <StopControl onStop={onStop} /> : null}
      </div>
      {retrying ? (
        <p className="activity-block__retry" data-testid="run-retry-note">
          {run.errorText
            ? t("work.retrying", { n: String(run.retries), error: run.errorText })
            : t("work.retryingBare", { n: String(run.retries) })}
        </p>
      ) : null}

      {state === "failed" ? (
        <div className="run-error-card" data-testid="run-error-card">
          <div className="run-error-card__text">
            {t("run.errorHeader", { error: run.errorText ?? t("timeline.failedNotice") })}
          </div>
          <div className="run-error-card__actions">
            {retry && onRetry ? (
              <button
                type="button"
                className="btn"
                data-testid="run-retry"
                onClick={() => onRetry(retry.text)}
              >
                {t("run.retry")}
              </button>
            ) : null}
            <button type="button" className="btn" data-testid="run-copy-error" onClick={copyError}>
              {copied ? t("run.copied") : t("run.copyError")}
            </button>
          </div>
        </div>
      ) : null}

      {open ? (
        <div className="run-steps" data-testid="run-steps">
          <WorkParts
            parts={shown}
            now={now}
            outputs={live.outputs}
            thinkingText={live.thinkingText}
            thinkingChars={live.thinkingChars}
            botId={run.botId}
          />
        </div>
      ) : null}

      {entry.final ? (
        <div className="activity-block__final">
          {/* The reply reads as any other reply on the page (MarkdownView typesets it), and
              offers what any reply offers. */}
          <div className="bubble bubble--assistant" data-testid="activity-final">
            <MarkdownView text={entry.final} />
          </div>
          <div className="bubble__footer">
            <CopyButton text={entry.final} testId="activity-copy" />
            <SpeakButton text={entry.final} />
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** The stop of a running turn (§5.11): two taps, like the step bar's. */
function StopControl({ onStop }: { onStop: () => void }) {
  const { t } = useI18n();
  const [armed, setArmed] = useState(false);
  if (!armed) {
    return (
      <button
        type="button"
        className="activity-block__stop"
        data-testid="block-stop"
        onClick={() => setArmed(true)}
      >
        {t("action.stop")}
      </button>
    );
  }
  return (
    <span className="activity-block__confirm" data-testid="block-stop-confirm">
      <span>{t("run.stopAsk")}</span>
      <button
        type="button"
        className="btn btn--danger"
        data-testid="block-stop-yes"
        onClick={onStop}
      >
        {t("action.stop")}
      </button>
      <button
        type="button"
        className="btn"
        data-testid="block-stop-no"
        onClick={() => setArmed(false)}
      >
        {t("action.cancel")}
      </button>
    </span>
  );
}
