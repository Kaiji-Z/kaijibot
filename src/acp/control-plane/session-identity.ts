import type { KaijiBotConfig } from "../../config/types.kaijibot.js";
import { logVerbose } from "../../globals.js";

/**
 * What a session on a vendor's agent is told about itself as it starts.
 *
 * The embedded loop's system prompt carries who the assistant is — the workspace's context
 * files (AGENTS.md, SOUL.md, IDENTITY.md, USER.md, TOOLS.md, MEMORY.md…) — while a vendor's
 * agent would have only whatever it reads on its own from the same directory. So the session
 * is started with that text as the system prompt's append (agy: `session/new` carries it in
 * `_meta.antigravity.systemPrompt.append`, and the agent keeps it with the session): the
 * identity line, the ranking of the prompt's layers, the constitution, and the project-context
 * layers exactly as the embedded prompt builds them — the same files, in the same order, in
 * the same words. What is the embedded loop's own stays out: its tools, its skills, its CLI,
 * its runtime.
 *
 * The files are read from the workspace at the moment a session starts, not from a session's
 * snapshot, so every new session — the first message, a switch of backend, a fresh start —
 * has them as they are then.
 */
export async function buildAcpSessionIdentityPrompt(params: {
  cfg: KaijiBotConfig;
  agentId: string;
  workspaceDir: string;
}): Promise<string> {
  const [{ resolveBootstrapContextForRun }, prompt] = await Promise.all([
    import("../../agents/bootstrap-files.js"),
    import("../../agents/system-prompt.js"),
  ]);
  const { contextFiles } = await resolveBootstrapContextForRun({
    workspaceDir: params.workspaceDir,
    config: params.cfg,
    agentId: params.agentId,
    warn: (message) => logVerbose(`acp session identity: ${message}`),
  });
  const layers = prompt.buildProjectContextPromptLayers(contextFiles);
  return [
    prompt.KAIJIBOT_IDENTITY_LINE,
    "",
    ...prompt.buildContextLayerPrioritySection(),
    ...prompt.buildSafetySection(),
    layers.stable,
    ...(layers.dynamic ? ["", layers.dynamic] : []),
  ].join("\n");
}
