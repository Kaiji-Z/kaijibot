// A scripted ACP agent for the client-runtime tests: a real child process speaking
// NDJSON JSON-RPC over stdio, with its behavior chosen by command-line flags.
// It never calls a model. Every frame it sees or sends is appended to the log file
// given with --log=<path>, one JSON object a line, so a test can assert on the wire.
//
// Flags:
//   --log=<path>                 append every frame ({ dir: "in" | "out", frame }) to this file
//   --protocol-version=<n>       answer initialize with this protocolVersion (default 1)
//   --auth-error                 answer authenticate and session/new with -32000
//   --hang=<method,...>          never answer these requests (for deadlines and the pending cap)
//   --ask-permission             during session/prompt, ask the client for a tool permission
//                               (an answer other than "selected" ends the turn as cancelled)
//   --permission-session=<id>   the sessionId the permission request names (default: the prompted session)
//   --prompt-error=<code>        answer session/prompt with this JSON-RPC error code
//   --giant-line                 write 32 MiB without a newline, then wait
//   --exit-on-start=<code>       exit immediately with this code
//   --stderr-on-start=<text>    write this to stderr first (what an agent says before it refuses)
//   --replay                     mark the first streamed chunk _meta.isReplay
//   --agent-name=<name>          the agentInfo.name to answer initialize with (default fake-acp-agent)
//   --agent-version=<version>    the agentInfo.version to answer with (default 0.0.1)
//   --no-system-prompt-append    omit the antigravity systemPrompt.append capability
//   --models-named-by-id         name the models in the list by `id` (the default is the protocol's `modelId`)
//   --agy-session=<model>:<level>
//                               answer session/new and session/resume the way agy 1.6.7 did on
//                               2027-01-01: no models.currentModelId, the model and the thought
//                               level as config options, the list holding model-level variants;
//                               a config option write is answered as agy answered it on
//                               2027-01-02, with the whole option list, values updated
//   --config-options-by-update  (with --agy-session) answer a config option write with an empty
//                               result and announce it as a config_option_update instead
//   --turn-usage                answer session/prompt with the usage agy 1.6.7 reported on
//                               2027-01-01 (inputTokens … thoughtTokens, totalTokens)

import { appendFileSync } from "node:fs";

const argv = process.argv.slice(2);
const flag = (name) => {
  const hit = argv.find((value) => value === name || value.startsWith(`${name}=`));
  if (!hit) {
    return undefined;
  }
  const index = hit.indexOf("=");
  return index === -1 ? "" : hit.slice(index + 1);
};
const has = (name) => argv.includes(name);

const logPath = flag("--log");
const hangMethods = new Set((flag("--hang") ?? "").split(",").filter(Boolean));
const protocolVersion = Number(flag("--protocol-version") ?? "1");
const agentName = flag("--agent-name") ?? "fake-acp-agent";
const agentVersion = flag("--agent-version") ?? "0.0.1";
const systemPromptAppend = !has("--no-system-prompt-append");
const exitOnStart = flag("--exit-on-start");

function log(entry) {
  if (logPath) {
    appendFileSync(logPath, `${JSON.stringify(entry)}\n`);
  }
}

function send(frame) {
  log({ dir: "out", frame });
  process.stdout.write(`${JSON.stringify(frame)}\n`);
}

function reply(id, result) {
  send({ jsonrpc: "2.0", id, result });
}

function fail(id, code, message) {
  send({ jsonrpc: "2.0", id, error: { code, message } });
}

function notify(method, params) {
  send({ jsonrpc: "2.0", method, params });
}

if (flag("--stderr-on-start")) {
  process.stderr.write(`${flag("--stderr-on-start")}\n`);
}
if (exitOnStart !== undefined) {
  process.exit(Number(exitOnStart));
}

if (has("--giant-line")) {
  // 32 MiB on one line: past the client's 31 MiB frame cap, so it never ends.
  const chunk = "x".repeat(1024 * 1024);
  for (let index = 0; index < 32; index += 1) {
    process.stdout.write(chunk);
  }
}

const modelsNamedById = has("--models-named-by-id");
const agySession = flag("--agy-session");
const turnUsage = has("--turn-usage");

// agy 1.6.7's answer to session/new (2027-01-01): the model selector (category "model") and
// the thought level (category "thought_level") say what the session runs; the model list names
// each model and level as one id, `gemini-4-neon-high`.
const LEVELS = [
  ["low", "Low"],
  ["medium", "Medium"],
  ["high", "High"],
  ["xhigh", "Extra"],
];
// What the agy-shaped session runs now; a config option write changes it, as it does on agy.
const [agyModel, agyLevel] = (agySession || "gemini-4-neon:high").split(":");
const agyCurrent = { model: agyModel, level: agyLevel };
const agySessionShape = () => {
  const { model } = agyCurrent;
  const title = (value) => value.charAt(0).toUpperCase() + value.slice(1);
  const modelTitle = model
    .split("-")
    .map((part) => title(part))
    .join(" ");
  return {
    models: {
      availableModels: LEVELS.map(([value, label]) => ({
        modelId: `${model}-${value}`,
        name: `${modelTitle} (${label})`,
      })),
    },
    configOptions: agyConfigOptions(),
  };
};
const agyConfigOptions = () => [
  {
    id: "model",
    name: "Model",
    category: "model",
    type: "select",
    currentValue: agyCurrent.model,
    options: [{ value: agyCurrent.model, name: agyCurrent.model }],
  },
  {
    id: "thought_level",
    name: "Thinking Level",
    category: "thought_level",
    type: "select",
    currentValue: agyCurrent.level,
    options: LEVELS.map(([value, name]) => ({ value, name })),
  },
];

const sessionShape = (sessionId) => ({
  sessionId,
  modes: {
    currentModeId: "code",
    availableModes: [
      { id: "code", name: "Code" },
      { id: "ask", name: "Ask" },
    ],
  },
  ...(agySession
    ? agySessionShape()
    : {
        models: {
          currentModelId: "m-fast",
          availableModels: [
            { [modelsNamedById ? "id" : "modelId"]: "m-fast", name: "Fast" },
            { [modelsNamedById ? "id" : "modelId"]: "m-pro", name: "Pro" },
          ],
        },
        configOptions: [
          {
            id: "effort",
            name: "Effort",
            category: "reasoning",
            type: "select",
            currentValue: "medium",
            options: [
              { value: "low", name: "Low" },
              { value: "medium", name: "Medium" },
              { value: "high", name: "High" },
            ],
          },
        ],
      }),
});

const pendingPrompts = new Map();
let promptCount = 0;
let input = "";

process.stdin.setEncoding("utf8");
process.stdin.on("data", (text) => {
  input += text;
  let newline = input.indexOf("\n");
  while (newline !== -1) {
    const line = input.slice(0, newline).trim();
    input = input.slice(newline + 1);
    if (line) {
      handleLine(line);
    }
    newline = input.indexOf("\n");
  }
});
process.stdin.on("end", () => {
  process.exit(0);
});

function handleLine(line) {
  let frame;
  try {
    frame = JSON.parse(line);
  } catch {
    return;
  }
  log({ dir: "in", frame });
  const { id, method, params } = frame;
  const isRequest = id !== undefined && id !== null;

  if (method === undefined) {
    // A response to a request this agent made (the permission answer).
    if (answerResolver) {
      const resolve = answerResolver;
      answerResolver = null;
      resolve(frame.result);
    }
    return;
  }

  if (method === "$/cancel_request") {
    // Deliberately unanswered while hanging: the client's own deadline is what settles it.
    return;
  }

  switch (method) {
    case "initialize": {
      if (isRequest) {
        reply(id, {
          protocolVersion,
          agentCapabilities: {
            loadSession: true,
            sessionCapabilities: { resume: {}, close: {}, list: {}, fork: {} },
            promptCapabilities: { image: true, embeddedContext: true },
            mcpCapabilities: { http: true },
            // A vendor puts its extensions under the capability's own _meta, as Antigravity does.
            ...(systemPromptAppend
              ? { _meta: { antigravity: { tier: "free", systemPrompt: { append: true } } } }
              : {}),
          },
          authMethods: [
            { id: "oauth-personal", name: "OAuth" },
            { id: "gemini-api-key", name: "API key" },
          ],
          agentInfo: { name: agentName, version: agentVersion },
          ...(systemPromptAppend
            ? { _meta: { antigravity: { systemPrompt: { append: true } } } }
            : {}),
        });
      }
      return;
    }
    case "authenticate": {
      if (isRequest) {
        if (has("--auth-error")) {
          fail(id, -32000, "Authentication required");
        } else {
          reply(id, {});
        }
      }
      return;
    }
    case "session/new": {
      if (isRequest) {
        if (has("--auth-error")) {
          fail(id, -32000, "Authentication required");
        } else {
          reply(id, sessionShape("s-new"));
        }
      }
      return;
    }
    case "session/load":
    case "session/resume": {
      if (isRequest) {
        if (hangMethods.has(method)) {
          return;
        }
        reply(id, sessionShape(params?.sessionId ?? "s-unknown"));
      }
      return;
    }
    case "session/list": {
      if (isRequest) {
        if (hangMethods.has(method)) {
          return;
        }
        reply(id, {
          sessions: [{ sessionId: "s-1", cwd: "/tmp", title: "Earlier" }],
        });
      }
      return;
    }
    case "session/set_mode": {
      if (isRequest) {
        reply(id, { mode: params?.modeId === "ask" ? "changed" : "unchanged" });
      }
      return;
    }
    case "session/set_model": {
      if (isRequest) {
        reply(id, { modelId: params?.modelId ?? "m-fast" });
      }
      return;
    }
    case "session/set_config_option": {
      if (isRequest) {
        if (agySession) {
          // agy 1.6.7 (2027-01-02): the write's result is the whole option list, values updated,
          // and the same list goes out as a config_option_update notification.
          if (params?.configId === "model") {
            agyCurrent.model = params?.value;
          }
          if (params?.configId === "thought_level") {
            agyCurrent.level = params?.value;
          }
          const sessionId = params?.sessionId ?? "s-new";
          if (has("--config-options-by-update")) {
            notify("session/update", {
              sessionId,
              update: { sessionUpdate: "config_option_update", configOptions: agyConfigOptions() },
            });
            reply(id, {});
          } else {
            reply(id, { configOptions: agyConfigOptions() });
            notify("session/update", {
              sessionId,
              update: { sessionUpdate: "config_option_update", configOptions: agyConfigOptions() },
            });
          }
          return;
        }
        reply(id, {
          configOptions: [
            {
              id: params?.configId ?? "effort",
              name: "Effort",
              category: "reasoning",
              type: "select",
              currentValue: params?.value ?? "medium",
              options: [],
            },
          ],
        });
      }
      return;
    }
    case "session/prompt": {
      if (isRequest) {
        if (hangMethods.has(method)) {
          pendingPrompts.set(id, params);
          return;
        }
        void runPrompt(id, params);
      }
      return;
    }
    case "session/cancel": {
      for (const promptId of pendingPrompts.keys()) {
        pendingPrompts.delete(promptId);
        reply(promptId, { stopReason: "cancelled" });
      }
      return;
    }
    default: {
      if (isRequest) {
        fail(id, -32601, `Unknown method: ${method}`);
      }
    }
  }
}

async function runPrompt(id, params) {
  const sessionId = params?.sessionId ?? "s-new";
  const promptError = flag("--prompt-error");
  if (promptError !== undefined) {
    fail(id, Number(promptError), "Prompt failed");
    return;
  }

  if (has("--ask-permission")) {
    const permissionId = `perm-${++promptCount}`;
    // A permission request is a request: it carries an id, and the client answers to that id.
    send({
      jsonrpc: "2.0",
      id: permissionId,
      method: "session/request_permission",
      params: {
        sessionId: flag("--permission-session") ?? sessionId,
        toolCall: {
          toolCallId: "tc-1",
          title: "Write a file",
          kind: "edit",
          status: "pending",
          content: [{ type: "content", content: { type: "text", text: "notes.md" } }],
        },
        options: [
          { optionId: "allow", name: "Allow", kind: "allow_once" },
          { optionId: "reject", name: "Reject", kind: "reject_once" },
        ],
      },
    });
    // The answer arrives as a frame without a method and is routed by handleLine.
    const answer = await new Promise((resolve) => {
      answerResolver = resolve;
    });
    log({ dir: "note", note: "permissionAnswer", answer, permissionId });
    if (answer?.outcome?.outcome !== "selected") {
      reply(id, { stopReason: "cancelled" });
      return;
    }
  }

  promptCount += 1;
  const replay = has("--replay") ? { isReplay: true } : undefined;
  notify("session/update", {
    sessionId,
    update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Hello" } },
    ...(replay ? { _meta: replay } : {}),
  });
  notify("session/update", {
    sessionId,
    update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: " world" } },
  });
  notify("session/update", {
    sessionId,
    update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "thinking…" } },
  });
  notify("session/update", {
    sessionId,
    update: {
      sessionUpdate: "tool_call",
      toolCallId: "tc-1",
      title: "Read notes.md",
      kind: "read",
      status: "pending",
      content: { type: "content", content: { type: "text", text: "notes.md" } },
    },
  });
  notify("session/update", {
    sessionId,
    update: { sessionUpdate: "tool_call_update", toolCallId: "tc-1", status: "completed" },
  });
  notify("session/update", {
    sessionId,
    update: { sessionUpdate: "usage_update", used: 1200, size: 100000 },
  });
  notify("session/update", {
    sessionId,
    update: { sessionUpdate: "vendor/custom_update", payload: { kept: true } },
  });
  notify("session/update", { sessionId: 7, update: "not an object" });
  reply(id, {
    stopReason: "end_turn",
    ...(turnUsage
      ? {
          usage: {
            inputTokens: 18639,
            outputTokens: 251,
            cachedReadTokens: 0,
            cachedWriteTokens: 0,
            thoughtTokens: 199,
            totalTokens: 18890,
          },
        }
      : {}),
  });
}

let answerResolver = null;
