"use strict";

const { execFileSync, spawn } = require("node:child_process");
const path = require("node:path");

const state = path.dirname(__dirname);
const executable = path.join(state, "mcp-grafana-2.5.0", "mcp-grafana.exe");
const keyPath = path.join(state, "private", "grafana-viewer.xml");
const powershell = path.join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
let token;
try {
  token = execFileSync(powershell, ["-NoProfile", "-NonInteractive", "-Command",
    "(Import-Clixml -LiteralPath $env:KILLEX_VIEWER_FILE).GetNetworkCredential().Password"
  ], { env: { ...process.env, KILLEX_VIEWER_FILE: keyPath }, windowsHide: true,
    encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 10000 }).trim();
} catch {
  process.stderr.write("Grafana viewer credential is unavailable.\n");
  process.exit(1);
}
if (!token) process.exit(1);
const child = spawn(executable, ["--transport", "stdio", "--disable-write", "--enabled-tools", "search,datasource,prometheus,dashboard"], {
  windowsHide: true, stdio: "inherit", env: {
    ...process.env, GRAFANA_URL: "http://127.0.0.1:3308", GRAFANA_SERVICE_ACCOUNT_TOKEN: token
  }
});
child.once("error", () => { process.stderr.write("Grafana MCP could not start.\n"); process.exitCode = 1; });
child.once("exit", code => { process.exitCode = code ?? 1; });
