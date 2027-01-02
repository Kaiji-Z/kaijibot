import { describe, expect, it } from "vitest";
import { mapHealthSummary } from "./health.ts";

// What the overview reads off the gateway's health (2027-01-02): the channel map carries
// `configured`, `running` and a `probe` — never a `state` word, which the page used to read and so
// showed every channel as "unknown". The view keeps those facts as a state a person can read.

const health = (channels: Record<string, unknown>) => ({
  ok: true,
  ts: 1,
  durationMs: 2,
  channels,
  channelOrder: Object.keys(channels),
  channelLabels: { feishu: "Feishu", wechat: "WeChat" },
  agents: [],
  sessions: { count: 0, recent: [] },
});

describe("mapHealthSummary's channels", () => {
  it("reads set up, running and failing off the fields the gateway sends", () => {
    const view = mapHealthSummary(
      health({
        feishu: { configured: true, running: true, probe: { ok: true } },
        wechat: {
          configured: true,
          running: false,
          probe: { ok: false, error: "Request failed with status code 401\nsecond line" },
        },
      }),
    );
    expect(view?.channels).toEqual([
      { id: "feishu", label: "Feishu", state: "running" },
      {
        id: "wechat",
        label: "WeChat",
        state: "error",
        detail: "Request failed with status code 401",
      },
    ]);
  });

  it("a channel that is set up but not running, with nothing said against it, is stopped; one without a setup is unconfigured", () => {
    const view = mapHealthSummary(
      health({
        feishu: { configured: true, running: false, probe: { ok: true } },
        wechat: { configured: false, running: false },
      }),
    );
    expect(view?.channels).toEqual([
      { id: "feishu", label: "Feishu", state: "stopped" },
      { id: "wechat", label: "WeChat", state: "unconfigured" },
    ]);
  });

  it("a last error stands in for a probe; a row that says nothing is unknown; an older gateway's state word is kept", () => {
    const view = mapHealthSummary(
      health({
        feishu: { configured: true, running: false, lastError: "login expired" },
        wechat: { state: "connected" },
      }),
    );
    expect(view?.channels).toEqual([
      { id: "feishu", label: "Feishu", state: "error", detail: "login expired" },
      { id: "wechat", label: "WeChat", state: "running" },
    ]);
    expect(mapHealthSummary(health({ a: {} }))?.channels).toEqual([
      { id: "a", label: "a", state: "unknown" },
    ]);
  });

  it("nothing the gateway sends is nothing", () => {
    expect(mapHealthSummary(health({}))?.channels).toEqual([]);
    expect(mapHealthSummary({ ok: true })).toBeNull();
  });
});
