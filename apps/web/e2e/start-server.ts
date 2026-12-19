import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { serverEnvironment } from "./server-env.ts";

/** Nach Reset und Migration läuft nur der echte Server ohne Betreiberzugang in seiner Umgebung weiter. */
const command = process.env.E2E_SERVER_COMMAND ?? `bun --bun vite dev --port ${process.env.PORT}`;
const environment = serverEnvironment(process.env);
// Hält ruhende Keep-Alive-Verbindungen länger als die 5 s, nach denen Bun sie sonst schließt (e2e/keep-alive.ts)
environment.BUN_OPTIONS = `--preload=${fileURLToPath(new URL("./keep-alive-preload.ts", import.meta.url))} ${environment.BUN_OPTIONS ?? ""}`.trim();
if (process.env.E2E_BMF_STUB === "1") {
  environment.BUN_OPTIONS = `${environment.BUN_OPTIONS ?? ""} --preload=${fileURLToPath(new URL("./bmf-stub.ts", import.meta.url))}`.trim();
}
const child = spawn(process.platform === "win32" ? command : `exec ${command}`, {
  shell: true,
  stdio: "inherit",
  env: environment,
});
child.on("error", (error) => {
  console.error(error);
  process.exit(1);
});
child.on("exit", (code) => process.exit(code ?? 1));
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => child.kill(signal));
