// Regex source that selects the command line of a gateway started for one port. Every service
// definition starts the gateway as `<entry> gateway --port <n>` (resolveGatewayProgramArguments),
// and the process the entry starts for itself carries the same arguments. A CLI subcommand
// (`gateway restart`, `gateway status`) never follows `gateway` with the port, so it is not
// matched. Kept free of imports and given as a regex source, so the PowerShell of the Windows
// restart script can use it as it is.
export function gatewayPortCommandLineRegexSource(port: number): string {
  return `\\sgateway\\s+--port[= ]${port}(?:\\s|$)`;
}

export function isGatewayPort(port: number): boolean {
  return Number.isInteger(port) && port > 0 && port <= 65535;
}
