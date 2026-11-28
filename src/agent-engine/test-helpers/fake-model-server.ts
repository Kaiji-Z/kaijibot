import http from "node:http";
import type { AddressInfo } from "node:net";

/**
 * Local fake model server for engine parity tests.
 *
 * It speaks just enough of the OpenAI chat.completions streaming protocol for
 * pi-ai's `openai-completions` transport. Every request body is recorded and
 * each request consumes one scripted response, so a scenario fully determines
 * what the model "says" and the test can assert on the exact bytes the engine
 * sent. Both engines (pi and the in-house loop) talk to the same server through
 * the same real transport, with no module mocking.
 */

/** One scripted model response. A script without a `finish` step ends mid-stream. */
export type ScriptStep =
  | { type: "text"; text: string }
  | { type: "reasoning"; text: string }
  | { type: "toolCall"; id: string; name: string; args: Record<string, unknown> }
  | { type: "finish"; reason: "stop" | "tool_calls" | "length" }
  | { type: "usage"; promptTokens: number; completionTokens: number }
  | { type: "httpError"; status: number; body: unknown }
  | { type: "delay"; ms: number };

export type RecordedRequest = {
  path: string;
  method: string;
  /** Parsed JSON request body. */
  body: Record<string, unknown>;
  /** Bearer token from the Authorization header, or undefined when absent. */
  bearer: string | undefined;
  /** True when the client closed the connection before the response completed. */
  clientAborted: boolean;
  /** Response kind the server produced for this request. */
  response: "sse" | "http_error" | "script_underflow";
  /** Wall-clock time (ms since the Unix epoch) when the request arrived. */
  receivedAt: number;
};

export type FakeModelServer = {
  /** Base URL to put in a provider config (the SDK appends `/chat/completions`). */
  baseUrl: string;
  /** Queue one scripted response per upcoming model request. */
  enqueue: (...scripts: ScriptStep[][]) => void;
  readonly requests: RecordedRequest[];
  /**
   * Resolves once `count` requests have been received. The matching script is
   * still streaming when the promise resolves, which lets a test abort or
   * steer mid-turn at a deterministic point.
   */
  waitForRequest: (count: number) => Promise<void>;
  close: () => Promise<void>;
};

const CREATED = 1_700_000_000;
const INTER_CHUNK_DELAY_MS = 5;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export async function startFakeModelServer(): Promise<FakeModelServer> {
  const queue: ScriptStep[][] = [];
  const requests: RecordedRequest[] = [];
  const waiters: Array<{ count: number; resolve: () => void }> = [];
  let chunkSeq = 0;

  const server = http.createServer((req, res) => {
    void handle(req, res).catch((err: unknown) => {
      // A malformed request must fail the test loudly instead of hanging it.
      res.writeHead(500, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          error: {
            message: `fake-model-server: handler failed: ${err instanceof Error ? err.message : String(err)}`,
          },
        }),
      );
    });
  });

  async function handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
    }
    const raw = Buffer.concat(chunks).toString("utf8");
    const parsedBody: unknown = raw ? JSON.parse(raw) : {};
    const body: Record<string, unknown> =
      parsedBody !== null && typeof parsedBody === "object" && !Array.isArray(parsedBody)
        ? (parsedBody as Record<string, unknown>)
        : {};
    const authorization = req.headers.authorization;
    const record: RecordedRequest = {
      path: req.url ?? "",
      method: req.method ?? "",
      body,
      bearer: typeof authorization === "string" ? authorization : undefined,
      clientAborted: false,
      response: "script_underflow",
      receivedAt: Date.now(),
    };
    requests.push(record);
    for (let index = waiters.length - 1; index >= 0; index -= 1) {
      if (waiters[index]?.count <= requests.length) {
        waiters[index]?.resolve();
        waiters.splice(index, 1);
      }
    }

    const steps = queue.shift();
    if (!steps) {
      res.writeHead(500, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          error: { message: "fake-model-server: no scripted response for this request" },
        }),
      );
      return;
    }

    const first = steps[0];
    if (first?.type === "httpError") {
      record.response = "http_error";
      res.writeHead(first.status, { "content-type": "application/json" });
      res.end(JSON.stringify(first.body));
      return;
    }

    record.response = "sse";
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      connection: "keep-alive",
    });
    let closed = false;
    res.on("close", () => {
      if (!res.writableEnded) {
        closed = true;
        record.clientAborted = true;
      }
    });

    const modelId = typeof body.model === "string" ? body.model : "fake-model";
    let toolCallIndex = 0;
    let usage = { promptTokens: 20, completionTokens: 7 };
    let finishReason: string | null = null;
    const sse = (delta: Record<string, unknown>): string => {
      chunkSeq += 1;
      return `data: ${JSON.stringify({
        id: `chatcmpl-${chunkSeq}`,
        object: "chat.completion.chunk",
        created: CREATED,
        model: modelId,
        choices: [{ index: 0, delta, finish_reason: null }],
      })}\n\n`;
    };

    res.write(sse({ role: "assistant", content: "" }));
    for (const step of steps) {
      if (closed) {
        break;
      }
      switch (step.type) {
        case "text":
          res.write(sse({ content: step.text }));
          break;
        case "reasoning":
          res.write(sse({ reasoning_content: step.text }));
          break;
        case "toolCall": {
          const args = JSON.stringify(step.args);
          // Split the argument JSON across two deltas so the engine has to
          // assemble it, exactly like real providers do.
          const splitAt = Math.max(1, Math.floor(args.length / 2));
          res.write(
            sse({
              tool_calls: [
                {
                  index: toolCallIndex,
                  id: step.id,
                  type: "function",
                  function: { name: step.name, arguments: "" },
                },
              ],
            }),
          );
          res.write(
            sse({
              tool_calls: [
                {
                  index: toolCallIndex,
                  function: { arguments: args.slice(0, splitAt) },
                },
              ],
            }),
          );
          res.write(
            sse({
              tool_calls: [{ index: toolCallIndex, function: { arguments: args.slice(splitAt) } }],
            }),
          );
          toolCallIndex += 1;
          break;
        }
        case "finish":
          finishReason = step.reason;
          break;
        case "usage":
          usage = { promptTokens: step.promptTokens, completionTokens: step.completionTokens };
          break;
        case "delay":
          await sleep(step.ms);
          continue;
        case "httpError":
          // Only meaningful as the first step; ignore elsewhere.
          break;
      }
      await sleep(INTER_CHUNK_DELAY_MS);
    }
    if (closed) {
      return;
    }
    if (finishReason) {
      chunkSeq += 1;
      res.write(
        `data: ${JSON.stringify({
          id: `chatcmpl-${chunkSeq}`,
          object: "chat.completion.chunk",
          created: CREATED,
          model: modelId,
          choices: [{ index: 0, delta: {}, finish_reason: finishReason }],
        })}\n\n`,
      );
      chunkSeq += 1;
      res.write(
        `data: ${JSON.stringify({
          id: `chatcmpl-${chunkSeq}`,
          object: "chat.completion.chunk",
          created: CREATED,
          model: modelId,
          choices: [],
          usage: {
            prompt_tokens: usage.promptTokens,
            completion_tokens: usage.completionTokens,
            total_tokens: usage.promptTokens + usage.completionTokens,
          },
        })}\n\n`,
      );
    }
    res.write("data: [DONE]\n\n");
    res.end();
  }

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address() as AddressInfo;

  return {
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    enqueue: (...scripts) => {
      queue.push(...scripts);
    },
    requests,
    waitForRequest: (count) =>
      new Promise<void>((resolve) => {
        if (requests.length >= count) {
          resolve();
          return;
        }
        waiters.push({ count, resolve });
      }),
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((err) => {
          if (err) {
            reject(err);
            return;
          }
          resolve();
        });
      }),
  };
}
