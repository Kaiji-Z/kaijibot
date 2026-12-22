// @vitest-environment-options {"url": "http://127.0.0.1:5174/system?section=console"}
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { i18n } from "../../../i18n/index.ts";
import { SystemRig, type Responder } from "../../../test-fixtures/system-rig.tsx";
import { ConsoleSection, maskParams } from "./ConsoleSection.tsx";

// T5.7 acceptance, component side: the method list renders from hello's methods with notes,
// a call sends the parsed JSON params, a dangerous method confirms before firing, results
// render as JSON, errors show verbatim, and the local history records the call.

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

const responders = (): Record<string, Responder> => ({
  health: (params) => ({
    ok: true,
    echo: params,
  }),
  "gateway.stop": () => {
    throw new Error("refusing to stop in tests");
  },
});

describe("ConsoleSection", () => {
  it("lists methods with notes, calls one with JSON params and shows the result", async () => {
    rig = await SystemRig.start(responders(), {
      methods: ["health", "gateway.stop", "agents.list"],
    });
    render(<ConsoleSection />);
    await rig.settle();
    await waitFor(() => {
      expect(screen.getByTestId("console-method-health")).toBeDefined();
    });
    expect(screen.getByTestId("console-count").textContent).toContain("3 methods");

    fireEvent.click(screen.getByTestId("console-method-health"));
    expect(screen.getByTestId("console-selected").textContent).toBe("health");
    expect(screen.getByTestId("console-note").textContent).toContain("health snapshot");
    // The example params prefill: call fires with the parsed JSON.
    fireEvent.change(screen.getByTestId("console-params"), { target: { value: '{"probe":true}' } });
    fireEvent.click(screen.getByTestId("console-call"));
    await waitAnswered(() => {
      expect(screen.getByTestId("console-result").textContent).toContain("probe");
    });
    expect(rig.frames("health").at(-1)?.params).toEqual({ probe: true });
    expect(screen.getByTestId("console-history").textContent).toContain("health");
  });

  it("the history masks every key the params carried", async () => {
    // The history kept the parameter text verbatim: calling auth.storeApiKey with a real key —
    // or patching a config that carries one — put the key on screen (review 2026-12-23).
    expect(maskParams('{"provider":"zai","apiKey":"sk-1"}')).toBe(
      '{"provider":"zai","apiKey":"＊＊＊＊＊＊"}',
    );
    const patched = maskParams(
      JSON.stringify({ raw: '{ "apiKey": "sk-2", token: \'t-3\', name: "relay" }' }),
    );
    expect(patched).not.toContain("sk-2");
    expect(patched).not.toContain("t-3");
    expect(patched).toContain("relay");

    rig = await SystemRig.start(responders(), { methods: ["health"] });
    render(<ConsoleSection />);
    await rig.settle();
    await waitFor(() => {
      expect(screen.getByTestId("console-method-health")).toBeDefined();
    });
    fireEvent.click(screen.getByTestId("console-method-health"));
    fireEvent.change(screen.getByTestId("console-params"), {
      target: { value: '{"apiKey":"sk-live-1234567890","nested":{"token":"t-9"}}' },
    });
    fireEvent.click(screen.getByTestId("console-call"));
    await waitAnswered(() => {
      expect(screen.getByTestId("console-history").textContent).toContain("health");
    });
    const history = screen.getByTestId("console-history").textContent ?? "";
    expect(history).not.toContain("sk-live-1234567890");
    expect(history).not.toContain("t-9");
    expect(history).toContain("＊＊＊＊＊＊");
    // The call itself went out whole — masking is for the screen.
    expect(rig.frames("health").at(-1)?.params).toEqual({
      apiKey: "sk-live-1234567890",
      nested: { token: "t-9" },
    });
  });

  it("gates a dangerous method behind the danger confirm and shows errors verbatim", async () => {
    rig = await SystemRig.start(responders(), {
      methods: ["health", "gateway.stop", "agents.list"],
    });
    render(<ConsoleSection />);
    await rig.settle();
    await waitFor(() => {
      expect(screen.getByTestId("console-method-gateway.stop")).toBeDefined();
    });
    fireEvent.click(screen.getByTestId("console-method-gateway.stop"));
    expect(screen.getByTestId("console-selected").textContent).toBe("gateway.stop");
    expect(screen.getByTestId("console-note").textContent).toContain("Stops the gateway");

    // The call button opens the confirm instead of firing.
    fireEvent.click(screen.getByTestId("console-call"));
    expect(rig.sentMethods()).not.toContain("gateway.stop");
    expect(screen.getByTestId("console-call-yes")).toBeDefined();
    fireEvent.click(screen.getByTestId("console-call-yes"));
    await waitAnswered(() => {
      expect(screen.getByTestId("console-error").textContent).toContain(
        "refusing to stop in tests",
      );
    });
  });

  it("flags invalid JSON params inline without sending", async () => {
    rig = await SystemRig.start(responders(), {
      methods: ["health", "gateway.stop", "agents.list"],
    });
    render(<ConsoleSection />);
    await rig.settle();
    await waitFor(() => {
      expect(screen.getByTestId("console-method-health")).toBeDefined();
    });
    fireEvent.click(screen.getByTestId("console-method-health"));
    fireEvent.change(screen.getByTestId("console-params"), { target: { value: "{nope" } });
    fireEvent.click(screen.getByTestId("console-call"));
    await waitFor(() => {
      expect(screen.getByTestId("console-error").textContent).toContain("JSON");
    });
    expect(rig.sentMethods()).not.toContain("health");
  });
});
