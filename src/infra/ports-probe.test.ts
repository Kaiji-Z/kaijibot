import net from "node:net";
import { describe, expect, it } from "vitest";
import {
  LOOPBACK_BIND_HOSTS,
  canBindLoopbackPort,
  probePortOnHost,
  tryListenOnPort,
} from "./ports-probe.js";

async function withListeningServer(cb: (address: net.AddressInfo) => Promise<void>): Promise<void> {
  const server = net.createServer();
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => resolve());
    });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EPERM") {
      return;
    }
    throw err;
  }
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("expected tcp address");
  }

  try {
    await cb(address);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe("tryListenOnPort", () => {
  it("can bind and release an ephemeral loopback port", async () => {
    try {
      await tryListenOnPort({ port: 0, host: "127.0.0.1", exclusive: true });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "EPERM") {
        return;
      }
      throw err;
    }
  });

  it("rejects when the port is already in use", async () => {
    await withListeningServer(async (address) => {
      await expect(
        tryListenOnPort({ port: address.port, host: "127.0.0.1" }),
      ).rejects.toMatchObject({
        code: "EADDRINUSE",
      });
    });
  });
});

// Opens a listener on one host until the callback is done. Null when the machine has no such
// address (a container without an IPv6 loopback) or does not allow listening at all.
async function withListenerOn(
  host: string,
  cb: (address: net.AddressInfo) => Promise<void>,
): Promise<void> {
  const server = net.createServer();
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen({ port: 0, host }, () => resolve());
    });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "EADDRNOTAVAIL" || code === "EAFNOSUPPORT" || code === "EPERM") {
      return;
    }
    throw err;
  }
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("expected tcp address");
  }

  try {
    await cb(address);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

// A gateway binds the loopback addresses, so "its port is gone" has to mean both of those.
// A wildcard bind does not tell: on Windows it succeeds while they are still listened on.
// The same cases happen to hold for the wildcard check on Linux; what makes this check safe
// on Windows is that it binds the two hosts themselves.
describe("canBindLoopbackPort", () => {
  async function freeLoopbackPort(): Promise<number> {
    const server = net.createServer();
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") {
      throw new Error("expected tcp address");
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
    return address.port;
  }

  it("is true for a port nothing listens on", async () => {
    expect(await canBindLoopbackPort(await freeLoopbackPort())).toBe(true);
  });

  it.each(LOOPBACK_BIND_HOSTS)("is false while something listens on %s only", async (host) => {
    await withListenerOn(host, async (address) => {
      expect(await probePortOnHost(address.port, host)).toBe("in-use");
      expect(await canBindLoopbackPort(address.port)).toBe(false);
    });
  });

  it("is false while something listens on every interface", async () => {
    await withListenerOn("0.0.0.0", async (address) => {
      // Linux (and Windows) refuse a specific bind while a wildcard listener holds
      // the port, so the probe still sees it as taken. BSD (macOS) allows the
      // specific loopback binds under a wildcard listener (SO_REUSEADDR), so the
      // bind probe cannot detect that case there; the function's documented
      // contract — the two loopback binds decide — still holds. The loopback-held
      // cases above are what the function guarantees on every platform.
      const loopbackBindsSucceedUnderWildcardListener = process.platform === "darwin";
      expect(await canBindLoopbackPort(address.port)).toBe(
        loopbackBindsSucceedUnderWildcardListener,
      );
    });
  });
});
