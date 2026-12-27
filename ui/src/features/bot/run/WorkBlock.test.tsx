// @vitest-environment-options {"url": "http://127.0.0.1:5174/"}
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  configureGatewayConnection,
  getGatewayConnection,
} from "../../../app/gateway-connection.ts";
import { appRouter } from "../../../app/router.ts";
import type {
  AttentionItem,
  RunState,
  RunView,
  WorkBlock,
  WorkPart,
} from "../../../domain/types.ts";
import { i18n } from "../../../i18n/index.ts";
import { useConnectionStore } from "../../../state/connectionStore.ts";
import { StoresProvider } from "../../../state/stores-context.tsx";
import { createAppStores, type AppStores } from "../../../state/stores.ts";
import { installFakeStorage } from "../../../test-fixtures/fake-storage.ts";
import { installFakeWebSocket } from "../../../test-fixtures/fake-websocket.ts";
import { RunActivity } from "./RunActivity.tsx";

// Spec §14.5, the block itself: one line that says what the turn did and how long it took,
// opening into its parts in the order they happened. While the turn runs the parts stand open,
// the seconds count, and the last row is the thought or the tool in progress; the stop is two
// taps; a tool parked for an approval takes the decision in its own row.
//
// The times are the turn the isolated gateway wrote on 2026-12-21 (evidence R36): a 2.3 s
// thought, `read AGENTS.md`, then the answer.

const T0 = Date.UTC(2026, 11, 21, 14, 0, 0);
const THOUGHT_MS = 2290;
const READ_MS = 1300;
const READ_END = T0 + THOUGHT_MS + READ_MS;

const thought = (startedAt = T0, ms = THOUGHT_MS): WorkPart => ({
  kind: "thinking",
  text: "",
  startedAt,
  endedAt: startedAt + ms,
  live: false,
});

const read: WorkPart = {
  kind: "tool",
  callId: "call_1",
  name: "read",
  args: { path: "AGENTS.md", limit: 5 },
  argsText: "path=AGENTS.md limit=5",
  startedAt: T0 + THOUGHT_MS,
  endedAt: READ_END,
  status: "done",
  result: "# AGENTS.md - Your Workspace\n\nThis folder is home.",
};

const blockOf = (state: RunState, parts: WorkPart[], over: Partial<WorkBlock> = {}): WorkBlock => ({
  state,
  queued: false,
  parts,
  thinkingMs: 0,
  ...over,
});

const entryOf = (block: WorkBlock) => ({
  kind: "activity" as const,
  runId: "r1",
  run: {
    runId: "r1",
    sessionKey: "agent:main:main",
    botId: "main",
    startedAt: block.startedAt,
    endedAt: block.endedAt,
    state: block.state,
    steps: [],
    children: [],
  } satisfies RunView,
  final: null,
  block,
});

function renderWithStores(ui: React.ReactElement, stores: AppStores = createAppStores()) {
  const view = render(<StoresProvider value={stores}>{ui}</StoresProvider>);
  // A re-render replaces the whole tree: the provider goes with it.
  return {
    ...view,
    rerender: (next: React.ReactElement) =>
      view.rerender(<StoresProvider value={stores}>{next}</StoresProvider>),
  };
}

/** jsdom has no clock of its own here: the block's seconds follow the faked one. */
function freezeClock(at: number) {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
  vi.setSystemTime(at);
}

const lineOf = (row: HTMLElement) => row.querySelector(".run-step__line")?.textContent;
const metaOf = (row: HTMLElement) => row.querySelector(".run-step__meta")?.textContent;
const testids = () =>
  Array.from(screen.getByTestId("run-steps").children).map((row) =>
    row.getAttribute("data-testid"),
  );

beforeEach(async () => {
  await i18n.setLocale("zh-CN");
  // A running turn is only ever seen over a live link — its rows come with the frames — and the
  // clock-only thought is synthesized only while the link is up (2026-12-27). A test about the
  // link being down puts the store there itself.
  act(() => {
    useConnectionStore.getState().connected({
      type: "hello-ok",
      protocol: 3,
      server: { version: "2026.12.17" },
      features: { methods: [], events: [] },
    });
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  useConnectionStore.getState().reset();
  window.history.replaceState(null, "", "/");
});

describe("a turn's work block (spec §14.5)", () => {
  it("once over: one line says what it did and how long; it opens into the parts in order", () => {
    const block = blockOf("done", [thought(), read], {
      startedAt: T0,
      endedAt: T0 + 2000,
      thinkingMs: THOUGHT_MS,
    });
    renderWithStores(<RunActivity entry={entryOf(block)} />);
    const toggle = screen.getByTestId("activity-toggle");
    expect(toggle.textContent).toBe("处理 · 2 秒 · 处理了 1 个文件 · 想了 2 秒");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByTestId("run-steps")).toBeNull();

    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(testids()).toEqual(["run-thinking", "run-step"]);
    const [thoughtRow, toolRow] = [
      screen.getByTestId("run-thinking"),
      screen.getByTestId("run-step"),
    ];
    expect(thoughtRow.textContent).toBe("想了 2 秒");
    // The call's own arguments word the line; the marker and its time follow.
    expect(lineOf(toolRow)).toBe("读取 AGENTS.md");
    expect(metaOf(toolRow)).toBe("1 秒");
    expect(screen.queryByTestId("run-step-detail")).toBeNull();

    fireEvent.click(toolRow.querySelector("button")!);
    const detail = screen.getByTestId("run-step-detail");
    expect(detail.textContent).toContain("path=AGENTS.md limit=5");
    expect(detail.textContent).toContain("# AGENTS.md - Your Workspace");
  });

  it("a tool that failed says so on its row, and its detail says what went wrong", () => {
    const failed: WorkPart = {
      ...read,
      callId: "call_2",
      name: "exec",
      args: { command: "pnpm test" },
      argsText: "command=pnpm test",
      status: "error",
      isError: true,
      result: "ELIFECYCLE Command failed with exit code 1.",
    };
    renderWithStores(<RunActivity entry={entryOf(blockOf("done", [failed]))} />);
    expect(screen.getByTestId("activity-toggle").textContent).toBe("处理 · 运行了 1 条命令");
    fireEvent.click(screen.getByTestId("activity-toggle"));
    const toolRow = screen.getByTestId("run-step");
    expect(toolRow.classList.contains("is-error")).toBe(true);
    expect(lineOf(toolRow)).toBe("运行 pnpm test");
    expect(metaOf(toolRow)).toBe("失败");
    fireEvent.click(toolRow.querySelector("button")!);
    expect(screen.getByTestId("run-step-detail").textContent).toContain("exit code 1");
  });

  it("while it runs the parts stand open, the seconds count, and the last row is the thought in progress", () => {
    freezeClock(READ_END + 3000);
    const block = blockOf("running", [thought(), read], {
      startedAt: T0,
      thinkingMs: THOUGHT_MS,
    });
    renderWithStores(<RunActivity entry={entryOf(block)} />);
    expect(screen.getByTestId("activity-toggle").textContent).toBe("正在处理 · 7 秒");
    expect(testids()).toEqual(["run-thinking", "run-step", "run-thinking"]);
    const rows = screen.getByTestId("run-steps").children;
    expect(rows[0]?.textContent).toBe("想了 2 秒");
    expect(rows[2]?.textContent).toBe("思考中 · 3 秒");

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.getByTestId("activity-toggle").textContent).toBe("正在处理 · 8 秒");
    expect(screen.getByTestId("run-steps").children[2]?.textContent).toBe("思考中 · 4 秒");
  });

  // The socket that carried the turn is gone (the page is reconnecting): the stream's words go
  // with it, and the block — its state still 「running」 — would stand in with a thought it
  // cannot see, a clock ticking over nothing (2026-12-27).
  it("while the connection is down a running turn shows no thought in progress; back on, it is there again", () => {
    freezeClock(READ_END + 3000);
    const block = blockOf("running", [thought(), read], {
      startedAt: T0,
      thinkingMs: THOUGHT_MS,
    });
    act(() => {
      useConnectionStore.getState().reconnecting({
        attempt: 1,
        delayMs: 4000,
        error: "disconnected (1006): gone",
        errorCode: null,
      });
    });
    renderWithStores(<RunActivity entry={entryOf(block)} />);
    expect(testids()).toEqual(["run-thinking", "run-step"]);
    expect(screen.queryByText(/^思考中/)).toBeNull();

    act(() => {
      useConnectionStore.getState().connected({
        type: "hello-ok",
        protocol: 3,
        server: { version: "2026.12.17" },
        features: { methods: [], events: [] },
      });
    });
    expect(testids()).toEqual(["run-thinking", "run-step", "run-thinking"]);
    expect(screen.getByTestId("run-steps").children[2]?.textContent).toBe("思考中 · 3 秒");
  });

  // The socket can be down with the store on 「connecting」 as well: a refused token that the
  // client retries by itself with the device token puts it there while no socket is open
  // (review of 2026-12-27). What decides is whether the link is up, not which word says it is not.
  it("with no socket up a running turn shows no thought in progress, whatever word says the link is down", () => {
    freezeClock(READ_END + 3000);
    const block = blockOf("running", [thought(), read], {
      startedAt: T0,
      thinkingMs: THOUGHT_MS,
    });
    act(() => {
      useConnectionStore.getState().connecting("ws://127.0.0.1:18789/ws");
    });
    renderWithStores(<RunActivity entry={entryOf(block)} />);
    expect(testids()).toEqual(["run-thinking", "run-step"]);
    expect(screen.queryByText(/^思考中/)).toBeNull();
  });

  it("a tool in progress takes the last row instead of a thought, and says it is running", () => {
    freezeClock(READ_END + 3000);
    const inProgress: WorkPart = { ...read, endedAt: undefined, status: "running" };
    renderWithStores(
      <RunActivity
        entry={entryOf(blockOf("running", [thought(), inProgress], { startedAt: T0 }))}
      />,
    );
    expect(testids()).toEqual(["run-thinking", "run-step"]);
    expect(screen.getAllByTestId("run-thinking")).toHaveLength(1);
    const toolRow = screen.getByTestId("run-step");
    expect(toolRow.querySelector(".run-step__live")).not.toBeNull();
    // The tool began when the thought ended: 1300 + 3000 ms ago.
    expect(metaOf(toolRow)).toBe("4 秒");
  });

  it("while the reply streams the thought row steps aside — the bot is writing, not thinking", () => {
    freezeClock(READ_END + 3000);
    const block = blockOf("running", [thought(), read], { startedAt: T0 });
    renderWithStores(<RunActivity entry={entryOf(block)} streaming />);
    const thoughts = screen.getAllByTestId("run-thinking");
    expect(thoughts).toHaveLength(1);
    expect(thoughts[0]?.textContent).toBe("想了 2 秒");
  });

  it("when the turn ends the block folds by itself", () => {
    freezeClock(READ_END + 3000);
    const runningBlock = blockOf("running", [thought(), read], {
      startedAt: T0,
      thinkingMs: THOUGHT_MS,
    });
    const view = renderWithStores(<RunActivity entry={entryOf(runningBlock)} />);
    expect(screen.getByTestId("run-steps")).toBeDefined();

    const done = { ...runningBlock, state: "done" as const, endedAt: READ_END };
    view.rerender(<RunActivity entry={entryOf(done)} />);
    expect(screen.getByTestId("activity-toggle").textContent).toBe(
      "处理 · 4 秒 · 处理了 1 个文件 · 想了 2 秒",
    );
    expect(screen.queryByTestId("run-steps")).toBeNull();
  });

  it("a block the reader closed stays closed when the turn ends", () => {
    freezeClock(READ_END + 3000);
    const runningBlock = blockOf("running", [thought(), read], {
      startedAt: T0,
      thinkingMs: THOUGHT_MS,
    });
    const view = renderWithStores(<RunActivity entry={entryOf(runningBlock)} />);
    fireEvent.click(screen.getByTestId("activity-toggle"));
    expect(screen.queryByTestId("run-steps")).toBeNull();

    const done = { ...runningBlock, state: "done" as const, endedAt: READ_END };
    view.rerender(<RunActivity entry={entryOf(done)} />);
    expect(screen.queryByTestId("run-steps")).toBeNull();
    fireEvent.click(screen.getByTestId("activity-toggle"));
    expect(testids()).toEqual(["run-thinking", "run-step"]);
  });

  it("the stop is two taps; 取消 puts it back", () => {
    freezeClock(READ_END + 3000);
    const onStop = vi.fn();
    const block = blockOf("running", [thought(), read], { startedAt: T0 });
    renderWithStores(<RunActivity entry={entryOf(block)} onStop={onStop} />);
    fireEvent.click(screen.getByTestId("block-stop"));
    expect(onStop).not.toHaveBeenCalled();
    expect(screen.getByTestId("block-stop-confirm").textContent).toContain("停止这一轮？");
    fireEvent.click(screen.getByTestId("block-stop-no"));
    expect(screen.queryByTestId("block-stop-confirm")).toBeNull();
    expect(screen.getByTestId("block-stop")).toBeDefined();
    fireEvent.click(screen.getByTestId("block-stop"));
    fireEvent.click(screen.getByTestId("block-stop-yes"));
    expect(onStop).toHaveBeenCalledTimes(1);
  });

  it("a message the gateway has not started is one line, with nothing in progress and nothing to stop", () => {
    freezeClock(T0 + 2000);
    const block = blockOf("running", [], { startedAt: T0, queued: true });
    renderWithStores(<RunActivity entry={entryOf(block)} onStop={vi.fn()} />);
    expect(screen.getByTestId("activity-block").getAttribute("data-state")).toBe("queued");
    expect(screen.getByTestId("activity-toggle").textContent).toBe("已发送 · 等待开始 · 2 秒");
    expect(screen.queryByTestId("run-thinking")).toBeNull();
    expect(screen.queryByTestId("block-stop")).toBeNull();
  });

  // The gateway answers before its startup sequence is over and a turn sent then waits; its
  // health snapshot says so, and the queued line reads it (gateway follow-up #1).
  it("a message queued while the gateway is still starting says that, and stops saying it once the boot ends", () => {
    freezeClock(T0 + 2000);
    const stores = createAppStores();
    stores.boot.setState({ booting: true });
    const block = blockOf("running", [], { startedAt: T0, queued: true });
    renderWithStores(<RunActivity entry={entryOf(block)} onStop={vi.fn()} />, stores);
    expect(screen.getByTestId("activity-toggle").textContent).toBe("已发送 · 网关还在启动 · 2 秒");

    act(() => stores.dispatch({ type: "event", event: "health", payload: { booting: false } }));
    expect(screen.getByTestId("activity-toggle").textContent).toBe("已发送 · 等待开始 · 2 秒");
  });

  it("something the bot said on the way is a row of the block, before the tool it precedes", () => {
    freezeClock(READ_END + 3000);
    const said: WorkPart = { kind: "text", text: "我先看一下 AGENTS.md。", live: false };
    renderWithStores(
      <RunActivity
        entry={entryOf(blockOf("running", [said, thought(), read], { startedAt: T0 }))}
      />,
    );
    expect(testids()).toEqual(["run-text", "run-thinking", "run-step", "run-thinking"]);
    // The row is markdown now (a paragraph), so the words are the paragraph's own.
    expect(screen.getByTestId("run-text").textContent?.trim()).toBe("我先看一下 AGENTS.md。");
    // Nothing of the block is a reply: the reply alone stays a message.
    expect(screen.queryByTestId("activity-final")).toBeNull();
  });

  it("what the bot said on the way is markdown, as it was while it streamed", () => {
    // The words streamed as a bold bubble; once their row landed the bubble stepped aside for
    // this row, which showed 「**配置文件**」 with the marks on — glued to Chinese words the
    // marks never came off, and a link or a list read raw (found 2026-12-26).
    freezeClock(READ_END + 3000);
    const said: WorkPart = {
      kind: "text",
      text: "我先看一下**配置文件**，要点在[这里](https://example.com/a)：\n\n- 端口\n- 鉴权",
      live: false,
    };
    renderWithStores(
      <RunActivity
        entry={entryOf(blockOf("running", [said, thought(), read], { startedAt: T0 }))}
      />,
    );
    const row = screen.getByTestId("run-text");
    expect(row.textContent).not.toContain("**");
    expect(row.innerHTML).toContain("<strong>配置文件</strong>");
    expect(row.querySelector("a")?.getAttribute("href")).toBe("https://example.com/a");
    expect(row.querySelectorAll("li")).toHaveLength(2);
  });

  it("where one timeline shows several bots (a room) the line names the one doing the work", () => {
    freezeClock(READ_END + 3000);
    const block = blockOf("running", [thought(), read], { startedAt: T0 });
    renderWithStores(<RunActivity entry={entryOf(block)} speaker="writer" />);
    expect(screen.getByTestId("activity-toggle").textContent).toBe("writer · 正在处理 · 7 秒");
  });
});

describe("a tool parked for an approval (spec §14.5 行内审批)", () => {
  const parked: WorkPart = {
    kind: "tool",
    callId: "call_9",
    name: "exec",
    args: { command: "rm -rf dist" },
    argsText: "command=rm -rf dist",
    startedAt: T0,
    status: "waiting",
    approvalId: "ap1",
    result: "Approval required (id ap1, full ap1 for exec)",
  };
  const item = (status: AttentionItem["status"]): AttentionItem => ({
    id: "approval.exec:ap1",
    kind: "approval.exec",
    status,
    createdAt: T0,
    updatedAt: T0,
    detail: { kind: "approval.exec", approvalId: "ap1", command: "rm -rf dist" },
  });
  const withAttention = (items: AttentionItem[]) => {
    const stores = createAppStores();
    stores.attention.setState({ items, loaded: true });
    return renderWithStores(
      <RunActivity entry={entryOf(blockOf("running", [parked], { startedAt: T0 }))} />,
      stores,
    );
  };

  beforeEach(() => {
    installFakeStorage("localStorage");
    installFakeWebSocket();
    configureGatewayConnection("ws://127.0.0.1:5174/ws");
  });

  afterEach(() => {
    getGatewayConnection().stop();
    vi.restoreAllMocks();
  });

  it("「允许一次」 goes out on the exec approval method with the row's own approval", async () => {
    const request = vi.spyOn(getGatewayConnection(), "request").mockResolvedValue({});
    withAttention([item("open")]);
    const toolRow = screen.getByTestId("run-step");
    expect(lineOf(toolRow)).toBe("运行 rm -rf dist");
    expect(toolRow.classList.contains("is-waiting")).toBe(true);
    expect(screen.getByTestId("run-step-approval").textContent).toContain("等你批准");
    expect(screen.queryByTestId("work-approval-open")).toBeNull();

    fireEvent.click(screen.getByTestId("work-allow-once"));
    await waitFor(() => {
      expect(request).toHaveBeenCalledWith("exec.approval.resolve", {
        id: "ap1",
        decision: "allow-once",
      });
    });
  });

  it("「拒绝」 goes out the same way", async () => {
    const request = vi.spyOn(getGatewayConnection(), "request").mockResolvedValue({});
    withAttention([item("open")]);
    fireEvent.click(screen.getByTestId("work-deny"));
    await waitFor(() => {
      expect(request).toHaveBeenCalledWith("exec.approval.resolve", {
        id: "ap1",
        decision: "deny",
      });
    });
  });

  it("once handled the row says so and offers nothing", () => {
    withAttention([item("resolved")]);
    expect(screen.getByTestId("run-step-approval").textContent).toBe("审批已处理");
    expect(screen.queryByTestId("work-allow-once")).toBeNull();
    expect(screen.queryByTestId("work-deny")).toBeNull();
    expect(screen.queryByTestId("work-approval-open")).toBeNull();
  });

  it("when “Needs you” is not loaded here, the row opens it there", () => {
    withAttention([]);
    expect(screen.getByTestId("run-step-approval").textContent).toContain("去「需要你」处理");
    fireEvent.click(screen.getByTestId("work-approval-open"));
    expect(appRouter.location.route).toBe("inbox");
    expect(appRouter.location.params).toEqual({ item: "approval.exec:ap1" });
  });
});

// The turn the model's five-hour cap refused (2026-12-22 00:59, evidence R37): the gateway made
// four attempts under one runId — a lifecycle start and an error each — and gave up 32 s after
// the send. What the user saw from the first error on was 「处理」 alone above the error card.
describe("a turn that failed, and one the gateway is retrying", () => {
  const LIMIT = "⚠️ API rate limit reached. Please try again later.";
  const entryWith = (run: Partial<RunView>, block: Partial<WorkBlock> = {}) => {
    const entry = entryOf(blockOf("failed", [], block));
    return { ...entry, run: { ...entry.run, ...run } };
  };

  it("a failed turn says so on its line, above the error card", () => {
    // A refused first call leaves no time and no parts.
    const entry = entryWith(
      { errorText: LIMIT, startedAt: 2240, endedAt: 2648 },
      { state: "failed", startedAt: 2240, endedAt: 2648 },
    );
    renderWithStores(<RunActivity entry={entry} />);
    expect(screen.getByTestId("activity-toggle").textContent).toBe("处理 · 出错了");
    expect(screen.getByTestId("run-error-card").textContent).toContain(LIMIT);
    expect(screen.queryByTestId("run-retry-note")).toBeNull();
  });

  it("while the gateway retries, the line runs again from where the turn began, and says why it was red", () => {
    freezeClock(8900);
    const entry = entryWith(
      { state: "running", retries: 2, errorText: LIMIT, startedAt: 2240, endedAt: undefined },
      { state: "running", startedAt: 2240, endedAt: undefined },
    );
    renderWithStores(<RunActivity entry={entry} />);
    expect(screen.getByTestId("activity-toggle").textContent).toBe("正在处理 · 7 秒");
    expect(screen.getByTestId("run-retry-note").textContent).toBe(`第 2 次重试 · 上一次：${LIMIT}`);
    expect(screen.queryByTestId("run-error-card")).toBeNull();
    cleanup();

    // Without the error's words the count stands alone; a message not started yet says
    // nothing of retries; once the turn is over the note is gone.
    const bare = entryWith(
      { state: "running", retries: 1, startedAt: 2240, endedAt: undefined },
      { state: "running", startedAt: 2240, endedAt: undefined },
    );
    renderWithStores(<RunActivity entry={bare} />);
    expect(screen.getByTestId("run-retry-note").textContent).toBe("第 1 次重试");
    cleanup();
    const queued = entryWith({ state: "running", retries: 1 }, { state: "running", queued: true });
    renderWithStores(<RunActivity entry={queued} />);
    expect(screen.queryByTestId("run-retry-note")).toBeNull();
    cleanup();
    const over = entryWith({ retries: 2, endedAt: 9000 }, { state: "done", endedAt: 9000 });
    renderWithStores(<RunActivity entry={over} />);
    expect(screen.queryByTestId("run-retry-note")).toBeNull();
  });

  it("after a reload a stopped turn still reads 已停止, and a refused one keeps its card", () => {
    // Read off the rows alone (2026-12-22 03:33, evidence R37): stopped at 7.1 s after two reads.
    const stopped = entryWith(
      { state: "aborted", startedAt: T0, endedAt: T0 + 7100 },
      {
        state: "aborted",
        startedAt: T0,
        endedAt: T0 + 7100,
        thinkingMs: THOUGHT_MS,
        parts: [thought(), read],
      },
    );
    renderWithStores(<RunActivity entry={stopped} />);
    expect(screen.getByTestId("activity-toggle").textContent).toBe(
      "处理 · 7 秒 · 处理了 1 个文件 · 想了 2 秒 · 已停止",
    );
    expect(screen.queryByTestId("run-error-card")).toBeNull();
    cleanup();

    const raw = '429: {"code":"1308","message":"已达到 5 小时的使用上限。"}';
    const refused = entryWith(
      { state: "failed", errorText: raw, startedAt: T0, endedAt: T0 + 359 },
      { state: "failed", startedAt: T0, endedAt: T0 + 359 },
    );
    renderWithStores(<RunActivity entry={refused} />);
    expect(screen.getByTestId("activity-toggle").textContent).toBe("处理 · 出错了");
    expect(screen.getByTestId("run-error-card").textContent).toContain(raw);
  });
});
