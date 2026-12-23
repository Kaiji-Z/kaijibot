// @vitest-environment-options {"url": "http://127.0.0.1:5174/system?section=logs"}
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n } from "../../../i18n/index.ts";
import { SystemRig, type Responder } from "../../../test-fixtures/system-rig.tsx";
import { LogsSection } from "./LogsSection.tsx";

// The gateway's log file is JSON lines (the shapes were read from the live gateway's file
// 2026-12-23; the values here are neutral). The page lays a line out for reading and keeps the
// line itself a hover away; 「原始行」 shows the lines as the file holds them.

let rig: SystemRig;

beforeEach(async () => {
  await i18n.setLocale("en");
});

afterEach(() => {
  cleanup();
  rig?.stop();
});

const META = {
  runtime: "node",
  name: '{"subsystem":"gateway/reload"}',
  parentNames: ["kaijibot"],
  date: "2026-12-22T20:50:21.800Z",
  logLevelId: 4,
  logLevelName: "WARN",
};

const LINES = [
  JSON.stringify({
    0: '{"subsystem":"gateway/reload"}',
    1: "config reload skipped (invalid config)",
    _meta: META,
    time: "2026-12-23T04:50:21.800+08:00",
  }),
  JSON.stringify({
    0: '{"subsystem":"gateway/ws"}',
    1: "webchat connected",
    _meta: { ...META, logLevelName: "INFO" },
    time: "2026-12-23T04:51:00.000+08:00",
  }),
  "plain text line",
];

/** `12-23 04:50:21` for an instant, in the clock the tests run under. */
function clockOf(instant: string): string {
  const date = new Date(instant);
  const pad = (part: number): string => String(part).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

describe("LogsSection", () => {
  it("lays the gateway's JSON lines out for reading, each line itself a hover away", async () => {
    // Read as text, every line of the gateway's log is `{"0":"{\"subsystem\":…` (seen live
    // 2026-12-23): the page said nothing.
    const responders = (): Record<string, Responder> => ({
      "logs.tail": () => ({
        file: "/tmp/x/kaijibot-2026-12-23.log",
        cursor: 700,
        size: 700,
        lines: LINES,
        truncated: false,
        reset: false,
      }),
    });
    rig = await SystemRig.start(responders(), { methods: ["logs.tail"] });
    render(<LogsSection />);
    await rig.settle();
    await waitFor(() => {
      expect(screen.getByTestId("logs-lines").textContent).toContain("config reload skipped");
    });
    expect(rig.frames("logs.tail").at(-1)?.params).toEqual({ limit: 200 });
    expect(screen.getByTestId("logs-count").textContent).toContain("3");

    const box = screen.getByTestId("logs-lines");
    const rows = Array.from(box.children) as HTMLElement[];
    expect(rows.map((row) => row.textContent)).toEqual([
      `${clockOf("2026-12-23T04:50:21.800+08:00")} WARN [gateway/reload] config reload skipped (invalid config)`,
      `${clockOf("2026-12-23T04:51:00.000+08:00")} INFO [gateway/ws] webchat connected`,
      "plain text line",
    ]);
    expect(rows.map((row) => row.getAttribute("data-level"))).toEqual(["warn", "info", null]);
    // The line as the file holds it.
    expect(rows[0]!.title).toBe(LINES[0]);
    expect(rows[2]!.title).toBe(LINES[2]);
    expect(box.textContent).not.toContain("_meta");

    // 「原始行」: the lines as the file holds them.
    fireEvent.click(screen.getByTestId("logs-raw"));
    expect(screen.getByTestId("logs-lines").textContent).toBe(LINES.join("\n"));
  });

  it("says 「no lines」 only once a pull came back empty", async () => {
    let pulled = false;
    const responders = (): Record<string, Responder> => ({
      "logs.tail": () => {
        pulled = true;
        return {
          file: "/tmp/x/kaijibot-2026-12-23.log",
          cursor: 0,
          size: 0,
          lines: [],
          truncated: false,
          reset: false,
        };
      },
    });
    rig = await SystemRig.start(responders(), { methods: ["logs.tail"] });
    render(<LogsSection />);
    expect(screen.getByTestId("logs-lines").textContent).toBe("Loading…");
    await rig.settle();
    await waitFor(() => {
      expect(pulled).toBe(true);
    });
    expect(screen.getByTestId("logs-lines").textContent).toBe("No log lines.");
  });
});
