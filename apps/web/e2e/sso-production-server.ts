import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { request } from "node:http";
import { createServer } from "node:https";
import { mitVorab } from "./vorab.ts";

/**
 * TLS vor dem unveränderten Produktionsbuild, wie im Betrieb der Reverse Proxy. Nur im isolierten E2E-Lauf. Die zweite Firma
 * (playwright.sso-only.config.ts, #3918) nennt eigene Ports
 */
const AUSSEN = Number(process.env.SSO_E2E_PORT ?? 3218);
const INNEN = Number(process.env.SSO_E2E_UPSTREAM_PORT ?? 3219);
const befehl = process.env.SSO_E2E_SERVER_COMMAND!;
// exec: kill() trifft den Server selbst, nicht nur die Shell
const child = spawn("sh", ["-c", `exec ${befehl}`], { env: mitVorab(befehl, { ...process.env, PORT: String(INNEN) }), stdio: "inherit" });
const proxy = createServer({ cert: readFileSync(process.env.SSO_E2E_TLS_CERT!), key: readFileSync(process.env.SSO_E2E_TLS_KEY!) }, (req, res) => {
  const upstream = request(
    { hostname: "127.0.0.1", port: INNEN, path: req.url, method: req.method, headers: { ...req.headers, "x-forwarded-proto": "https" } },
    (response) => {
      res.writeHead(response.statusCode ?? 502, response.headers);
      response.pipe(res);
    },
  );
  upstream.on("error", () => {
    res.writeHead(502);
    res.end();
  });
  req.pipe(upstream);
});
proxy.listen(AUSSEN, "127.0.0.1");
child.on("exit", (code) => {
  proxy.close();
  process.exit(code ?? 1);
});
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.on(signal, () => {
    proxy.close();
    child.kill(signal);
  });
