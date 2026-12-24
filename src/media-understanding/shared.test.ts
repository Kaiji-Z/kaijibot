import { afterEach, describe, expect, it, vi } from "vitest";

const { fetchWithSsrFGuardMock } = vi.hoisted(() => ({
  fetchWithSsrFGuardMock: vi.fn(),
}));

vi.mock("../infra/net/fetch-guard.js", async () => {
  const actual = await vi.importActual<typeof import("../infra/net/fetch-guard.js")>(
    "../infra/net/fetch-guard.js",
  );
  return {
    ...actual,
    fetchWithSsrFGuard: fetchWithSsrFGuardMock,
  };
});

import {
  createProviderOperationDeadline,
  createProviderOperationTimeoutResolver,
  fetchProviderDownloadResponse,
  fetchWithTimeoutGuarded,
  pollProviderOperationJson,
  postJsonRequest,
  postMultipartRequest,
  postTranscriptionRequest,
  readErrorResponse,
  readProviderBinaryResponse,
  resolveProviderHttpRequestConfig,
  resolveProviderOperationTimeoutMs,
  waitProviderOperationPollInterval,
} from "./shared.js";

afterEach(() => {
  vi.clearAllMocks();
});

describe("resolveProviderHttpRequestConfig", () => {
  it("preserves explicit caller headers but protects attribution headers", () => {
    const resolved = resolveProviderHttpRequestConfig({
      baseUrl: "https://api.openai.com/v1/",
      defaultBaseUrl: "https://api.openai.com/v1",
      headers: {
        authorization: "Bearer override",
        "User-Agent": "custom-agent/1.0",
        originator: "spoofed",
      },
      defaultHeaders: {
        authorization: "Bearer default-token",
        "X-Default": "1",
      },
      provider: "openai",
      api: "openai-audio-transcriptions",
      capability: "audio",
      transport: "media-understanding",
    });

    expect(resolved.baseUrl).toBe("https://api.openai.com/v1");
    expect(resolved.allowPrivateNetwork).toBe(false);
    expect(resolved.headers.get("authorization")).toBe("Bearer override");
    expect(resolved.headers.get("x-default")).toBe("1");
    expect(resolved.headers.get("user-agent")).toMatch(/^kaijibot\//);
    expect(resolved.headers.get("originator")).toBe("kaijibot");
    expect(resolved.headers.get("version")).toBeTruthy();
  });

  it("uses the fallback base URL without enabling private-network access", () => {
    const resolved = resolveProviderHttpRequestConfig({
      defaultBaseUrl: "https://api.deepgram.com/v1/",
      defaultHeaders: {
        authorization: "Token test-key",
      },
      provider: "deepgram",
      capability: "audio",
      transport: "media-understanding",
    });

    expect(resolved.baseUrl).toBe("https://api.deepgram.com/v1");
    expect(resolved.allowPrivateNetwork).toBe(false);
    expect(resolved.headers.get("authorization")).toBe("Token test-key");
  });

  it("allows callers to preserve custom-base detection before URL normalization", () => {
    const resolved = resolveProviderHttpRequestConfig({
      baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      defaultBaseUrl: "https://generativelanguage.googleapis.com/v1beta",
      allowPrivateNetwork: false,
      defaultHeaders: {
        "x-goog-api-key": "test-key",
      },
      provider: "google",
      api: "google-generative-ai",
      capability: "image",
      transport: "http",
    });

    expect(resolved.baseUrl).toBe("https://generativelanguage.googleapis.com/v1beta");
    expect(resolved.allowPrivateNetwork).toBe(false);
    expect(resolved.headers.get("x-goog-api-key")).toBe("test-key");
  });

  it("surfaces dispatcher policy for explicit proxy and mTLS transport overrides", () => {
    const resolved = resolveProviderHttpRequestConfig({
      baseUrl: "https://api.deepgram.com/v1",
      defaultBaseUrl: "https://api.deepgram.com/v1",
      defaultHeaders: {
        authorization: "Token test-key",
      },
      request: {
        proxy: {
          mode: "explicit-proxy",
          url: "http://proxy.internal:8443",
          tls: {
            ca: "proxy-ca",
          },
        },
        tls: {
          cert: "client-cert",
          key: "client-key",
        },
      },
      provider: "deepgram",
      capability: "audio",
      transport: "media-understanding",
    });

    expect(resolved.dispatcherPolicy).toEqual({
      mode: "explicit-proxy",
      proxyUrl: "http://proxy.internal:8443",
      proxyTls: {
        ca: "proxy-ca",
      },
    });
  });

  it("fails fast when no base URL can be resolved", () => {
    expect(() =>
      resolveProviderHttpRequestConfig({
        baseUrl: "   ",
        defaultBaseUrl: "   ",
      }),
    ).toThrow("Missing baseUrl");
  });
});

describe("readErrorResponse", () => {
  it("caps streamed error bodies instead of buffering the whole response", async () => {
    const encoder = new TextEncoder();
    let reads = 0;
    const response = new Response(
      new ReadableStream<Uint8Array>({
        pull(controller) {
          reads += 1;
          controller.enqueue(encoder.encode("a".repeat(2048)));
          if (reads >= 10) {
            controller.close();
          }
        },
      }),
      {
        status: 500,
      },
    );

    const detail = await readErrorResponse(response);

    expect(detail).toBe(`${"a".repeat(300)}…`);
    expect(reads).toBe(2);
  });
});

describe("fetchWithTimeoutGuarded", () => {
  it("applies a default timeout when callers omit one", async () => {
    fetchWithSsrFGuardMock.mockResolvedValue({
      response: new Response(null, { status: 200 }),
      finalUrl: "https://example.com",
      release: async () => {},
    });

    await fetchWithTimeoutGuarded("https://example.com", {}, undefined, fetch);

    expect(fetchWithSsrFGuardMock).toHaveBeenCalledWith(
      expect.objectContaining({
        url: "https://example.com",
        timeoutMs: 60_000,
      }),
    );
  });

  it("sanitizes auditContext before passing it to the SSRF guard", async () => {
    fetchWithSsrFGuardMock.mockResolvedValue({
      response: new Response(null, { status: 200 }),
      finalUrl: "https://example.com",
      release: async () => {},
    });

    await fetchWithTimeoutGuarded("https://example.com", {}, 5000, fetch, {
      auditContext: "provider-http\r\nfal\timage\u001btest",
    });

    expect(fetchWithSsrFGuardMock).toHaveBeenCalledWith(
      expect.objectContaining({
        auditContext: "provider-http fal image test",
        timeoutMs: 5000,
      }),
    );
  });

  it("passes configured explicit proxy policy through the SSRF guard", async () => {
    fetchWithSsrFGuardMock.mockResolvedValue({
      response: new Response(null, { status: 200 }),
      finalUrl: "https://example.com",
      release: async () => {},
    });

    await postJsonRequest({
      url: "https://api.deepgram.com/v1/listen",
      headers: new Headers({ authorization: "Token test-key" }),
      body: { hello: "world" },
      fetchFn: fetch,
      dispatcherPolicy: {
        mode: "explicit-proxy",
        proxyUrl: "http://169.254.169.254:8080",
      },
    });

    expect(fetchWithSsrFGuardMock).toHaveBeenCalledWith(
      expect.objectContaining({
        dispatcherPolicy: {
          mode: "explicit-proxy",
          proxyUrl: "http://169.254.169.254:8080",
        },
      }),
    );
  });

  it("forwards explicit pinDns overrides to JSON requests", async () => {
    fetchWithSsrFGuardMock.mockResolvedValue({
      response: new Response(null, { status: 200 }),
      finalUrl: "https://example.com",
      release: async () => {},
    });

    await postJsonRequest({
      url: "https://api.example.com/v1/test",
      headers: new Headers(),
      body: { ok: true },
      fetchFn: fetch,
      pinDns: false,
    });

    expect(fetchWithSsrFGuardMock).toHaveBeenCalledWith(
      expect.objectContaining({
        pinDns: false,
      }),
    );
  });

  it("forwards explicit pinDns overrides to transcription requests", async () => {
    fetchWithSsrFGuardMock.mockResolvedValue({
      response: new Response(null, { status: 200 }),
      finalUrl: "https://example.com",
      release: async () => {},
    });

    await postTranscriptionRequest({
      url: "https://api.example.com/v1/transcriptions",
      headers: new Headers(),
      body: "audio-bytes",
      fetchFn: fetch,
      pinDns: false,
    });

    expect(fetchWithSsrFGuardMock).toHaveBeenCalledWith(
      expect.objectContaining({
        pinDns: false,
      }),
    );
  });
});

describe("postMultipartRequest", () => {
  it("passes the multipart body through without JSON serialization", async () => {
    fetchWithSsrFGuardMock.mockResolvedValue({
      response: new Response(null, { status: 200 }),
      finalUrl: "https://example.com",
      release: async () => {},
    });

    const form = new FormData();
    form.set("model", "test-model");
    await postMultipartRequest({
      url: "https://api.example.com/v1/images/edits",
      headers: new Headers({ authorization: "Bearer test-key" }),
      body: form,
      fetchFn: fetch,
    });

    const call = fetchWithSsrFGuardMock.mock.calls[0]?.[0] as { init?: RequestInit } | undefined;
    expect(call?.init?.method).toBe("POST");
    expect(call?.init?.body).toBe(form);
  });
});

describe("provider operation deadlines", () => {
  it("creates a deadline only for finite positive timeouts", () => {
    const withTimeout = createProviderOperationDeadline({ timeoutMs: 1_500, label: "op" });
    expect(withTimeout.label).toBe("op");
    expect(withTimeout.timeoutMs).toBe(1_500);
    expect(withTimeout.deadlineAtMs).toBeGreaterThan(Date.now());

    const withoutTimeout = createProviderOperationDeadline({ label: "op" });
    expect(withoutTimeout.deadlineAtMs).toBeUndefined();
    expect(withoutTimeout.timeoutMs).toBeUndefined();

    const invalidTimeout = createProviderOperationDeadline({ timeoutMs: 0, label: "op" });
    expect(invalidTimeout.deadlineAtMs).toBeUndefined();
  });

  it("falls back to the default timeout when the deadline has no anchor", () => {
    expect(
      resolveProviderOperationTimeoutMs({ deadline: { label: "op" }, defaultTimeoutMs: 4_000 }),
    ).toBe(4_000);
  });

  it("clamps the per-request timeout to the remaining deadline budget", () => {
    const deadline = { label: "op", deadlineAtMs: Date.now() + 120, timeoutMs: 5_000 };
    const timeoutMs = resolveProviderOperationTimeoutMs({ deadline, defaultTimeoutMs: 4_000 });
    expect(timeoutMs).toBeLessThanOrEqual(120);
    expect(timeoutMs).toBeGreaterThan(0);
  });

  it("throws once the deadline has expired", () => {
    const deadline = { label: "video op", deadlineAtMs: Date.now() - 1, timeoutMs: 100 };
    expect(() => resolveProviderOperationTimeoutMs({ deadline, defaultTimeoutMs: 4_000 })).toThrow(
      "video op timed out after 100ms",
    );
  });
});

describe("createProviderOperationTimeoutResolver", () => {
  it("returns undefined without a deadline anchor and clamps to the remaining budget", () => {
    const noDeadline = createProviderOperationTimeoutResolver({
      deadline: { label: "op" },
      defaultTimeoutMs: 4_000,
    });
    expect(noDeadline()).toBeUndefined();

    const deadline = { label: "op", deadlineAtMs: Date.now() + 100, timeoutMs: 5_000 };
    const remaining = createProviderOperationTimeoutResolver({
      deadline,
      defaultTimeoutMs: 4_000,
    })();
    expect(remaining).toBeLessThanOrEqual(100);
    expect(remaining).toBeGreaterThan(0);

    const expired = createProviderOperationTimeoutResolver({
      deadline: { label: "op", deadlineAtMs: Date.now() - 1, timeoutMs: 5_000 },
      defaultTimeoutMs: 4_000,
    });
    expect(expired()).toBeUndefined();
  });
});

describe("waitProviderOperationPollInterval", () => {
  it("waits for the poll interval when no deadline anchor exists", async () => {
    vi.useFakeTimers();
    try {
      const pending = waitProviderOperationPollInterval({
        deadline: { label: "op" },
        pollIntervalMs: 5_000,
      });
      const advanced = vi.advanceTimersByTimeAsync(5_000);
      await expect(pending).resolves.toBeUndefined();
      await advanced;
    } finally {
      vi.useRealTimers();
    }
  });

  it("clamps the wait to the remaining deadline budget", async () => {
    vi.useFakeTimers();
    const timeoutSpy = vi.spyOn(global, "setTimeout");
    try {
      const deadline = { label: "op", deadlineAtMs: Date.now() + 50, timeoutMs: 100 };
      const pending = waitProviderOperationPollInterval({
        deadline,
        pollIntervalMs: 5_000,
      });
      const advanced = vi.advanceTimersByTimeAsync(5_000);
      await expect(pending).resolves.toBeUndefined();
      await advanced;
      const scheduledDelay = timeoutSpy.mock.calls.at(-1)?.[1];
      expect(scheduledDelay).toBeLessThanOrEqual(50);
      expect(scheduledDelay).toBeGreaterThan(0);
    } finally {
      timeoutSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it("throws when the deadline expired before waiting", async () => {
    await expect(
      waitProviderOperationPollInterval({
        deadline: { label: "op", deadlineAtMs: Date.now() - 1, timeoutMs: 80 },
        pollIntervalMs: 10,
      }),
    ).rejects.toThrow("op timed out after 80ms");
  });
});

describe("pollProviderOperationJson", () => {
  type PollPayload = { status: string };

  function buildPollParams(overrides?: {
    fetchFn?: typeof fetch;
    isComplete?: (payload: PollPayload) => boolean;
    getFailureMessage?: (payload: PollPayload) => string | undefined;
    maxAttempts?: number;
  }) {
    return {
      url: "https://api.example.com/v2/videos/1",
      headers: new Headers({ authorization: "Bearer test-key" }),
      deadline: { label: "video task" } as Parameters<
        typeof pollProviderOperationJson<PollPayload>
      >[0]["deadline"],
      defaultTimeoutMs: 1_000,
      fetchFn: fetch,
      maxAttempts: 3,
      pollIntervalMs: 1,
      requestFailedMessage: "status request failed",
      timeoutMessage: "did not finish in time",
      isComplete: (payload: PollPayload) => payload.status === "completed",
      ...overrides,
    };
  }

  it("returns the first completed payload", async () => {
    const fetchFn = vi.fn(async () => Response.json({ status: "completed" }));
    const payload = await pollProviderOperationJson<PollPayload>(
      buildPollParams({ fetchFn: fetchFn as unknown as typeof fetch }),
    );
    expect(payload).toEqual({ status: "completed" });
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("waits between attempts until the payload completes", async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ status: "in_progress" }))
      .mockResolvedValueOnce(Response.json({ status: "in_progress" }))
      .mockResolvedValueOnce(Response.json({ status: "completed" }));
    const payload = await pollProviderOperationJson<PollPayload>(
      buildPollParams({ fetchFn: fetchFn as unknown as typeof fetch }),
    );
    expect(payload.status).toBe("completed");
    expect(fetchFn).toHaveBeenCalledTimes(3);
  });

  it("throws the provider failure message for terminal failures", async () => {
    const fetchFn = vi.fn(async () => Response.json({ status: "failed" }));
    await expect(
      pollProviderOperationJson<PollPayload>(
        buildPollParams({
          fetchFn: fetchFn as unknown as typeof fetch,
          getFailureMessage: (payload) =>
            payload.status === "failed" ? "generation failed" : undefined,
        }),
      ),
    ).rejects.toThrow("generation failed");
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("throws the timeout message once attempts are exhausted", async () => {
    const fetchFn = vi.fn(async () => Response.json({ status: "in_progress" }));
    await expect(
      pollProviderOperationJson<PollPayload>(
        buildPollParams({ fetchFn: fetchFn as unknown as typeof fetch }),
      ),
    ).rejects.toThrow("did not finish in time");
    expect(fetchFn).toHaveBeenCalledTimes(3);
  });

  it("throws the request-failed message on HTTP errors", async () => {
    const fetchFn = vi.fn(async () => new Response("boom", { status: 500 }));
    await expect(
      pollProviderOperationJson<PollPayload>(
        buildPollParams({ fetchFn: fetchFn as unknown as typeof fetch }),
      ),
    ).rejects.toThrow("status request failed (HTTP 500)");
  });
});

describe("readProviderBinaryResponse", () => {
  it("returns the response bytes", async () => {
    const response = new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 });
    const bytes = await readProviderBinaryResponse(response, "TTS error", "audio");
    expect(Array.from(bytes)).toEqual([1, 2, 3, 4]);
  });

  it("throws and cancels the stream when the body exceeds the byte limit", async () => {
    const response = new Response(new Uint8Array(16).fill(7), { status: 200 });
    await expect(readProviderBinaryResponse(response, "TTS error", "audio", 8)).rejects.toThrow(
      "TTS error: audio response exceeds the 8-byte limit",
    );
    await expect(response.arrayBuffer()).rejects.toThrow();
  });

  it("throws on an empty body", async () => {
    const response = new Response(new Uint8Array(0), { status: 200 });
    await expect(readProviderBinaryResponse(response, "TTS error", "audio")).rejects.toThrow(
      "TTS error: empty audio response body",
    );
  });

  it("throws when the response has no body", async () => {
    const response = new Response(null, { status: 200 });
    await expect(readProviderBinaryResponse(response, "TTS error", "audio")).rejects.toThrow(
      "TTS error: empty audio response body",
    );
  });
});

describe("fetchProviderDownloadResponse", () => {
  it("returns the response after asserting ok and defaults the audit context to the provider", async () => {
    fetchWithSsrFGuardMock.mockResolvedValue({
      response: new Response(new Uint8Array([1]), { status: 200 }),
      finalUrl: "https://cdn.example.com/video.mp4",
      release: async () => {},
    });

    const response = await fetchProviderDownloadResponse({
      url: "https://cdn.example.com/video.mp4",
      timeoutMs: 1_000,
      fetchFn: fetch,
      provider: "together",
      requestFailedMessage: "download failed",
    });

    expect(response.status).toBe(200);
    expect(fetchWithSsrFGuardMock).toHaveBeenCalledWith(
      expect.objectContaining({
        url: "https://cdn.example.com/video.mp4",
        timeoutMs: 1_000,
        auditContext: "together",
      }),
    );
  });

  it("throws the request-failed message for non-ok responses", async () => {
    fetchWithSsrFGuardMock.mockResolvedValue({
      response: new Response("gone", { status: 404 }),
      finalUrl: "https://cdn.example.com/video.mp4",
      release: async () => {},
    });

    await expect(
      fetchProviderDownloadResponse({
        url: "https://cdn.example.com/video.mp4",
        fetchFn: fetch,
        requestFailedMessage: "download failed",
      }),
    ).rejects.toThrow("download failed (HTTP 404)");
  });
});
