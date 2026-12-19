import { crx } from "@crxjs/vite-plugin";
import { defineConfig } from "vite";
import manifest from "./manifest.json" with { type: "json" };

// @crxjs/vite-plugin baut aus manifest.json die Erweiterung: Inhaltsskript und Popup aus TypeScript, Icons dazu.
// Die Version setzt beim Release scripts/elster-helfer/paket.ts aus dem Tag.
// Das Inhaltsskript als ein Bündel ohne Lader: Der Lader lädt Module nach und gibt sie dafür als
// web_accessible_resources für www.elster.de frei, womit Mein ELSTER die Erweiterung erkennen könnte.
// Nicht verkleinert: Die Prüfer von Mozilla Add-ons und Chrome Web Store lesen den Code im Paket, und ein paar Kilobyte
// mehr fallen bei einer Erweiterung nicht ins Gewicht.
export default defineConfig({
  plugins: [crx({ manifest, contentScripts: { standaloneFiles: ["src/content.ts"] } })],
  build: { outDir: "dist", emptyOutDir: true, minify: false },
});
