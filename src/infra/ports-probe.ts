import net from "node:net";

export async function tryListenOnPort(params: {
  port: number;
  host?: string;
  exclusive?: boolean;
}): Promise<void> {
  const listenOptions: net.ListenOptions = { port: params.port };
  if (params.host) {
    listenOptions.host = params.host;
  }
  if (typeof params.exclusive === "boolean") {
    listenOptions.exclusive = params.exclusive;
  }
  await new Promise<void>((resolve, reject) => {
    const tester = net
      .createServer()
      .once("error", (err) => reject(err))
      .once("listening", () => {
        tester.close(() => resolve());
      })
      .listen(listenOptions);
  });
}

// The addresses a loopback-bound gateway listens on.
export const LOOPBACK_BIND_HOSTS = ["127.0.0.1", "::1"] as const;

export type PortHostProbe = "free" | "in-use" | "unavailable";

/** Bind one address of a port to learn whether something listens there. */
export async function probePortOnHost(port: number, host: string): Promise<PortHostProbe> {
  try {
    await tryListenOnPort({ port, host });
    return "free";
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    // Only "this machine has no such address" lets the host off the hook. Every other
    // failure counts as in use: this check must never say "free" of a busy port.
    return code === "EADDRNOTAVAIL" || code === "EAFNOSUPPORT" ? "unavailable" : "in-use";
  }
}

/**
 * True once nothing listens on the port on either loopback address. Those two addresses are
 * what gets bound because the gateway binds them, and a wildcard address says nothing about
 * them: on Windows `*:<port>` and `[::]:<port>` bind without error while `127.0.0.1:<port>`
 * and `[::1]:<port>` are both still being listened on (measured 2026-12-06, Windows 11,
 * Node 24.22.1). A machine without an IPv6 loopback cannot hold a listener there either.
 */
export async function canBindLoopbackPort(port: number): Promise<boolean> {
  const probes = await Promise.all(LOOPBACK_BIND_HOSTS.map((host) => probePortOnHost(port, host)));
  return probes.every((probe) => probe !== "in-use");
}
