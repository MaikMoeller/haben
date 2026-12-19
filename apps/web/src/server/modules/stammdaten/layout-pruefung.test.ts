import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RenderClient } from "@haben/dokumente";
import { NodeCompiler } from "@myriaddreamin/typst-ts-node-compiler";
import { PdfError } from "@speicherstadt/pdf";
import { afterAll, expect, it, vi } from "vitest";
import { pdfLeser, schliessePdfLeser } from "../../pdf-leser.ts";
import { checkLayout } from "./layout-pruefung.ts";

const ordner = mkdtempSync(join(tmpdir(), "layout-pruefung-"));
vi.mock("../../env.ts", () => ({ env: () => ({ DOCUMENTS_DIR: ordner }) }));
// Nur das Lesen nach dem Setzen zählt hier: Das Layout nennt alle Pflichtfelder.
vi.mock("@haben/dokumente", async (original) => ({ ...(await original<typeof import("@haben/dokumente")>()), ungenutztePflichtfelder: () => [] }));
afterAll(() => {
  schliessePdfLeser();
  rmSync(ordner, { recursive: true, force: true });
});

it("bittet bei ausgelastetem PDF-Leser um einen neuen Versuch, statt das gesetzte PDF als unlesbar zu melden", async () => {
  const pdf = NodeCompiler.create().pdf({ mainFileContent: "Mahnung" });
  const renderer = { renderPdf: async () => pdf } as unknown as RenderClient;
  vi.spyOn(pdfLeser().leser, "pageCount").mockRejectedValueOnce(new PdfError("busy"));
  await expect(checkLayout({ id: "busy", source: "// Probe", art: "mahnung" }, [], renderer)).rejects.toThrow(
    "Der PDF-Leser ist gerade ausgelastet. Bitte versuche es gleich noch einmal.",
  );
});

it("bittet auch um einen neuen Versuch, wenn die Frist samt Warten auf den Leser abläuft", async () => {
  const pdf = NodeCompiler.create().pdf({ mainFileContent: "Mahnung" });
  const renderer = { renderPdf: async () => pdf } as unknown as RenderClient;
  vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(AbortSignal.abort());
  await expect(checkLayout({ id: "frist", source: "// Probe", art: "mahnung" }, [], renderer)).rejects.toThrow(
    "Der PDF-Leser ist gerade ausgelastet. Bitte versuche es gleich noch einmal.",
  );
});

it("meldet ein gesetztes PDF als unlesbar, dessen Seite die Zeitgrenze des Lesers reißt", async () => {
  const pdf = NodeCompiler.create().pdf({ mainFileContent: "Mahnung" });
  const renderer = { renderPdf: async () => pdf } as unknown as RenderClient;
  vi.spyOn(pdfLeser().leser, "pageText").mockRejectedValueOnce(new PdfError("timeout"));
  await expect(checkLayout({ id: "zeitgrenze", source: "// Probe", art: "mahnung" }, [], renderer)).rejects.toThrow("Das gesetzte PDF ließ sich nicht lesen.");
});
