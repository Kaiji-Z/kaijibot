import {
  getApiProvider,
  registerApiProvider,
  type Api,
  type StreamOptions,
} from "@earendil-works/pi-ai/compat";
import { toProviderContext } from "../agent-engine/provider-context.js";
import type { StreamFn } from "../agent-engine/types.js";

const CUSTOM_API_SOURCE_PREFIX = "kaijibot-custom-api:";

export function getCustomApiRegistrySourceId(api: Api): string {
  return `${CUSTOM_API_SOURCE_PREFIX}${api}`;
}

export function ensureCustomApiRegistered(api: Api, streamFn: StreamFn): boolean {
  if (getApiProvider(api)) {
    return false;
  }

  registerApiProvider(
    {
      api,
      // pi-ai hands a registered provider a transcript; the stream function
      // keeps receiving the Context it was written for.
      stream: (model, context, options) =>
        streamFn(model, toProviderContext(context), options) as unknown as ReturnType<
          NonNullable<ReturnType<typeof getApiProvider>>["stream"]
        >,
      streamSimple: (model, context, options) =>
        streamFn(
          model,
          toProviderContext(context),
          options as StreamOptions,
        ) as unknown as ReturnType<NonNullable<ReturnType<typeof getApiProvider>>["stream"]>,
    },
    getCustomApiRegistrySourceId(api),
  );
  return true;
}
