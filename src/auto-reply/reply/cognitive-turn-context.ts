import type { CorrectionRecord } from "../../cognitive/correction/types.js";
import type { ModeClassification, PersonaTree } from "../../cognitive/types.js";
import type { KaijiBotConfig } from "../../config/types.kaijibot.js";
import { logVerbose } from "../../globals.js";

/**
 * The cognitive context of one message — who is speaking (their persona, the corrections they
 * gave), the mode the message is classified into, the handshake after a long gap — built the
 * same way for the turn of the embedded loop and the turn of a bot that runs on a vendor's
 * agent (`dispatch-acp.ts` hands it to that agent in front of the user's words).
 *
 * Two parts come back, as `buildCognitiveModePrompt` tells them apart: `cognitivePrompt` is the
 * session-level section (persona, interaction guidance, handshake), which the embedded loop
 * puts in the system prompt, or in the turn under `stableSystemPrompt`; `turnContext` is the
 * per-turn section (the corrections relevant to this message, the mode), which goes in front
 * of the user's words on every turn.
 */

export type MessageCognitiveContext = {
  /** Who is speaking, by the cognitive layer's identity; undefined when the message names no one. */
  userId: string | undefined;
  persona: PersonaTree | undefined;
  corrections: CorrectionRecord[] | undefined;
  /** The session-level section; empty when the cognitive layer is off or says nothing. */
  cognitivePrompt: string;
  /** The per-turn section: the relevant corrections and the mode. */
  turnContext: string;
  classification: ModeClassification;
};

export async function buildMessageCognitiveContext(params: {
  cfg: KaijiBotConfig;
  sessionCtx: { SenderId?: string };
  agentId: string;
  /** The message as the user typed it, without the structural context. */
  message: string;
  /**
   * The evolution section names the embedded loop's tools (`patch_skill`,
   * `evaluate_skill_evolution`); a turn that runs on a vendor's agent has none of them and
   * passes false. Left out, the config decides.
   */
  evolutionEnabled?: boolean;
}): Promise<MessageCognitiveContext> {
  const { cfg, sessionCtx, agentId, message } = params;
  const { buildCognitiveModePrompt, shouldBuildHandshake } =
    await import("../../cognitive/context-writer.js");
  const { looksLikeImperativeInjection } = await import("../../cognitive/insight/llm-engine.js");
  const { PersonaStore } = await import("../../cognitive/persona/store.js");
  const { resolveConfigDir } = await import("../../utils.js");
  const cognitiveCfg = cfg.cognitive;
  // Same key as every persona and correction write path: resolveCognitiveUserId lowercases
  // the id, and the stores match it exactly. Reading with the raw SenderId split WeChat ids
  // that contain uppercase letters across two persona files and injected neither.
  const { resolveCognitiveUserId } = await import("../../cognitive/identity.js");
  const userId = resolveCognitiveUserId(undefined, sessionCtx.SenderId) ?? undefined;
  let persona: PersonaTree | undefined;
  let corrections: CorrectionRecord[] | undefined;
  if (userId) {
    const store = new PersonaStore(resolveConfigDir());
    persona = await store.load(agentId, userId);
  }
  try {
    if (cognitiveCfg?.correction?.enabled !== false) {
      const { CorrectionStore } = await import("../../cognitive/correction/store.js");
      if (userId) {
        const corrStore = new CorrectionStore(resolveConfigDir());
        corrections = await corrStore.listActive(agentId, userId);
      }
    }
  } catch {}
  const evolutionEnabled = params.evolutionEnabled ?? cognitiveCfg?.evolution?.enabled !== false;
  const {
    prompt: cognitivePrompt,
    turnContext,
    classification,
  } = buildCognitiveModePrompt({
    message,
    cognitiveEnabled: cognitiveCfg?.enabled,
    evolutionEnabled,
    persona,
    corrections,
    pendingInsightDelivery: persona?.feedbackProfile.pendingInsightDelivery ?? null,
    handshakeConfig: cognitiveCfg?.handshake,
  });

  // Clear the pending insight only when the handshake section actually
  // carried its cue into this turn's prompt. Clearing unconditionally would
  // silently consume the undelivered insight for users who return within
  // minGapHours of their last interaction; when the cue was dropped by the
  // imperative-injection filter, the pending stays for the 24h TTL instead
  // (security drop must not re-arm delivery, but also must not wipe state
  // the filter flagged only tentatively).
  const pendingInsight = persona?.feedbackProfile.pendingInsightDelivery;
  if (
    persona &&
    pendingInsight &&
    userId &&
    shouldBuildHandshake(persona, cognitiveCfg?.handshake) &&
    !looksLikeImperativeInjection(pendingInsight.candidate.content)
  ) {
    const store = new PersonaStore(resolveConfigDir());
    await store.update(agentId, userId, (current) => {
      current.feedbackProfile.pendingInsightDelivery = null;
      return current;
    });
  }

  if (cognitiveCfg?.enabled !== false) {
    const { buildContextManifest } = await import("../../cognitive/context-manifest.js");
    const manifest = buildContextManifest({
      classification,
      persona,
      selectedCorrections: corrections ?? [],
      totalCorrectionsAvailable: corrections?.length ?? 0,
      evolutionEnabled,
    });
    logVerbose(
      `context manifest: mode=${manifest.mode} persona=${manifest.personaActive} corrections=${manifest.correctionsInjected}/${manifest.correctionsAvailable} evolution=${manifest.evolutionSectionActive}`,
    );
  }

  return {
    userId,
    persona,
    corrections,
    cognitivePrompt,
    turnContext,
    classification,
  };
}
