// @vitest-environment-options {"url": "http://127.0.0.1:5174/system?section=channels"}
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n } from "../../i18n/index.ts";
import { SystemRig, type Responder } from "../../test-fixtures/system-rig.tsx";
import { ChannelsSection } from "./channels/ChannelsSection.tsx";
import { HeartbeatSection } from "./heartbeat/HeartbeatSection.tsx";
import { NodesSection } from "./nodes/NodesSection.tsx";
import { PluginsSection } from "./plugins/PluginsSection.tsx";
import { SecretsSection } from "./secrets/SecretsSection.tsx";
import { SecuritySection } from "./security/SecuritySection.tsx";
import { VoiceSection } from "./voice/VoiceSection.tsx";

// T5.6 acceptance: every ops section has a component test, and every WRITE sits behind an
// inline confirm (the test asserts the RPC fires only after 确认).

let rig: SystemRig;

beforeEach(async () => {
  await i18n.setLocale("en");
});

afterEach(() => {
  cleanup();
  rig?.stop();
});

const waitAnswered = async (check: () => void): Promise<void> => {
  await waitFor(async () => {
    await rig.answerAll();
    check();
  });
};

describe("ChannelsSection", () => {
  it("renders channel cards, probes on demand and logs out behind a confirm", async () => {
    const responders: Record<string, Responder> = {
      "channels.status": (params) => ({
        ts: 1,
        channelOrder: ["feishu"],
        channelLabels: { feishu: "Feishu" },
        channels: { feishu: { configured: true } },
        // The gateway's shape (src/gateway/protocol/schema/channels.ts): a channel's accounts are
        // an array of their own and its default account is a separate map. The fixture used to
        // nest them the way the wrapper wrongly read them, which is how the wrong reading passed.
        channelAccounts: {
          feishu: [
            { accountId: "main", enabled: true, lastInboundAt: 1_700_000_000_000 },
            { accountId: "backup", enabled: false },
          ],
        },
        channelDefaultAccountId: { feishu: "main" },
        probe: params?.probe === true,
      }),
      "channels.logout": () => {
        return { ok: true };
      },
    };
    rig = await SystemRig.start(responders);
    render(<ChannelsSection />);
    await rig.settle();
    await waitFor(() => {
      expect(screen.getByTestId("channels-card-feishu")).toBeDefined();
    });
    expect(rig.frames("channels.status").at(-1)?.params).toEqual({});
    expect(screen.getByTestId("channels-card-feishu").querySelector(".ops-empty")).toBeNull();
    const accountRows = screen.getAllByTestId("channels-account-row");
    expect(accountRows).toHaveLength(2);
    expect(accountRows[0].textContent).toContain("main");
    expect(accountRows[1].textContent).toContain("backup");

    // probe switch + refresh → {probe:true}
    fireEvent.click(screen.getByTestId("channels-probe"));
    fireEvent.click(screen.getByTestId("channels-refresh"));
    await waitAnswered(() => {
      expect(rig.frames("channels.status").at(-1)?.params).toEqual({ probe: true });
    });

    // logout: no RPC before the confirm
    fireEvent.click(screen.getByTestId("channels-logout-feishu"));
    expect(rig.sentMethods()).not.toContain("channels.logout");
    fireEvent.click(screen.getByTestId("channels-logout-yes-feishu"));
    await waitAnswered(() => {
      expect(rig.sentMethods()).toContain("channels.logout");
    });
    expect(rig.frames("channels.logout").at(-1)?.params).toEqual({ channel: "feishu" });
  });

  it("with no channel it says so and points the way to the setup wizard", async () => {
    // 2027-01-01, the 系统 page review: 「还没有配置任何渠道。」 was a dead end — the way to
    // add one is the wizard, two groups away under 日常.
    rig = await SystemRig.start({
      "channels.status": () => ({
        channelOrder: [],
        channels: {},
        channelAccounts: {},
        channelLabels: {},
      }),
    });
    render(<ChannelsSection />);
    await rig.settle();
    await waitFor(() => {
      expect(screen.getByTestId("channels-empty")).toBeDefined();
    });
    expect(screen.getByTestId("channels-empty").textContent).toContain(i18n.t("channels.empty"));
    fireEvent.click(screen.getByTestId("channels-setup"));
    await waitFor(() => {
      expect(window.location.search).toContain("section=wizard");
    });
  });
});

describe("VoiceSection", () => {
  const voiceResponders = (): Record<string, Responder> => ({
    "tts.status": () => ({
      enabled: true,
      auto: false,
      provider: "microsoft",
      prefsPath: "/prefs/tts.json",
      providerStates: [
        { id: "microsoft", label: "Azure", configured: true },
        { id: "openai", label: "OpenAI", configured: false },
      ],
    }),
    "tts.providers": () => ({
      active: "microsoft",
      providers: [
        { id: "microsoft", name: "Azure", configured: true, models: ["a"], voices: ["v"] },
        { id: "openai", name: "OpenAI", configured: false, models: [], voices: [] },
      ],
    }),
    "voicewake.get": () => ({ triggers: ["hey bot"] }),
    "voicewake.set": (params) => ({ triggers: params?.triggers }),
  });

  it("renders TTS state, providers and wake triggers; writes behind confirms", async () => {
    rig = await SystemRig.start(voiceResponders());
    render(<VoiceSection />);
    await rig.settle();
    await waitFor(() => {
      expect(screen.getByTestId("voice-tts-card")).toBeDefined();
    });
    expect(screen.getByTestId("voice-provider-microsoft").textContent).toContain("1 models");
    // The settings file is named for what it is; its whole path sits folded under the name
    // (2027-01-01, the 系统 page review — 「/prefs/tts.json」 used to be the card's one line).
    expect(
      within(screen.getByTestId("voice-tts-card")).getByTestId("file-path-summary").textContent,
    ).toBe(i18n.t("voice.file", { name: "tts.json" }));

    // disable behind confirm
    expect(rig.sentMethods()).not.toContain("tts.disable");
    fireEvent.click(screen.getByTestId("voice-toggle"));
    fireEvent.click(screen.getByTestId("voice-toggle-yes"));
    await waitAnswered(() => {
      expect(rig.sentMethods()).toContain("tts.disable");
    });

    // provider switch behind confirm
    fireEvent.change(screen.getByTestId("voice-provider-select"), { target: { value: "openai" } });
    expect((screen.getByTestId("voice-provider-save") as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByTestId("voice-provider-save"));
    expect(rig.sentMethods()).not.toContain("tts.setProvider");
    fireEvent.click(screen.getByTestId("voice-provider-yes"));
    await waitAnswered(() => {
      expect(rig.frames("tts.setProvider").at(-1)?.params).toEqual({ provider: "openai" });
    });

    // wake triggers: add one, save behind confirm → voicewake.set with the full list
    fireEvent.change(screen.getByTestId("voice-wake-input"), { target: { value: "yo" } });
    fireEvent.click(screen.getByTestId("voice-wake-add"));
    fireEvent.click(screen.getByTestId("voice-wake-save"));
    expect(rig.sentMethods()).not.toContain("voicewake.set");
    fireEvent.click(screen.getByTestId("voice-wake-yes"));
    await waitAnswered(() => {
      expect(rig.frames("voicewake.set").at(-1)?.params).toEqual({ triggers: ["hey bot", "yo"] });
    });
  });
});

describe("SecuritySection", () => {
  it("edits the approval defaults and saves behind a confirm with the base hash", async () => {
    rig = await SystemRig.start({
      "exec.approvals.get": () => ({
        path: "/approvals.json",
        exists: true,
        hash: "ha1",
        file: {
          defaults: { security: "full", ask: "off", askFallback: "full", autoAllowSkills: false },
          agents: {},
        },
      }),
      "exec.approvals.set": (params) => ({
        path: "/approvals.json",
        exists: true,
        hash: "ha2",
        file: params?.file,
      }),
    });
    render(<SecuritySection />);
    await rig.settle();
    await waitFor(() => {
      expect(screen.getByTestId("security-card")).toBeDefined();
    });
    const save = screen.getByTestId("security-save") as HTMLButtonElement;
    expect(save.disabled).toBe(true);

    fireEvent.change(screen.getByTestId("security-select"), { target: { value: "allowlist" } });
    await waitFor(() => {
      expect((screen.getByTestId("security-save") as HTMLButtonElement).disabled).toBe(false);
    });
    fireEvent.click(screen.getByTestId("security-save"));
    expect(rig.sentMethods()).not.toContain("exec.approvals.set");
    fireEvent.click(screen.getByTestId("security-save-yes"));
    await waitAnswered(() => {
      expect(rig.sentMethods()).toContain("exec.approvals.set");
    });
    const params = rig.frames("exec.approvals.set").at(-1)?.params as {
      file: { defaults: Record<string, unknown> };
      baseHash: string;
    };
    expect(params.file.defaults.security).toBe("allowlist");
    expect(params.baseHash).toBe("ha1");
  });
});

describe("PluginsSection", () => {
  it("lists plugins.entries and flips enabled behind a confirm through config.patch", async () => {
    rig = await SystemRig.start({
      "config.get": () => ({
        exists: true,
        valid: true,
        hash: "h9",
        config: {
          plugins: {
            entries: { "memory-core": { enabled: true, config: {} }, zai: { enabled: false } },
          },
        },
      }),
      "config.patch": (params) => ({ ok: true, params }),
    });
    render(<PluginsSection />);
    await rig.settle();
    await waitFor(() => {
      expect(screen.getByTestId("plugins-card-memory-core")).toBeDefined();
    });
    expect(screen.getByTestId("plugins-card-zai").textContent).toContain("disabled");

    fireEvent.click(screen.getByTestId("plugins-toggle-zai"));
    expect(rig.sentMethods()).not.toContain("config.patch");
    fireEvent.click(screen.getByTestId("plugins-yes-zai"));
    await waitAnswered(() => {
      expect(rig.sentMethods()).toContain("config.patch");
    });
    const params = rig.frames("config.patch").at(-1)?.params as {
      raw: string;
      baseHash: string;
    };
    expect(params.baseHash).toBe("h9");
    expect(JSON.parse(params.raw)).toMatchObject({
      plugins: { entries: { zai: { enabled: true } } },
    });
  });
});

describe("HeartbeatSection", () => {
  it("shows the last event and sends wake + heartbeat switches behind confirms", async () => {
    rig = await SystemRig.start({
      "last-heartbeat": () => ({
        ts: 1_700_000_000_000,
        status: "skipped",
        reason: "empty-heartbeat-file",
        durationMs: 13,
      }),
      "set-heartbeats": (params) => ({ ok: true, enabled: params?.enabled }),
      wake: (params) => ({ ok: true, mode: params?.mode }),
    });
    render(<HeartbeatSection />);
    await rig.settle();
    await waitFor(() => {
      expect(screen.getByTestId("heartbeat-last")).toBeDefined();
    });
    expect(screen.getByTestId("heartbeat-last").textContent).toContain("skipped");

    // explicit off action behind confirm → set-heartbeats {enabled:false}
    fireEvent.click(screen.getByTestId("heartbeat-disable"));
    expect(rig.sentMethods()).not.toContain("set-heartbeats");
    fireEvent.click(screen.getByTestId("heartbeat-toggle-yes"));
    await waitAnswered(() => {
      expect(rig.frames("set-heartbeats").at(-1)?.params).toEqual({ enabled: false });
    });

    // wake behind confirm with mode + text
    fireEvent.change(screen.getByTestId("heartbeat-wake-text"), {
      target: { value: "check the inbox" },
    });
    fireEvent.click(screen.getByTestId("heartbeat-wake-send"));
    expect(rig.sentMethods()).not.toContain("wake");
    fireEvent.click(screen.getByTestId("heartbeat-wake-yes"));
    await waitAnswered(() => {
      expect(rig.frames("wake").at(-1)?.params).toEqual({ mode: "now", text: "check the inbox" });
    });
  });

  it("a gateway that has not recorded a heartbeat says so — once the answer is in", async () => {
    // `last-heartbeat` answers null outright. The wrapper turned that into a dateless event, so
    // the 「no heartbeat yet」 line showed while the first pull was in flight and never after.
    rig = await SystemRig.start({ "last-heartbeat": () => null });
    render(<HeartbeatSection />);
    await rig.settle();
    await waitFor(() => {
      expect(screen.getByTestId("heartbeat-none").textContent).toBe(
        "No heartbeat event recorded yet.",
      );
    });
    expect(screen.queryByTestId("heartbeat-line")).toBeNull();
  });
});

describe("NodesSection", () => {
  const nodesResponders = (): Record<string, Responder> => ({
    "node.list": () => ({
      ts: 1,
      nodes: [
        // Flat `NodeListNode` rows, the shape of node.list (src/shared/node-list-types.ts). The
        // fixture used to nest them the way the wrapper wrongly read them.
        {
          nodeId: "node-1",
          displayName: "Phone",
          platform: "android",
          version: "1.2.0",
          caps: ["camera", "screen"],
          connected: true,
          paired: true,
          remoteIp: "10.0.0.8",
        },
        { nodeId: "node-2", displayName: "Desk", platform: "macos", paired: true },
      ],
    }),
    "node.pair.list": () => ({
      pending: [
        {
          requestId: "req-7",
          nodeId: "node-9",
          displayName: "Tablet",
          platform: "ios",
          requiredApproveScopes: ["operator.pairing"],
        },
      ],
      paired: [],
    }),
    "node.pair.approve": () => ({ requestId: "req-7", node: { nodeId: "node-9" } }),
    "node.pair.reject": () => ({ requestId: "req-7" }),
    "node.describe": () => ({
      nodeId: "node-1",
      commands: ["sys.close", "sys.scale"],
      permissions: { camera: true },
    }),
    "node.rename": (params) => ({ nodeId: params?.nodeId, displayName: params?.displayName }),
  });

  it("lists nodes + pending requests; approve/reject/rename behind confirms; describe expands", async () => {
    rig = await SystemRig.start(nodesResponders());
    render(<NodesSection />);
    await rig.settle();
    await waitFor(() => {
      expect(screen.getByTestId("nodes-card-node-1")).toBeDefined();
    });
    expect(screen.getByTestId("nodes-card-node-1").textContent).toContain("camera");
    // Read the way the gateway sends it: the card carries the node's name, and a connected node
    // says so (every card used to be nameless and 「disconnected」).
    expect(screen.getByTestId("nodes-card-node-1").textContent).toContain("Phone");
    expect(screen.getByTestId("nodes-card-node-1").querySelector(".ops-dot")?.className).toContain(
      "ops-dot--on",
    );
    expect(screen.getByTestId("nodes-card-node-2").querySelector(".ops-dot")?.className).toContain(
      "ops-dot--off",
    );

    // approve behind confirm
    fireEvent.click(screen.getByTestId("nodes-approve-req-7"));
    expect(rig.sentMethods()).not.toContain("node.pair.approve");
    fireEvent.click(screen.getByTestId("nodes-approve-yes-req-7"));
    await waitAnswered(() => {
      expect(rig.frames("node.pair.approve").at(-1)?.params).toEqual({ requestId: "req-7" });
    });

    // describe expand
    fireEvent.click(screen.getByTestId("nodes-detail-node-1"));
    await waitAnswered(() => {
      expect(screen.getByTestId("nodes-detail-panel-node-1").textContent).toContain("sys.close");
    });

    // rename behind confirm
    fireEvent.click(screen.getByTestId("nodes-rename-node-1"));
    fireEvent.change(screen.getByTestId("nodes-rename-input-node-1"), {
      target: { value: "Desk" },
    });
    fireEvent.click(screen.getByTestId("nodes-rename-go-node-1"));
    expect(rig.sentMethods()).not.toContain("node.rename");
    fireEvent.click(screen.getByTestId("nodes-rename-yes-node-1"));
    await waitAnswered(() => {
      expect(rig.frames("node.rename").at(-1)?.params).toEqual({
        nodeId: "node-1",
        displayName: "Desk",
      });
    });
  });
});

describe("SecretsSection", () => {
  it("resolves refs behind a confirm, showing paths only, and reloads behind a confirm", async () => {
    rig = await SystemRig.start({
      "secrets.resolve": () => ({
        ok: true,
        assignments: [
          {
            path: "channels.feishu.appSecret",
            pathSegments: ["channels", "feishu", "appSecret"],
            value: "SECRET-VALUE-MUST-NOT-RENDER",
          },
        ],
        diagnostics: ["2 refs resolved from env"],
        inactiveRefPaths: ["tts.openai.apiKey"],
      }),
      "secrets.reload": () => ({ ok: true, warningCount: 1 }),
    });
    render(<SecretsSection />);
    await rig.settle();
    fireEvent.change(screen.getByTestId("secrets-command"), { target: { value: "gateway" } });
    fireEvent.change(screen.getByTestId("secrets-targets"), {
      target: { value: "channels.feishu.appSecret" },
    });
    fireEvent.click(screen.getByTestId("secrets-resolve"));
    expect(rig.sentMethods()).not.toContain("secrets.resolve");
    fireEvent.click(screen.getByTestId("secrets-resolve-yes"));
    await waitAnswered(() => {
      expect(screen.getByTestId("secrets-result")).toBeDefined();
    });
    expect(rig.frames("secrets.resolve").at(-1)?.params).toEqual({
      commandName: "gateway",
      targetIds: ["channels.feishu.appSecret"],
    });
    // the resolved VALUE must never render — only the path
    const text = screen.getByTestId("secrets-result").textContent;
    expect(text).toContain("channels.feishu.appSecret");
    expect(text).not.toContain("SECRET-VALUE-MUST-NOT-RENDER");

    fireEvent.click(screen.getByTestId("secrets-reload"));
    expect(rig.sentMethods()).not.toContain("secrets.reload");
    fireEvent.click(screen.getByTestId("secrets-reload-yes"));
    await waitAnswered(() => {
      expect(rig.sentMethods()).toContain("secrets.reload");
    });
    expect(screen.getByTestId("system-secrets").textContent).toContain("1 warnings");
  });
});
