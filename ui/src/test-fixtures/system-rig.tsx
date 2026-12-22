import { act, waitFor } from "@testing-library/react";
import { expect } from "vitest";
import { configureGatewayConnection, getGatewayConnection } from "../app/gateway-connection.ts";
import { installFakeStorage } from "./fake-storage.ts";
import { installFakeWebSocket, type InstalledFakeWebSocket } from "./fake-websocket.ts";

// The shared fake-gateway rig for the system section tests (T5.2): the challenge→hello
// handshake every page does, then an answer loop that responds to every unanswered request
// frame through per-method responders. Responders can be swapped between phases (e.g. a
// config.patch that mutates what config.get answers next).

export type Responder = (params: Record<string, unknown> | undefined) => unknown;

export class SystemRig {
  private sockets: InstalledFakeWebSocket;
  private answered = new Set<string>();
  readonly responders: Record<string, Responder>;

  private constructor(sockets: InstalledFakeWebSocket, responders: Record<string, Responder>) {
    this.sockets = sockets;
    this.responders = responders;
  }

  static async start(
    responders: Record<string, Responder>,
    options?: { methods?: string[] },
  ): Promise<SystemRig> {
    installFakeStorage("localStorage");
    const sockets = installFakeWebSocket();
    configureGatewayConnection("ws://127.0.0.1:5174/ws");
    getGatewayConnection().start();
    const rig = new SystemRig(sockets, responders);
    const socket = sockets.last();
    socket.open();
    socket.receive({ type: "event", event: "connect.challenge", payload: { nonce: "n1" } });
    await waitFor(() => {
      expect(rig.sentMethods()).toContain("connect");
    });
    const connect = rig.frames("connect").at(-1) as { id?: string } | undefined;
    socket.receive({
      type: "res",
      id: connect?.id,
      ok: true,
      payload: {
        type: "hello-ok",
        protocol: 3,
        server: { version: "t" },
        features: { methods: options?.methods ?? [], events: [] },
      },
    });
    await act(async () => {});
    return rig;
  }

  sentMethods(): string[] {
    return (this.sockets.last().sentFrames() as Array<{ method?: string; event?: string }>).map(
      (frame) => frame.method ?? frame.event ?? "",
    );
  }

  frames(method: string): Array<{ params?: Record<string, unknown>; id?: string }> {
    return this.sockets
      .last()
      .sentFrames()
      .filter((frame) => (frame as { method?: string }).method === method) as Array<{
      params?: Record<string, unknown>;
      id?: string;
    }>;
  }

  /** Answers every still-unanswered request frame whose method has a responder. */
  async answerAll(): Promise<void> {
    const socket = this.sockets.last();
    let answeredAny = false;
    for (const frame of socket.sentFrames() as Array<{
      id?: string;
      method?: string;
      params?: Record<string, unknown>;
    }>) {
      if (!frame.id || !frame.method || this.answered.has(frame.id)) {
        continue;
      }
      const responder = this.responders[frame.method];
      if (!responder) {
        continue;
      }
      this.answered.add(frame.id);
      // A responder that throws answers as a gateway error frame (ok:false + error), so
      // tests can drive the UNAVAILABLE paths (e.g. the cognitive-disabled card).
      try {
        const payload = await responder(frame.params);
        socket.receive({ type: "res", id: frame.id, ok: true, payload: payload ?? {} });
      } catch (cause) {
        socket.receive({
          type: "res",
          id: frame.id,
          ok: false,
          error: { code: "UNAVAILABLE", message: String(cause).replace(/^Error:\s*/, "") },
        });
      }
      answeredAny = true;
    }
    if (answeredAny) {
      await act(async () => {});
    }
  }

  /** A few answer/flush rounds so chained loads (load → answer → render → next request) land. */
  async settle(rounds = 4): Promise<void> {
    for (let round = 0; round < rounds; round += 1) {
      await this.answerAll();
      await act(async () => {});
    }
  }

  stop(): void {
    getGatewayConnection().stop();
    this.sockets.restore();
  }
}
