import type { AgentTool } from "../../agent-engine/types.js";
import { toToolDefinitions } from "../pi-tool-definition-adapter.js";

// We always pass tools via `customTools` so our policy filtering, sandbox integration,
// and extended toolset remain consistent across providers.
type AnyAgentTool = AgentTool;

export function splitSdkTools(options: {
  tools: AnyAgentTool[];
  sandboxEnabled: boolean;
  visibleToolErrors?: boolean;
  untrustedMarking?: boolean;
}): {
  builtInTools: AnyAgentTool[];
  customTools: ReturnType<typeof toToolDefinitions>;
} {
  const { tools, visibleToolErrors, untrustedMarking } = options;
  return {
    builtInTools: [],
    customTools: toToolDefinitions(tools, { visibleToolErrors, untrustedMarking }),
  };
}
