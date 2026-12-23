import { describe, expect, it } from "vitest";
import { viewLogLine } from "./log-line.ts";

// The gateway's log file is JSON lines (read from the live gateway's file 2026-12-23: 927 of
// 940 lines carry a {"subsystem":…} tag as their first argument, 12 have a numeric `time`; the
// shapes here are those, with neutral values). The page shows the reader's own clock, so each
// test works out the same instant in that clock.

const META = {
  runtime: "node",
  name: '{"subsystem":"gateway/ws"}',
  parentNames: ["kaijibot"],
  date: "2026-12-22T09:29:10.548Z",
  logLevelId: 3,
  logLevelName: "INFO",
};

/** `12-22 17:29:10` for an instant, in the clock the tests run under. */
function clockOf(instant: string): string {
  const date = new Date(instant);
  const pad = (part: number): string => String(part).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

describe("viewLogLine", () => {
  it("lays out a subsystem line as time · level · [subsystem] · message", () => {
    const line = JSON.stringify({
      0: '{"subsystem":"gateway/ws"}',
      1: "webchat connected conn=c1 remote=127.0.0.1",
      _meta: META,
      time: "2026-12-22T17:29:10.548+08:00",
    });
    const view = viewLogLine(line);
    expect(view.text).toBe(
      `${clockOf("2026-12-22T17:29:10.548+08:00")} INFO [gateway/ws] webchat connected conn=c1 remote=127.0.0.1`,
    );
    expect(view.level).toBe("INFO");
    expect(view.raw).toBe(line);
  });

  it("keeps the values a call attached, in their order, as compact JSON", () => {
    const line = JSON.stringify({
      0: '{"subsystem":"gateway/heartbeat"}',
      1: { intervalMs: 1_800_000 },
      2: "heartbeat: started",
      _meta: { ...META, logLevelName: "WARN" },
      time: "2026-12-22T17:53:31.851+08:00",
    });
    const view = viewLogLine(line);
    expect(view.text).toBe(
      `${clockOf("2026-12-22T17:53:31.851+08:00")} WARN [gateway/heartbeat] {"intervalMs":1800000} heartbeat: started`,
    );
    expect(view.level).toBe("WARN");
  });

  it("a line with no subsystem tag keeps its whole message", () => {
    const line = JSON.stringify({
      0: "Config observe anomaly: /home/x/.kaijibot/kaijibot.json (size-drop-vs-last-good:1979->585)",
      _meta: { ...META, name: "kaijibot", logLevelId: 4, logLevelName: "WARN" },
      time: "2026-12-22T17:53:03.494+08:00",
    });
    const view = viewLogLine(line);
    expect(view.text).toBe(
      `${clockOf("2026-12-22T17:53:03.494+08:00")} WARN Config observe anomaly: /home/x/.kaijibot/kaijibot.json (size-drop-vs-last-good:1979->585)`,
    );
  });

  it("reads the time from the logger's own date when the line has none", () => {
    const line = JSON.stringify({
      0: '{"subsystem":"gateway/reload"}',
      1: "config reload skipped",
      _meta: META,
    });
    expect(viewLogLine(line).text).toBe(
      `${clockOf("2026-12-22T09:29:10.548Z")} INFO [gateway/reload] config reload skipped`,
    );
  });

  it("a tag that carries more than its name keeps the rest with the message", () => {
    const line = JSON.stringify({
      0: '{"subsystem":"agent","runId":"r1"}',
      1: "run finished",
      _meta: META,
      time: "2026-12-22T17:53:03.494+08:00",
    });
    expect(viewLogLine(line).text).toBe(
      `${clockOf("2026-12-22T17:53:03.494+08:00")} INFO [agent] {"runId":"r1"} run finished`,
    );
  });

  it("shows a line of another shape as it is", () => {
    for (const line of [
      "plain text line",
      "[reload] not json",
      JSON.stringify(["an", "array"]),
      JSON.stringify({ 0: "no meta here", time: "2026-12-22T17:53:03.494+08:00" }),
      JSON.stringify({ 0: "meta is not an object", _meta: "x" }),
      "",
    ]) {
      expect(viewLogLine(line).text, line).toBe(line);
      expect(viewLogLine(line).level, line).toBeNull();
      expect(viewLogLine(line).raw, line).toBe(line);
    }
  });
});
