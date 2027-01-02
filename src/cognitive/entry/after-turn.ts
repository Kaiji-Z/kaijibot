import type { KaijiBotConfig } from "../../config/types.kaijibot.js";
import { storedUserWords } from "../../hooks/bundled/session-memory/transcript.js";
import { createSubsystemLogger } from "../../logging/subsystem.js";
import { resolveConfigDir } from "../../utils.js";
import type { HardTriggerParams } from "../evolution/hard-trigger.js";
import { reachesEvolutionSignalThreshold } from "../evolution/min-tool-calls.js";
import {
  applyInsightReplyAttribution,
  extractImplicitSignals,
  inferTopicFromContext,
  processImplicitFeedback,
} from "../feedback/collector.js";
import type { Fragment } from "../insight/fragment-types.js";
import { mergeExtraction, prunePersona } from "../persona/curator.js";
import type { ExtractionResult } from "../persona/types.js";
import type { PersonaTree } from "../types.js";

/**
 * What a turn that is over teaches the cognitive layer, through one entry — whichever backend
 * answered. The embedded loop and a conversation that runs on a vendor's agent both hand the same record
 * here: the user's words, the assistant's, the turn's tool calls. From it the persona is read
 * (with the implicit feedback in the reply and the attribution of an answer to a recent
 * insight), the fragments are collected, and a turn with three or more tool calls is put before
 * the agent as an evolution signal. Nothing here changes what those readers do; this is where
 * they are called from, once.
 *
 * Two rules are the entry's own, and both were the embedded loop's before:
 * - Only a person's turn is read. A heartbeat's, a cron's or a memory run's words are the
 *   system's, and would pollute the persona.
 * - The words are the user's own. The turn as the model got it carries the sender block, the
 *   per-turn context and a stamp in front of what the user typed, and a document they attached
 *   behind it — the readers ask what THE USER said, so the stored copy is cleaned first.
 */

const log = createSubsystemLogger("cognitive/after-turn");

/** How much of each side's words the readers are given, from the end. */
export const MAX_AFTER_TURN_WORDS_CHARS = 2000;

/** A turn that is over, as the cognitive layer reads it. */
export type AfterTurnRecord = {
  sessionKey: string;
  /** The agent the conversation belongs to — one dimension of the cognitive stores. */
  agentId: string;
  /** Who sent the message, as the channel knows them. Absent when no person is behind the turn. */
  senderId?: string;
  /** What started the turn, in the runner's words: "user", "manual", "heartbeat", "cron"… */
  trigger?: string;
  /** The user's words as the model got them (the stored copy; cleaned here). */
  userText: string;
  /** The assistant's words as it said them. */
  assistantText: string;
  /** The turn's tool calls. Three or more put the turn before the agent as an evolution signal. */
  toolCalls: ReadonlyArray<{ toolName?: string; meta?: string }>;
  config: KaijiBotConfig;
  /** When the turn started; the evolution signal states how long the turn took. */
  started?: number;
};

/** The readers and the stores the entry writes through. The defaults are the cognitive layer's. */
export type AfterTurnDeps = {
  /** Reads the turn into what the persona keeps. */
  extractFromMessageLLM: (input: {
    userText: string;
    assistantText: string;
    persona: PersonaTree | undefined;
    config: KaijiBotConfig;
  }) => Promise<ExtractionResult>;
  /** The personas, by agent and user. */
  personaStore: (configDir: string) => {
    loadOrCreate(agentId: string, userId: string): Promise<PersonaTree>;
    update(
      agentId: string,
      userId: string,
      mutator: (current: PersonaTree) => PersonaTree | Promise<PersonaTree>,
    ): Promise<PersonaTree>;
  };
  /** Collects the behavioral fragments of the turn. */
  collectFragments: (input: {
    userText: string;
    assistantText: string;
    persona: PersonaTree;
    config: KaijiBotConfig;
  }) => Promise<Fragment[]>;
  fragmentStore: (configDir: string) => {
    addFragment(agentId: string, userId: string, fragment: Fragment): Promise<unknown>;
  };
  /** Puts a turn with enough tool calls before the agent. */
  evaluateHardTrigger: (params: HardTriggerParams) => Promise<void>;
};

let defaultDepsPromise: Promise<AfterTurnDeps> | null = null;

function loadDefaultDeps(): Promise<AfterTurnDeps> {
  defaultDepsPromise ??= (async () => {
    const [{ extractFromMessageLLM, createDefaultDeps }, { PersonaStore }, fragments, hardTrigger] =
      await Promise.all([
        import("../persona/llm-extractor.js"),
        import("../persona/store.js"),
        import("../insight/fragment-collector.js"),
        import("../evolution/hard-trigger.js"),
      ]);
    const { FragmentStore } = await import("../insight/fragment-store.js");
    return {
      extractFromMessageLLM: ({ userText, assistantText, persona, config }) =>
        extractFromMessageLLM(userText, assistantText, persona, config, createDefaultDeps()),
      personaStore: (configDir) => new PersonaStore(configDir),
      collectFragments: ({ userText, assistantText, persona, config }) =>
        fragments.collectFragments(
          userText,
          assistantText,
          persona,
          config,
          fragments.createDefaultFragmentCollectorDeps(),
        ),
      fragmentStore: (configDir) => new FragmentStore(configDir),
      evaluateHardTrigger: hardTrigger.evaluateHardTrigger,
    };
  })();
  return defaultDepsPromise;
}

/** The turns the write-back reads: a person's own. */
export function isWriteBackTurn(trigger: string | undefined): boolean {
  return trigger === "user" || trigger === "manual";
}

/**
 * The words of a turn for the readers that come after it — the rule `postTurnWords` applies to
 * the embedded loop's turn, for words that are not in message rows (a turn on a vendor's agent).
 */
export function cleanAfterTurnWords(
  userText: string,
  assistantText: string,
): {
  userText: string;
  assistantText: string;
} {
  return {
    userText: storedUserWords(userText).slice(-MAX_AFTER_TURN_WORDS_CHARS),
    assistantText: assistantText.slice(-MAX_AFTER_TURN_WORDS_CHARS),
  };
}

/**
 * The persona, the implicit feedback and the fragments of a person's turn, written for who
 * spoke. Nothing to do for a turn the entry does not read, or that nobody is behind.
 */
export async function writeBackAfterTurn(
  record: AfterTurnRecord,
  deps: AfterTurnDeps,
): Promise<void> {
  if (!isWriteBackTurn(record.trigger) || !record.senderId) {
    return;
  }
  const { agentId, senderId: userId, config } = record;
  const { userText, assistantText } = cleanAfterTurnWords(record.userText, record.assistantText);

  const configDir = resolveConfigDir();
  const store = deps.personaStore(configDir);
  const persona = await store.loadOrCreate(agentId, userId);
  const extraction = await deps.extractFromMessageLLM({
    userText,
    assistantText,
    persona,
    config,
  });

  // Applied through update(): the LLM extraction above can take seconds, and a blind save()
  // of the pre-LLM snapshot would clobber a concurrent persona write (scheduler saves, outcome
  // finalize, handshake clear) that landed in between.
  const feedbackUpdated = await store.update(agentId, userId, (current) => {
    const merged = mergeExtraction(current, extraction);
    const pruned = prunePersona(merged);

    // cognitive.feedback.implicitFeedback (default true) gates the whole implicit pipeline:
    // signal extraction AND insight-reply attribution.
    if (config.cognitive?.feedback?.implicitFeedback === false) {
      return pruned;
    }
    const topic = inferTopicFromContext(pruned, extraction, userText);
    const previousTopics = pruned.recentFocus;
    const signals = extractImplicitSignals(userText, undefined, topic, previousTopics);
    const withSignals = processImplicitFeedback(pruned, signals);
    // Reply-to-insight attribution: if this turn is the user answering a recent proactive
    // insight, credit/penalize the insight's own domain bandits.
    return applyInsightReplyAttribution(withSignals, userText);
  });

  try {
    const fragStore = deps.fragmentStore(configDir);
    const newFragments = await deps.collectFragments({
      userText,
      assistantText,
      persona: feedbackUpdated,
      config,
    });
    for (const frag of newFragments) {
      frag.userId = userId;
      await fragStore.addFragment(agentId, userId, frag);
    }
    log.debug("fragments collected", { userId, count: newFragments.length });
  } catch (fragErr) {
    const isFragTimeout = fragErr instanceof DOMException && fragErr.name === "TimeoutError";
    if (isFragTimeout) {
      log.warn(`fragment collection timed out, skipping`);
    } else {
      log.error(`fragment collection failed: ${String(fragErr)}`);
    }
  }
}

/**
 * A turn that reached the tool-call threshold is put before the agent; `fireAfterTurnSignal` gates it.
 */
export async function signalAfterTurn(record: AfterTurnRecord, deps: AfterTurnDeps): Promise<void> {
  await deps.evaluateHardTrigger({
    toolMetas: record.toolCalls,
    sessionKey: record.sessionKey,
    trigger: record.trigger,
    senderId: record.senderId,
    started: record.started ?? Date.now(),
    configDir: resolveConfigDir(),
    config: record.config,
  });
}

async function quietly(work: () => Promise<void>, what: string): Promise<void> {
  try {
    await work();
  } catch (err) {
    // The cognitive layer never holds the reply, and a failed write is logged, not raised.
    log.warn(`cognitive write-path skipped (${what}): ${String(err)}`);
  }
}

function depsToUse(deps: AfterTurnDeps | undefined): Promise<AfterTurnDeps> {
  return deps ? Promise.resolve(deps) : loadDefaultDeps();
}

/**
 * Fires the write-back of a person's turn — the persona, the implicit feedback, the fragments.
 * Fire-and-forget by design: nothing here holds the reply, and nothing here throws.
 */
export function fireAfterTurnWriteBack(record: AfterTurnRecord, deps?: AfterTurnDeps): void {
  if (!record.sessionKey || !isWriteBackTurn(record.trigger) || !record.senderId) {
    return;
  }
  void depsToUse(deps).then((d) => quietly(() => writeBackAfterTurn(record, d), "write-back"));
}

/**
 * Fires the evolution signal of a turn that reached the tool-call threshold. Fire-and-forget
 * too; the threshold is the hard trigger's own (`cognitive.evolution.minToolCalls`, six by
 * default since 2027-01-02 — three until then), read by every site that asks.
 */
export function fireAfterTurnSignal(record: AfterTurnRecord, deps?: AfterTurnDeps): void {
  if (
    !record.sessionKey ||
    !reachesEvolutionSignalThreshold(record.toolCalls.length, record.config)
  ) {
    return;
  }
  void depsToUse(deps).then((d) => quietly(() => signalAfterTurn(record, d), "evolution signal"));
}

/**
 * Fires both for a turn whose record is whole in one place — a turn on a vendor's agent, which
 * the caller ran and saw to its end. The write-back and the signal each stand alone, so one
 * failing leaves the other its turn.
 */
export function fireAfterTurn(record: AfterTurnRecord, deps?: AfterTurnDeps): void {
  fireAfterTurnWriteBack(record, deps);
  fireAfterTurnSignal(record, deps);
}
