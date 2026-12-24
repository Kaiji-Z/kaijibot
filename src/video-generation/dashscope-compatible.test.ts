import { beforeEach, describe, expect, it, vi } from "vitest";
import { runDashscopeVideoGenerationTask } from "./dashscope-compatible.js";
import type { VideoGenerationRequest } from "./types.js";

const { assertOkOrThrowHttpErrorMock, fetchWithTimeoutMock, postJsonRequestMock } = vi.hoisted(
  () => ({
    assertOkOrThrowHttpErrorMock: vi.fn(async (_response?: unknown, _label?: string) => {}),
    fetchWithTimeoutMock: vi.fn(),
    postJsonRequestMock: vi.fn(),
  }),
);

vi.mock("kaijibot/plugin-sdk/provider-http", () => ({
  assertOkOrThrowHttpError: assertOkOrThrowHttpErrorMock,
  fetchWithTimeout: fetchWithTimeoutMock,
  postJsonRequest: postJsonRequestMock,
}));

function fakeJsonResponse(
  payload: unknown,
): Response & { arrayBuffer: () => Promise<ArrayBuffer> } {
  return {
    ok: true,
    status: 200,
    json: async () => payload,
    arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer,
    headers: new Headers({ "content-type": "video/mp4" }),
  } as unknown as Response & { arrayBuffer: () => Promise<ArrayBuffer> };
}

function submitTaskParams(): Parameters<typeof runDashscopeVideoGenerationTask>[0] {
  return {
    providerLabel: "qwen",
    model: "wan2.6-t2v",
    req: { prompt: "a cat chasing a ball" } as VideoGenerationRequest,
    url: "https://dashscope.aliyuncs.com/api/v1/services/aigc/video-generation/video-synthesis",
    headers: new Headers({ Authorization: "Bearer sk-test" }),
    baseUrl: "https://dashscope.aliyuncs.com",
    fetchFn: fetch,
  };
}

// The submit POST must honor the provider's default timeout the same way the
// task poll and the video download already do: explicit timeoutMs wins, then
// defaultTimeoutMs, then the shared 120s floor.
describe("runDashscopeVideoGenerationTask submit timeout", () => {
  beforeEach(() => {
    postJsonRequestMock.mockReset();
    fetchWithTimeoutMock.mockReset();
    assertOkOrThrowHttpErrorMock.mockClear();
  });

  function stubHappyTaskFlow(): void {
    postJsonRequestMock.mockResolvedValue({
      response: fakeJsonResponse({ output: { task_id: "task-1" } }),
      release: async () => {},
    });
    fetchWithTimeoutMock
      .mockResolvedValueOnce(
        fakeJsonResponse({
          output: {
            task_id: "task-1",
            task_status: "SUCCEEDED",
            video_url: "https://cdn.example.com/video-1.mp4",
          },
        }),
      )
      .mockResolvedValueOnce(fakeJsonResponse(undefined));
  }

  it("passes a defaultTimeoutMs-derived timeout to the submit POST when timeoutMs is unset", async () => {
    stubHappyTaskFlow();
    const params = { ...submitTaskParams(), defaultTimeoutMs: 45_000 };

    const result = await runDashscopeVideoGenerationTask(params);

    expect(postJsonRequestMock).toHaveBeenCalledOnce();
    expect(postJsonRequestMock.mock.calls[0]?.[0]).toMatchObject({ timeoutMs: 45_000 });
    expect(result.videos).toHaveLength(1);
  });

  it("lets an explicit timeoutMs win over defaultTimeoutMs on the submit POST", async () => {
    stubHappyTaskFlow();
    const params = { ...submitTaskParams(), timeoutMs: 9_000, defaultTimeoutMs: 45_000 };

    await runDashscopeVideoGenerationTask(params);

    expect(postJsonRequestMock.mock.calls[0]?.[0]).toMatchObject({ timeoutMs: 9_000 });
  });
});
