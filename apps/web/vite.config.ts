import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { nitro } from "nitro/vite";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { build, defineConfig, type Plugin } from "vite";
import { redact } from "@tanstack/redact/vite";

// Version der ausgelieferten App, angezeigt unten in der Navigation
const VERSION = (JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as { version: string }).version;

/**
 * Dateien aus public/ und /sw.js haben keinen Hash im Namen (Icons, Skripte für die Importe): Nach
 * einem Update fragt der Browser mit dem ETag nach, statt bis zu Stunden eine alte Fassung aus seinem oder dem Cache
 * eines CDN zu nehmen. Je Datei eine Regel, damit sie sich nicht mit `/assets/**` (immutable, von Nitro) oder den
 * Seiten überschneidet; die bekommen ihren Cache-Control in src/start.ts.
 */
const PUBLIC_DIR = fileURLToPath(new URL("public/", import.meta.url));
const publicRouteRules = Object.fromEntries(
  [
    ...readdirSync(PUBLIC_DIR, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => `/${relative(PUBLIC_DIR, join(entry.parentPath, entry.name)).replaceAll("\\", "/")}`),
    "/sw.js",
  ].map((pfad) => [pfad, { headers: { "cache-control": "no-cache" } }]),
);

const SW_EINSTIEG = fileURLToPath(new URL("src/share-worker.ts", import.meta.url));

/**
 * Bündelt src/share-worker.ts samt Upload-Logik zu einem klassischen Skript: Module als Service Worker kennt nicht
 * jeder Browser, und importScripts bräuchte einen zweiten Namen mit Hash.
 */
async function serviceWorkerBauen(minify: boolean): Promise<string> {
  const ergebnis = await build({
    configFile: false,
    root: fileURLToPath(new URL(".", import.meta.url)),
    publicDir: false,
    logLevel: "warn",
    build: { write: false, minify, rolldownOptions: { input: SW_EINSTIEG, output: { format: "iife", entryFileNames: "sw.js" } } },
  });
  const ausgaben = (Array.isArray(ergebnis) ? ergebnis : [ergebnis]) as { output: { type: string; fileName: string; code?: string }[] }[];
  const skript = ausgaben.flatMap((ausgabe) => ausgabe.output).find((datei) => datei.type === "chunk" && datei.fileName === "sw.js");
  if (!skript?.code) throw new Error("Service Worker nicht gebaut");
  return skript.code;
}

/**
 * Der Service Worker unter festem Namen /sw.js, ohne Hash: Installierte Apps registrieren ihn dort, und der Browser
 * erkennt ein Update am geänderten Inhalt. Im Build liegt er neben den Dateien aus public/, im Entwicklungsserver
 * wird er je Abruf gebaut.
 */
function serviceWorker(): Plugin {
  return {
    name: "haben:service-worker",
    configureServer(server) {
      server.middlewares.use("/sw.js", (_req, res, next) => {
        serviceWorkerBauen(false).then((code) => {
          res.setHeader("content-type", "text/javascript; charset=utf-8");
          res.setHeader("cache-control", "no-cache");
          res.end(code);
        }, next);
      });
    },
    async generateBundle() {
      if (this.environment.name !== "client") return;
      this.emitFile({ type: "asset", fileName: "sw.js", source: await serviceWorkerBauen(true) });
    },
  };
}

const NATIVE = ["@myriaddreamin/typst-ts-node-compiler"];

/** Native Typst-Bindung in keiner Umgebung vorbündeln, sondern zur Laufzeit laden. */
function keepNativeExternal(): Plugin {
  return {
    name: "haben:keep-native-external",
    configEnvironment(_name, config) {
      config.optimizeDeps = { ...config.optimizeDeps, exclude: [...(config.optimizeDeps?.exclude ?? []), ...NATIVE, "@haben/dokumente"] };
      config.resolve = { ...config.resolve, external: NATIVE };
    },
  };
}

export default defineConfig(({ command }) => ({
  server: { port: 3000 },
  // Abhängigkeiten des Servers mitbündeln, damit redact() auch deren React-Imports umleitet (README von TanStack Redact).
  // Nur beim Bauen: Der Dev-Server führt mitgebündelte CommonJS-Pakete wie tslib im Modul-Runner nicht aus
  ...(command === "build" ? { ssr: { noExternal: true } } : {}),
  define: { __HABEN_VERSION__: JSON.stringify(VERSION) },
  plugins: [
    keepNativeExternal(),
    serviceWorker(),
    tanstackStart(),
    // die native Bindung löst der Server zur Laufzeit aus apps/web/node_modules auf
    // compressPublicAssets: .br/.gz neben den Assets, auch ohne komprimierenden Proxy davor;
    // preset node-server: Der Server läuft unter Bun über node:http. Nicht das Preset bun (Bun.serve), das Nitro
    // unter Bun sonst selbst wählt: Bun.serve trennt jede Antwort, die länger als idleTimeout (10 s) braucht,
    // und Nitro reicht dafür keine Einstellung durch (e2e/langsame-anfrage.spec.ts)
    nitro({
      preset: "node-server",
      // Nitro ruft die close-Hooks nacheinander in der Reihenfolge der Plugins. belegseiten und datenbank vor setup-code:
      // Die App-Sperre wird erst frei, wenn keine Abfrage der App mehr läuft (plugins/close-order.test.ts)
      plugins: [
        "./src/server/plugins/log.ts",
        "./src/server/plugins/scheduler.ts",
        "./src/server/plugins/belegseiten.ts",
        "./src/server/plugins/datenbank.ts",
        "./src/server/plugins/setup-code.ts",
        "./src/server/plugins/trigger-integrity.ts",
        "./src/server/plugins/layouts.ts",
        "./src/server/plugins/robots.ts",
      ],
      // Vor jeder Route: Anfragen warten, bis die App die Sperre der laufenden App hält (#3433)
      handlers: [{ route: "/**", middleware: true, handler: "./src/server/app-lock-middleware.ts" }],
      compressPublicAssets: { gzip: true, brotli: true },
      routeRules: publicRouteRules,
    }),
    viteReact(),
    // TanStack Redact statt React im Browser und beim SSR: gleiche API, etwa halb so großes Start-Bundle.
    // Rendert synchron, ohne Time-Slicing; Haben nutzt weder useTransition noch useDeferredValue
    redact(),
  ],
}));
