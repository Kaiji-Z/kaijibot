import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  isGatewayAudioSpeaking,
  setGatewayAudioClient,
  speakViaGatewayOrBrowser,
  stopGatewayAudio,
} from "./audio-playback.ts";

// T2.5 read-aloud: the module's gateway-tts-first / browser-fallback contract, pinned in jsdom
// where neither AudioContext nor speechSynthesis exists (both paths must degrade to onError).

function makeClient(response: { audioBase64?: string; outputFormat?: string }) {
  const request = vi.fn((_method: string, _params?: unknown) => Promise.resolve(response));
  return { request, calls: request };
}

beforeEach(() => {
  setGatewayAudioClient(null);
  stopGatewayAudio();
});

describe("speakViaGatewayOrBrowser", () => {
  it("empty (code-only) text is not spoken and errors are not raised", async () => {
    const onError = vi.fn();
    await speakViaGatewayOrBrowser("```code only```", { onError });
    expect(onError).not.toHaveBeenCalled();
    expect(isGatewayAudioSpeaking()).toBe(false);
  });

  it("with no client and no browser speech, it fails cleanly", async () => {
    const onError = vi.fn();
    const onEnd = vi.fn();
    await speakViaGatewayOrBrowser("你好", { onError, onEnd });
    expect(onError).toHaveBeenCalledWith("speech not supported");
    expect(onEnd).not.toHaveBeenCalled();
    expect(isGatewayAudioSpeaking()).toBe(false);
  });

  it("without an audio context the gateway is never consulted", async () => {
    const client = makeClient({ audioBase64: "QUJD", outputFormat: "mp3" });
    setGatewayAudioClient(client as unknown as Parameters<typeof setGatewayAudioClient>[0]);
    const onError = vi.fn();
    await speakViaGatewayOrBrowser("你好", { onError });
    expect(client.calls).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledWith("speech not supported");
  });
});

describe("stopGatewayAudio", () => {
  it("is safe when idle and reports not speaking", () => {
    stopGatewayAudio();
    expect(isGatewayAudioSpeaking()).toBe(false);
  });
});

// Last in the file: the audio context it installs stays cached in the module, and the tests
// above need the module to find none.
describe("what the gateway is asked to read", () => {
  it("the reply's script — its words without the markdown marks", async () => {
    const world = globalThis as Record<string, unknown>;
    class FakeAudioContext {
      state = "running";
      resume() {
        return Promise.resolve();
      }
      decodeAudioData() {
        return Promise.resolve({ duration: 1 });
      }
      createBufferSource() {
        const listeners: Record<string, (() => void) | undefined> = {};
        return {
          connect() {},
          addEventListener(type: string, listener: () => void) {
            listeners[type] = listener;
          },
          start() {
            listeners.ended?.();
          },
        };
      }
    }
    const before = world.AudioContext;
    world.AudioContext = FakeAudioContext;
    try {
      const client = makeClient({ audioBase64: "QUJD", outputFormat: "mp3" });
      setGatewayAudioClient(client as unknown as Parameters<typeof setGatewayAudioClient>[0]);
      const onEnd = vi.fn();
      await speakViaGatewayOrBrowser("## 标题\n\n**要点**：`pnpm kaijibot`。", { onEnd });
      expect(client.calls).toHaveBeenCalledTimes(1);
      expect(client.calls.mock.calls[0]?.[1]).toEqual({
        text: "标题\n\n要点：pnpm kaijibot。",
        includeAudio: true,
      });
      expect(onEnd).toHaveBeenCalled();
    } finally {
      world.AudioContext = before;
    }
  });
});
