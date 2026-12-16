import type { StreamFn } from "kaijibot/plugin-sdk/agent-harness-runtime";
import {
  definePluginEntry,
  type ProviderAuthContext,
  type ProviderAuthMethod,
  type ProviderAuthMethodNonInteractiveContext,
  type ProviderResolveDynamicModelContext,
  type ProviderRuntimeModel,
  type ProviderWrapStreamFnContext,
} from "kaijibot/plugin-sdk/plugin-entry";
import { upsertAuthProfileWithLock } from "kaijibot/plugin-sdk/provider-auth";
import {
  applyAuthProfileConfig,
  buildApiKeyCredential,
  ensureApiKeyFromOptionEnvOrPrompt,
  normalizeApiKeyInput,
  normalizeOptionalSecretInput,
  type SecretInput,
  validateApiKeyInput,
} from "kaijibot/plugin-sdk/provider-auth-api-key";
import {
  buildProviderReplayFamilyHooks,
  normalizeModelCompat,
} from "kaijibot/plugin-sdk/provider-model-shared";
import { createToolStreamWrapper } from "kaijibot/plugin-sdk/provider-stream-shared";
import { fetchZaiUsage, resolveLegacyPiAgentAccessToken } from "kaijibot/plugin-sdk/provider-usage";
import { normalizeLowercaseStringOrEmpty } from "kaijibot/plugin-sdk/string-coerce-runtime";
import { detectZaiEndpoint, type ZaiEndpointId } from "./detect.js";
import { zaiMediaUnderstandingProvider } from "./media-understanding-provider.js";
import {
  buildZaiModelDefinition,
  resolveZaiDeclaredThinkingLevelMap,
} from "./model-definitions.js";
import { applyZaiConfig, applyZaiProviderConfig, ZAI_DEFAULT_MODEL_REF } from "./onboard.js";

const PROVIDER_ID = "zai";
const GLM5_TEMPLATE_MODEL_ID = "glm-4.7";
const PROFILE_ID = "zai:default";
type UpsertAuthProfileParams = Parameters<typeof upsertAuthProfileWithLock>[0];

async function upsertAuthProfileWithLockOrThrow(params: UpsertAuthProfileParams): Promise<void> {
  const updated = await upsertAuthProfileWithLock(params);
  if (!updated) {
    throw new Error(
      "Failed to update auth profile store; the auth store lock may be busy. Wait a moment and retry.",
    );
  }
}

function resolveGlm5ForwardCompatModel(
  ctx: ProviderResolveDynamicModelContext,
): ProviderRuntimeModel | undefined {
  const trimmedModelId = ctx.modelId.trim();
  if (!normalizeLowercaseStringOrEmpty(trimmedModelId).startsWith("glm-5")) {
    return undefined;
  }

  const existing = ctx.modelRegistry.find(
    PROVIDER_ID,
    trimmedModelId,
  ) as ProviderRuntimeModel | null;
  if (existing) {
    return existing;
  }

  const def = buildZaiModelDefinition({ id: trimmedModelId });
  const template = ctx.modelRegistry.find(
    PROVIDER_ID,
    GLM5_TEMPLATE_MODEL_ID,
  ) as ProviderRuntimeModel | null;
  return normalizeModelCompat({
    ...template,
    id: def.id,
    name: def.name,
    api: "openai-completions",
    provider: PROVIDER_ID,
    reasoning: def.reasoning,
    input: def.input,
    cost: def.cost,
    contextWindow: def.contextWindow,
    maxTokens: def.maxTokens,
  } as ProviderRuntimeModel);
}

// glm-5.3 models always think. The API rejects `thinking: { type: "disabled" }`
// (HTTP 400, code 1210) and takes `reasoning_effort` low, high or max instead.
// pi-ai asks for disabled thinking whenever a call passes no reasoning option,
// so background single-turn calls on these models came back empty. The map
// names the effort to send in place of "off"; whoever can send it reads it here.
// It also names the effort of every other level that asks for a specific one. The
// request the agent loop builds for a zai model carries no effort, so each level
// used to run at the provider's default. "high" and "adaptive" are left out on
// purpose: a request at those levels goes out as built, and the provider keeps
// picking the effort. The level is read off each call, not off the run: the
// loop can move a later step to another level in-run.
const GLM53_EFFORT_BY_LEVEL = {
  off: "low",
  minimal: "low",
  low: "low",
  medium: "high",
  xhigh: "max",
} as const;

/** The reasoning level one model call asks for (`options.reasoning`). */
type ZaiCallReasoning = NonNullable<Parameters<StreamFn>[2]>["reasoning"];

/** A run's thinking level, or the reasoning level a single call asks for. */
type ZaiCallThinkingLevel = ProviderWrapStreamFnContext["thinkingLevel"] | ZaiCallReasoning;

function isAlwaysThinkingModel(model: { id: string }): boolean {
  if (resolveZaiDeclaredThinkingLevelMap(model.id)?.off !== undefined) {
    return true;
  }
  const modelId = normalizeLowercaseStringOrEmpty(model.id).trim();
  return modelId === "glm-5.3" || modelId.startsWith("glm-5.3-");
}

/**
 * The effort a call asks for by its level on a model that always thinks: the
 * map's levels, plus pi's other name for the top one ("max", which the loop
 * sends for a step escalated to the top tier). "high" is left out here as in
 * the map — the provider keeps picking that effort.
 */
function resolveGlm53CallEffort(level: ZaiCallThinkingLevel): string | undefined {
  switch (level) {
    case "minimal":
    case "low":
      return "low";
    case "medium":
      return "high";
    case "xhigh":
    case "max":
      return "max";
    default:
      return undefined;
  }
}

// pi-ai's bundled catalog carries a level map for the models it lists: `null`
// hides a level, and `off` may be mapped without naming an effort. The loop
// reads a mapped `off` as the effort of a model that always thinks, so the map
// is settled here for every zai model: a model that always thinks gets the
// effort of each level, and a model that switches thinking off carries no `off`.
function reconcileThinkingLevelMap(model: ProviderRuntimeModel): ProviderRuntimeModel {
  if (isAlwaysThinkingModel(model)) {
    const declared = resolveZaiDeclaredThinkingLevelMap(model.id) ?? GLM53_EFFORT_BY_LEVEL;
    if (model.thinkingLevelMap?.off === declared.off) {
      return model;
    }
    return { ...model, thinkingLevelMap: { ...model.thinkingLevelMap, ...declared } };
  }
  if (model.thinkingLevelMap?.off === undefined) {
    return model;
  }
  const thinkingLevelMap = { ...model.thinkingLevelMap };
  delete thinkingLevelMap.off;
  return { ...model, thinkingLevelMap };
}

// A model the loop resolves from the plan or a catalog carries the output cap
// of its definition, and pi-ai sends that cap as `max_tokens`. The API takes it
// up to 131072 and answers 400 (code 1210) above that, which five manifest
// entries exceed (glm-5.1 and glm-5-turbo were rejected with 131100). pi-ai
// 0.79.4 sent no cap, so the larger number used to be metadata only.
const ZAI_MAX_OUTPUT_TOKENS = 131072;

function clampZaiModelMaxTokens(model: ProviderRuntimeModel): ProviderRuntimeModel {
  if (typeof model.maxTokens !== "number" || model.maxTokens <= ZAI_MAX_OUTPUT_TOKENS) {
    return model;
  }
  return { ...model, maxTokens: ZAI_MAX_OUTPUT_TOKENS };
}

function resolveZaiDefaultModel(modelIdOverride?: string): string {
  return modelIdOverride ? `zai/${modelIdOverride}` : ZAI_DEFAULT_MODEL_REF;
}

function isTrueParam(value: unknown): boolean {
  return value === true;
}

function shouldPreserveZaiThinking(extraParams?: Record<string, unknown>): boolean {
  return isTrueParam(extraParams?.preserveThinking) || isTrueParam(extraParams?.preserve_thinking);
}

function isDisabledThinkingLevel(thinkingLevel: ZaiCallThinkingLevel) {
  return thinkingLevel === "off";
}

/**
 * The level a call is answered at: the run's, except for a call that asks for
 * another reasoning level. In-run escalation moves a later step to a level
 * above the run's (docs/auto-thinking-levels.md), and a wrapper built once for
 * the run would answer that step at the run's effort. "adaptive" runs at
 * "medium" and an unset level at "off", so those calls are the run's own.
 */
function resolveZaiCallThinkingLevel(
  runLevel: ProviderWrapStreamFnContext["thinkingLevel"],
  reasoning: ZaiCallReasoning,
): ZaiCallThinkingLevel {
  const runCallLevel = runLevel === "adaptive" ? "medium" : (runLevel ?? "off");
  return reasoning !== undefined && reasoning !== runCallLevel ? reasoning : runLevel;
}

function createZaiPayloadPatchStreamWrapper(
  baseStreamFn: StreamFn | undefined,
  patchFn: (params: {
    payload: Record<string, unknown>;
    model: Parameters<StreamFn>[0];
    reasoning: ZaiCallReasoning;
  }) => void,
): StreamFn {
  if (!baseStreamFn) {
    throw new Error("zai stream: base stream fn not provided");
  }
  const wrapper: StreamFn = (model, context, options) => {
    const originalOnPayload = options?.onPayload;
    return baseStreamFn(model, context, {
      ...options,
      onPayload: (payload) => {
        if (payload && typeof payload === "object") {
          patchFn({
            payload: payload as Record<string, unknown>,
            model,
            reasoning: options?.reasoning,
          });
        }
        return originalOnPayload?.(payload, model);
      },
    });
  };
  return wrapper;
}

function resolveZaiDefaultToolStreamExtraParams(
  extraParams: Record<string, unknown> | undefined,
): Record<string, unknown> {
  return {
    ...extraParams,
    tool_stream: extraParams?.tool_stream !== false,
  };
}

function wrapZaiStreamFn(ctx: ProviderWrapStreamFnContext) {
  let streamFn = createToolStreamWrapper(ctx.streamFn, ctx.extraParams?.tool_stream !== false);
  const preserveThinking = shouldPreserveZaiThinking(ctx.extraParams);
  const thinkingLevel = ctx.thinkingLevel;

  // Every run is wrapped: the loop can move a later step to another level
  // in-run, in any run. "high", "adaptive" and an unset level are still sent
  // exactly as built, so a call at the run's own level is not touched.
  streamFn = createZaiPayloadPatchStreamWrapper(streamFn, ({ payload, model, reasoning }) => {
    if (model.api !== "openai-completions" || model.provider !== PROVIDER_ID) {
      return;
    }

    const callLevel = resolveZaiCallThinkingLevel(thinkingLevel, reasoning);

    if (isDisabledThinkingLevel(callLevel)) {
      const offEffort = model.thinkingLevelMap?.off;
      if (typeof offEffort === "string") {
        // The model always thinks and rejects "disabled": run it at its lowest effort.
        delete payload.thinking;
        payload.reasoning_effort = offEffort;
        return;
      }
      payload.thinking = { type: "disabled" };
      return;
    }

    if (isAlwaysThinkingModel(model)) {
      const effort = resolveGlm53CallEffort(callLevel);
      if (effort !== undefined) {
        // The model always thinks: the level names how hard.
        delete payload.thinking;
        payload.reasoning_effort = effort;
      }
    }

    if (preserveThinking) {
      payload.thinking = { type: "enabled", clear_thinking: false };
    }
  });

  return streamFn;
}

async function promptForZaiEndpoint(ctx: ProviderAuthContext): Promise<ZaiEndpointId> {
  return await ctx.prompter.select<ZaiEndpointId>({
    message: "Select Z.AI endpoint",
    initialValue: "global",
    options: [
      { value: "global", label: "Global", hint: "Z.AI Global (api.z.ai)" },
      { value: "cn", label: "CN", hint: "Z.AI CN (open.bigmodel.cn)" },
      {
        value: "coding-global",
        label: "Coding-Plan-Global",
        hint: "GLM Coding Plan Global (api.z.ai)",
      },
      {
        value: "coding-cn",
        label: "Coding-Plan-CN",
        hint: "GLM Coding Plan CN (open.bigmodel.cn)",
      },
    ],
  });
}

async function runZaiApiKeyAuth(
  ctx: ProviderAuthContext,
  endpoint?: ZaiEndpointId,
): Promise<{
  profiles: Array<{ profileId: string; credential: ReturnType<typeof buildApiKeyCredential> }>;
  configPatch: ReturnType<typeof applyZaiProviderConfig>;
  defaultModel: string;
  notes?: string[];
}> {
  let capturedSecretInput: SecretInput | undefined;
  let capturedCredential = false;
  let capturedMode: "plaintext" | "ref" | undefined;
  const apiKey = await ensureApiKeyFromOptionEnvOrPrompt({
    token:
      normalizeOptionalSecretInput(ctx.opts?.zaiApiKey) ??
      normalizeOptionalSecretInput(ctx.opts?.token),
    tokenProvider: normalizeOptionalSecretInput(ctx.opts?.zaiApiKey)
      ? PROVIDER_ID
      : normalizeOptionalSecretInput(ctx.opts?.tokenProvider),
    secretInputMode:
      ctx.allowSecretRefPrompt === false
        ? (ctx.secretInputMode ?? "plaintext")
        : ctx.secretInputMode,
    config: ctx.config,
    expectedProviders: [PROVIDER_ID, "z-ai"],
    provider: PROVIDER_ID,
    envLabel: "ZAI_API_KEY",
    promptMessage: "Enter Z.AI API key",
    normalize: normalizeApiKeyInput,
    validate: validateApiKeyInput,
    prompter: ctx.prompter,
    setCredential: async (key, mode) => {
      capturedSecretInput = key;
      capturedCredential = true;
      capturedMode = mode;
    },
  });
  if (!capturedCredential) {
    throw new Error("Missing Z.AI API key.");
  }
  const credentialInput = capturedSecretInput ?? "";

  const detected = await detectZaiEndpoint({ apiKey, ...(endpoint ? { endpoint } : {}) });
  const modelIdOverride = detected?.modelId;
  const nextEndpoint = detected?.endpoint ?? endpoint ?? (await promptForZaiEndpoint(ctx));
  return {
    profiles: [
      {
        profileId: PROFILE_ID,
        credential: buildApiKeyCredential(
          PROVIDER_ID,
          credentialInput,
          undefined,
          capturedMode ? { secretInputMode: capturedMode } : undefined,
        ),
      },
    ],
    configPatch: applyZaiProviderConfig(ctx.config, {
      ...(nextEndpoint ? { endpoint: nextEndpoint } : {}),
      ...(modelIdOverride ? { modelId: modelIdOverride } : {}),
    }),
    defaultModel: resolveZaiDefaultModel(modelIdOverride),
    ...(detected?.note ? { notes: [detected.note] } : {}),
  };
}

async function runZaiApiKeyAuthNonInteractive(
  ctx: ProviderAuthMethodNonInteractiveContext,
  endpoint?: ZaiEndpointId,
) {
  const resolved = await ctx.resolveApiKey({
    provider: PROVIDER_ID,
    flagValue: normalizeOptionalSecretInput(ctx.opts.zaiApiKey),
    flagName: "--zai-api-key",
    envVar: "ZAI_API_KEY",
  });
  if (!resolved) {
    return null;
  }
  const detected = await detectZaiEndpoint({
    apiKey: resolved.key,
    ...(endpoint ? { endpoint } : {}),
  });
  const modelIdOverride = detected?.modelId;
  const nextEndpoint = detected?.endpoint ?? endpoint;

  if (resolved.source !== "profile") {
    const credential = ctx.toApiKeyCredential({
      provider: PROVIDER_ID,
      resolved,
    });
    if (!credential) {
      return null;
    }
    await upsertAuthProfileWithLockOrThrow({
      profileId: PROFILE_ID,
      credential,
      agentDir: ctx.agentDir,
    });
  }

  const next = applyAuthProfileConfig(ctx.config, {
    profileId: PROFILE_ID,
    provider: PROVIDER_ID,
    mode: "api_key",
  });
  return applyZaiConfig(next, {
    ...(nextEndpoint ? { endpoint: nextEndpoint } : {}),
    ...(modelIdOverride ? { modelId: modelIdOverride } : {}),
  });
}

function buildZaiApiKeyMethod(params: {
  id: string;
  choiceId: string;
  choiceLabel: string;
  choiceHint?: string;
  endpoint?: ZaiEndpointId;
}): ProviderAuthMethod {
  return {
    id: params.id,
    label: params.choiceLabel,
    hint: params.choiceHint,
    kind: "api_key",
    wizard: {
      choiceId: params.choiceId,
      choiceLabel: params.choiceLabel,
      ...(params.choiceHint ? { choiceHint: params.choiceHint } : {}),
      groupId: "zai",
      groupLabel: "Z.AI",
      groupHint: "GLM Coding Plan / Global / CN",
    },
    run: async (ctx) => await runZaiApiKeyAuth(ctx, params.endpoint),
    runNonInteractive: async (ctx) => await runZaiApiKeyAuthNonInteractive(ctx, params.endpoint),
  };
}

export default definePluginEntry({
  id: PROVIDER_ID,
  name: "Z.AI Provider",
  description: "Bundled Z.AI provider plugin",
  register(api) {
    api.registerProvider({
      id: PROVIDER_ID,
      label: "Z.AI",
      aliases: ["z-ai", "z.ai"],
      docsPath: "/providers/models",
      envVars: ["ZAI_API_KEY", "Z_AI_API_KEY"],
      auth: [
        buildZaiApiKeyMethod({
          id: "api-key",
          choiceId: "zai-api-key",
          choiceLabel: "Z.AI API key",
        }),
        buildZaiApiKeyMethod({
          id: "coding-global",
          choiceId: "zai-coding-global",
          choiceLabel: "Coding-Plan-Global",
          choiceHint: "GLM Coding Plan Global (api.z.ai)",
          endpoint: "coding-global",
        }),
        buildZaiApiKeyMethod({
          id: "coding-cn",
          choiceId: "zai-coding-cn",
          choiceLabel: "Coding-Plan-CN",
          choiceHint: "GLM Coding Plan CN (open.bigmodel.cn)",
          endpoint: "coding-cn",
        }),
        buildZaiApiKeyMethod({
          id: "global",
          choiceId: "zai-global",
          choiceLabel: "Global",
          choiceHint: "Z.AI Global (api.z.ai)",
          endpoint: "global",
        }),
        buildZaiApiKeyMethod({
          id: "cn",
          choiceId: "zai-cn",
          choiceLabel: "CN",
          choiceHint: "Z.AI CN (open.bigmodel.cn)",
          endpoint: "cn",
        }),
      ],
      normalizeResolvedModel: ({ model }) =>
        clampZaiModelMaxTokens(reconcileThinkingLevelMap(model)),
      resolveDynamicModel: (ctx) => resolveGlm5ForwardCompatModel(ctx),
      ...buildProviderReplayFamilyHooks({
        family: "openai-compatible",
      }),
      prepareExtraParams: (ctx) => resolveZaiDefaultToolStreamExtraParams(ctx.extraParams),
      wrapStreamFn: (ctx) => wrapZaiStreamFn(ctx),
      // An always-thinking model runs at the provider's default effort unless the
      // user picks a level, so that effort is what the default level names.
      resolveDefaultThinkingLevel: ({ modelId }) =>
        isAlwaysThinkingModel({ id: modelId }) ? "high" : undefined,
      supportsXHighThinking: ({ modelId }) =>
        isAlwaysThinkingModel({ id: modelId }) ? true : undefined,
      isModernModelRef: ({ modelId }) => {
        const lower = normalizeLowercaseStringOrEmpty(modelId);
        return (
          lower.startsWith("glm-5") ||
          lower.startsWith("glm-4.7") ||
          lower.startsWith("glm-4.7-flash") ||
          lower.startsWith("glm-4.7-flashx")
        );
      },
      resolveUsageAuth: async (ctx) => {
        const apiKey = ctx.resolveApiKeyFromConfigAndStore({
          providerIds: [PROVIDER_ID, "z-ai"],
          envDirect: [ctx.env.ZAI_API_KEY, ctx.env.Z_AI_API_KEY],
        });
        if (apiKey) {
          return { token: apiKey };
        }
        const legacyToken = resolveLegacyPiAgentAccessToken(ctx.env, ["z-ai", "zai"]);
        return legacyToken ? { token: legacyToken } : null;
      },
      fetchUsageSnapshot: async (ctx) => await fetchZaiUsage(ctx.token, ctx.timeoutMs, ctx.fetchFn),
      isCacheTtlEligible: () => true,
    });
    api.registerMediaUnderstandingProvider(zaiMediaUnderstandingProvider);
  },
});
