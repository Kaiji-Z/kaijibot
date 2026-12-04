import type { OAuthCredential } from "@earendil-works/pi-ai/compat";
import type { Provider } from "@earendil-works/pi-ai/models";
import type { OAuthAuthInfo, OAuthPrompt } from "@earendil-works/pi-ai/oauth";
import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import {
  getOAuthApiKey,
  getOAuthProvider,
  getOAuthProviders,
  oauthProviderFromFlow,
  registerOAuthProvider,
  resetOAuthProviders,
  type OAuthLoginCallbacks,
} from "./oauth-providers.js";

type ProviderOAuthFlow = NonNullable<Provider["auth"]["oauth"]>;

function credentials(expires: number): OAuthCredential {
  return { type: "oauth", access: "access", refresh: "refresh", expires };
}

type AuthCallback = Mock<(info: OAuthAuthInfo) => void | Promise<void>>;
type PromptCallback = Mock<(prompt: OAuthPrompt) => Promise<string>>;

/** Callbacks of a client that can only show a link and ask for a text. */
function basicCallbacks(
  // The two mocks stay mocks: a spread of the full type could replace them.
  overrides: Partial<Omit<OAuthLoginCallbacks, "onAuth" | "onPrompt">> = {},
): OAuthLoginCallbacks & { onAuth: AuthCallback; onPrompt: PromptCallback } {
  return {
    onAuth: vi.fn<(info: OAuthAuthInfo) => void | Promise<void>>(),
    onPrompt: vi.fn<(prompt: OAuthPrompt) => Promise<string>>(async () => ""),
    ...overrides,
  };
}

describe("OAuth provider registry", () => {
  afterEach(() => {
    resetOAuthProviders();
  });

  it("ships exactly the flows pi-ai shipped before 1.7", () => {
    // A flow's name outranks the display-name table, so a longer list renames
    // providers in the UI (model-registry.test.ts pins the names).
    expect(getOAuthProviders().map((provider) => provider.id)).toEqual([
      "anthropic",
      "github-copilot",
      "openai-codex",
    ]);
  });

  it("uses a token that has not expired as is", async () => {
    const stored = credentials(Date.now() + 60_000);

    expect(await getOAuthApiKey("openai-codex", { "openai-codex": stored })).toEqual({
      newCredentials: stored,
      apiKey: "access",
    });
  });

  it("returns null without credentials", async () => {
    expect(await getOAuthApiKey("openai-codex", {})).toBeNull();
  });

  it("fails clearly for a provider without a flow", async () => {
    await expect(
      getOAuthApiKey("no-such-provider", { "no-such-provider": credentials(0) }),
    ).rejects.toThrow("Unknown OAuth provider: no-such-provider");
  });

  it("lets a plugin register its own provider and refresh through it", async () => {
    const refreshToken = vi.fn(async () => credentials(Date.now() + 60_000));
    registerOAuthProvider({
      id: "plugin-oauth",
      name: "Plugin OAuth",
      login: vi.fn(),
      refreshToken,
      getApiKey: (creds) => `key:${creds.access}`,
    });

    const result = await getOAuthApiKey("plugin-oauth", {
      "plugin-oauth": credentials(Date.now() - 1),
    });

    expect(refreshToken).toHaveBeenCalledOnce();
    expect(result?.apiKey).toBe("key:access");
  });

  it("reports a failed refresh as the provider's", async () => {
    registerOAuthProvider({
      id: "plugin-oauth",
      name: "Plugin OAuth",
      login: vi.fn(),
      refreshToken: vi.fn(async () => {
        throw new Error("invalid_grant");
      }),
      getApiKey: () => "unused",
    });

    await expect(
      getOAuthApiKey("plugin-oauth", { "plugin-oauth": credentials(Date.now() - 1) }),
    ).rejects.toThrow("Failed to refresh OAuth token for plugin-oauth");
  });
});

describe("oauthProviderFromFlow", () => {
  function flowWithLogin(login: NonNullable<ProviderOAuthFlow["login"]>): ProviderOAuthFlow {
    return {
      name: "Fake (subscription)",
      login,
      refresh: vi.fn(),
      toAuth: vi.fn(),
    } as unknown as ProviderOAuthFlow;
  }

  const SELECT_PROMPT = {
    type: "select" as const,
    message: "How do you want to log in?",
    options: [
      { id: "device", label: "Device code login (headless)" },
      { id: "browser", label: "Browser login (default)" },
    ],
  };

  it("takes the flow's default option when nothing can ask the user", async () => {
    const chosen: string[] = [];
    const provider = oauthProviderFromFlow(
      "fake",
      flowWithLogin(async (interaction) => {
        chosen.push(await interaction.prompt(SELECT_PROMPT));
        return credentials(0);
      }),
    );

    await provider.login(basicCallbacks());

    expect(chosen).toEqual(["browser"]);
  });

  it("asks the client to choose when it can", async () => {
    const chosen: string[] = [];
    const provider = oauthProviderFromFlow(
      "fake",
      flowWithLogin(async (interaction) => {
        chosen.push(await interaction.prompt(SELECT_PROMPT));
        return credentials(0);
      }),
    );

    await provider.login(basicCallbacks({ onSelect: async () => "device" }));

    expect(chosen).toEqual(["device"]);
  });

  it("cancels when the client picks nothing", async () => {
    const provider = oauthProviderFromFlow(
      "fake",
      flowWithLogin(async (interaction) => {
        await interaction.prompt(SELECT_PROMPT);
        return credentials(0);
      }),
    );

    await expect(
      provider.login(basicCallbacks({ onSelect: async () => undefined })),
    ).rejects.toThrow("Login cancelled");
  });

  it("shows the authorization link through onAuth and a text prompt through onPrompt", async () => {
    const provider = oauthProviderFromFlow(
      "fake",
      flowWithLogin(async (interaction) => {
        interaction.notify({
          type: "auth_url",
          url: "https://example.invalid/authorize",
          instructions: "Open this",
        });
        return {
          type: "oauth",
          access: await interaction.prompt({ type: "text", message: "Paste the code" }),
          refresh: "r",
          expires: 0,
        };
      }),
    );
    const callbacks = basicCallbacks();

    await provider.login(callbacks);

    expect(callbacks.onAuth).toHaveBeenCalledWith({
      url: "https://example.invalid/authorize",
      instructions: "Open this",
    });
    expect(callbacks.onPrompt).toHaveBeenCalledWith({
      message: "Paste the code",
      placeholder: undefined,
    });
  });

  it("shows a device code through onProgress when there is no device-code callback", async () => {
    const provider = oauthProviderFromFlow(
      "fake",
      flowWithLogin(async (interaction) => {
        interaction.notify({
          type: "device_code",
          userCode: "ABCD-1234",
          verificationUri: "https://example.invalid/device",
          intervalSeconds: 5,
          expiresInSeconds: 300,
        });
        return credentials(0);
      }),
    );
    const onProgress = vi.fn();

    await provider.login(basicCallbacks({ onProgress }));

    expect(onProgress).toHaveBeenCalledWith(
      "Enter the code ABCD-1234 at https://example.invalid/device",
    );
  });

  it("hands a device code to onDeviceCode when the client has one", async () => {
    const provider = oauthProviderFromFlow(
      "fake",
      flowWithLogin(async (interaction) => {
        interaction.notify({
          type: "device_code",
          userCode: "ABCD-1234",
          verificationUri: "https://example.invalid/device",
          intervalSeconds: 5,
          expiresInSeconds: 300,
        });
        return credentials(0);
      }),
    );
    const onDeviceCode = vi.fn();

    await provider.login(basicCallbacks({ onDeviceCode }));

    expect(onDeviceCode).toHaveBeenCalledWith({
      userCode: "ABCD-1234",
      verificationUri: "https://example.invalid/device",
      intervalSeconds: 5,
      expiresInSeconds: 300,
    });
  });

  it("refreshes through the flow's refresh with the stored credentials", async () => {
    const refresh = vi.fn(async () => credentials(Date.now() + 60_000));
    const provider = oauthProviderFromFlow("fake", {
      name: "Fake (subscription)",
      login: vi.fn(),
      refresh,
      toAuth: vi.fn(),
    } as unknown as ProviderOAuthFlow);
    const stored = credentials(Date.now() - 1);

    const refreshed = await provider.refreshToken(stored);

    expect(refresh).toHaveBeenCalledWith({ ...stored, type: "oauth" }, expect.any(AbortSignal));
    expect(refreshed.access).toBe("access");
  });

  it("runs pi's OpenAI Codex login up to the authorization link, then stops when cancelled", async () => {
    const controller = new AbortController();
    const links: string[] = [];
    const provider = getOAuthProvider("openai-codex");

    expect(provider).toBeDefined();
    // pi starts a callback server on localhost and shows the link; nothing leaves
    // the process before the user signs in, which the abort stands in for.
    await expect(
      provider?.login({
        signal: controller.signal,
        onAuth: (info) => {
          links.push(info.url);
          controller.abort();
        },
        onPrompt: async () => {
          controller.abort();
          return "";
        },
      }),
    ).rejects.toThrow();

    expect(links).toHaveLength(1);
    expect(links[0]).toMatch(/^https:\/\/auth\.openai\.com\/oauth\/authorize\?/);
    expect(links[0]).toContain("redirect_uri=http%3A%2F%2Flocalhost%3A1455%2Fauth%2Fcallback");
  });
});
