import { RequestError } from "@agentclientprotocol/sdk";

/**
 * The JSON-RPC error code an ACP agent answers with when it needs the user to
 * sign in (the protocol's `authRequired`).
 */
export const ACP_AUTH_REQUIRED_CODE = -32000;

export type AcpClientErrorCode =
  /** The agent answered -32000: it needs a sign-in before it will work. */
  | "auth_required"
  /** The agent speaks a protocol version this client cannot talk to. */
  | "protocol_version"
  /** The agent answered, but not in the shape the protocol says. */
  | "invalid_response"
  /** The agent answered with an error of its own. `agentCode` keeps it. */
  | "agent_error"
  /** The deadline passed; the agent was asked to drop the request. */
  | "timeout"
  /** Too many of our requests are already waiting for an answer. */
  | "too_many_requests"
  /** One frame from the agent passed the line cap. */
  | "frame_too_large"
  /** The connection ended before the agent answered. */
  | "connection_closed"
  /** The caller aborted the request. */
  | "cancelled";

export type AcpClientErrorDetail = {
  method?: string;
  agentCode?: number;
  cause?: unknown;
};

/** Why a request to an ACP agent failed, in terms the backend can decide on. */
export class AcpClientError extends Error {
  readonly code: AcpClientErrorCode;
  readonly method: string | undefined;
  readonly agentCode: number | undefined;

  constructor(code: AcpClientErrorCode, message: string, detail: AcpClientErrorDetail = {}) {
    super(message, detail.cause === undefined ? undefined : { cause: detail.cause });
    this.name = "AcpClientError";
    this.code = code;
    this.method = detail.method;
    this.agentCode = detail.agentCode;
  }

  /** The same failure, naming the request it belonged to when it did not yet. */
  forMethod(method: string): AcpClientError {
    return this.method === undefined
      ? new AcpClientError(this.code, this.message, {
          method,
          agentCode: this.agentCode,
          cause: this.cause,
        })
      : this;
  }
}

export function isAuthRequiredCode(code: unknown): boolean {
  return code === ACP_AUTH_REQUIRED_CODE;
}

/**
 * Folds whatever a request failed with into an AcpClientError: an agent error
 * keeps its code, an abort is a cancellation, and anything else means the
 * connection went away first.
 */
export function toAcpClientError(
  error: unknown,
  method: string,
  connectionFailure?: AcpClientError | null,
): AcpClientError {
  if (error instanceof AcpClientError) {
    return error.forMethod(method);
  }
  if (connectionFailure) {
    return connectionFailure.forMethod(method);
  }
  if (error instanceof RequestError) {
    if (isAuthRequiredCode(error.code)) {
      return new AcpClientError(
        "auth_required",
        `ACP agent needs a sign-in (${method}): ${error.message}`,
        {
          method,
          agentCode: error.code,
          cause: error,
        },
      );
    }
    return new AcpClientError(
      "agent_error",
      `ACP agent refused ${method} (${error.code}): ${error.message}`,
      {
        method,
        agentCode: error.code,
        cause: error,
      },
    );
  }
  if (isAbortError(error)) {
    return new AcpClientError("cancelled", `ACP request ${method} was cancelled`, {
      method,
      cause: error,
    });
  }
  return new AcpClientError(
    "connection_closed",
    `ACP connection closed before ${method} was answered`,
    {
      method,
      cause: error,
    },
  );
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}
