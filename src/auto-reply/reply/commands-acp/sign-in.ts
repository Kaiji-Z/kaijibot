import { formatAcpRuntimeErrorText } from "../../../acp/runtime/error-text.js";
import { toAcpRuntimeError } from "../../../acp/runtime/errors.js";
import { requireAcpRuntimeBackend } from "../../../acp/runtime/registry.js";
import type { AcpRuntimeSignInStep } from "../../../acp/runtime/types.js";
import type { CommandHandlerResult, HandleCommandsParams } from "../commands-types.js";
import { stopWithText } from "./shared.js";

/**
 * `/acp login` starts the backend's own sign-in and shows its link; `/acp login <code>`
 * hands back the code the user got. The backend does the signing (for Antigravity, agy's
 * own `agy login --no-browser`); this only carries the two words between chat and backend.
 */
export async function handleAcpLoginAction(
  params: HandleCommandsParams,
  restTokens: string[],
): Promise<CommandHandlerResult> {
  let backend: ReturnType<typeof requireAcpRuntimeBackend>;
  try {
    backend = requireAcpRuntimeBackend(params.cfg.acp?.backend);
  } catch (error) {
    const acpError = toAcpRuntimeError({
      error,
      fallbackCode: "ACP_BACKEND_MISSING",
      fallbackMessage: "No ACP runtime backend is in use.",
    });
    return stopWithText(`⚠️ ${formatAcpRuntimeErrorText(acpError)}`);
  }
  if (!backend.runtime.signIn) {
    return stopWithText(
      `⚠️ The ACP backend in use (${backend.id}) has no sign-in of its own; sign in the way that backend documents.`,
    );
  }
  const code = restTokens.join(" ").trim();
  let step: AcpRuntimeSignInStep;
  try {
    step = await backend.runtime.signIn(code ? { code } : {});
  } catch (error) {
    const acpError = toAcpRuntimeError({
      error,
      fallbackCode: "ACP_BACKEND_UNAVAILABLE",
      fallbackMessage: "The sign-in could not be started.",
    });
    step = { kind: "failed", message: formatAcpRuntimeErrorText(acpError) };
  }
  const mark = step.kind === "done" ? "✅ " : step.kind === "failed" ? "⚠️ " : "🔐 ";
  const text = step.kind === "url" ? `${step.message}\n${step.url}` : step.message;
  return stopWithText(`${mark}${text}`);
}
