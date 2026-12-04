/**
 * The OAuth provider registry, as pi-ai kept it until 1.7 (`utils/oauth`): the
 * providers that ship an OAuth flow, each with login, refresh and the key to
 * send. pi-ai 1.7 dropped that registry and declares the flow on the provider
 * definition instead (`auth.oauth`: `login`, `refresh`, `toAuth`), so the same
 * surface is built here from those definitions, with room for custom providers.
 */
import type {
  Api,
  AuthEvent,
  AuthPrompt,
  Model,
  OAuthCredentials,
  OAuthLoginCallbacks,
  ProviderAuthInteraction,
} from "@earendil-works/pi-ai/compat";
import type { Provider } from "@earendil-works/pi-ai/models";
import { builtinProviders } from "@earendil-works/pi-ai/providers/all";

export type { OAuthCredentials, OAuthLoginCallbacks } from "@earendil-works/pi-ai/compat";

export type OAuthProviderId = string;

export interface OAuthProviderInterface {
  readonly id: OAuthProviderId;
  readonly name: string;
  /** Run the login flow, return credentials to persist */
  login(callbacks: OAuthLoginCallbacks): Promise<OAuthCredentials>;
  /** Refresh expired credentials, return updated credentials to persist */
  refreshToken(credentials: OAuthCredentials): Promise<OAuthCredentials>;
  /** Convert credentials to API key string for the provider */
  getApiKey(credentials: OAuthCredentials): string;
  /** Optional: modify models for this provider (e.g., update baseUrl) */
  modifyModels?(models: Model<Api>[], credentials: OAuthCredentials): Model<Api>[];
}

type ProviderOAuthFlow = NonNullable<Provider["auth"]["oauth"]>;

/** pi-ai bounds its own refresh the same way. */
const OAUTH_REFRESH_TIMEOUT_MS = 15_000;

/**
 * pi-ai 1.7 drives a login through one `prompt` / `notify` pair. These are the
 * callbacks the registry always took.
 */
function toInteraction(callbacks: OAuthLoginCallbacks): ProviderAuthInteraction {
  return {
    signal: callbacks.signal ?? new AbortController().signal,
    prompt: async (prompt: AuthPrompt) => {
      if (prompt.type === "select") {
        const selected = await callbacks.onSelect({
          message: prompt.message,
          options: prompt.options.map((option) => ({ id: option.id, label: option.label })),
        });
        if (selected === undefined) {
          throw new Error("Login cancelled");
        }
        return selected;
      }
      if (prompt.type === "manual_code" && callbacks.onManualCodeInput) {
        return await callbacks.onManualCodeInput();
      }
      return await callbacks.onPrompt({
        message: prompt.message,
        placeholder: prompt.placeholder,
      });
    },
    notify: (event: AuthEvent) => {
      if (event.type === "auth_url") {
        callbacks.onAuth({ url: event.url, instructions: event.instructions });
        return;
      }
      if (event.type === "device_code") {
        callbacks.onDeviceCode({
          userCode: event.userCode,
          verificationUri: event.verificationUri,
          intervalSeconds: event.intervalSeconds,
          expiresInSeconds: event.expiresInSeconds,
        });
        return;
      }
      callbacks.onProgress?.(event.message);
    },
  };
}

function fromFlow(id: OAuthProviderId, flow: ProviderOAuthFlow): OAuthProviderInterface {
  return {
    id,
    name: flow.name,
    async login(callbacks) {
      return await flow.login(toInteraction(callbacks));
    },
    async refreshToken(credentials) {
      return await flow.refresh(
        { ...credentials, type: "oauth" },
        AbortSignal.timeout(OAUTH_REFRESH_TIMEOUT_MS),
      );
    },
    getApiKey: (credentials) => credentials.access,
  };
}

const registry = new Map<OAuthProviderId, OAuthProviderInterface>();
let seeded = false;

function seed(): void {
  if (seeded) {
    return;
  }
  seeded = true;
  for (const provider of builtinProviders()) {
    const flow = provider.auth.oauth;
    if (flow && !registry.has(provider.id)) {
      registry.set(provider.id, fromFlow(provider.id, flow));
    }
  }
}

/** Get an OAuth provider by ID */
export function getOAuthProvider(id: OAuthProviderId): OAuthProviderInterface | undefined {
  seed();
  return registry.get(id);
}

/** Register a custom OAuth provider */
export function registerOAuthProvider(provider: OAuthProviderInterface): void {
  seed();
  registry.set(provider.id, provider);
}

/** Reset OAuth providers to the built-in ones. */
export function resetOAuthProviders(): void {
  registry.clear();
  seeded = false;
  seed();
}

/** Get all registered OAuth providers */
export function getOAuthProviders(): OAuthProviderInterface[] {
  seed();
  return [...registry.values()];
}

/**
 * Get API key for a provider from OAuth credentials.
 * Automatically refreshes expired tokens.
 *
 * @returns API key string and updated credentials, or null if no credentials
 * @throws Error if refresh fails
 */
export async function getOAuthApiKey(
  providerId: OAuthProviderId,
  credentials: Record<string, OAuthCredentials>,
): Promise<{ newCredentials: OAuthCredentials; apiKey: string } | null> {
  const provider = getOAuthProvider(providerId);
  if (!provider) {
    throw new Error(`Unknown OAuth provider: ${providerId}`);
  }
  let creds = credentials[providerId];
  if (!creds) {
    return null;
  }
  // Refresh if expired
  if (Date.now() >= creds.expires) {
    try {
      creds = await provider.refreshToken(creds);
    } catch {
      throw new Error(`Failed to refresh OAuth token for ${providerId}`);
    }
  }
  const apiKey = provider.getApiKey(creds);
  return { newCredentials: creds, apiKey };
}
