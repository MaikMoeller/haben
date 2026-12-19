import { afterEach, expect, it, vi } from "vitest";
import { pdfLeser, schliessePdfLeser } from "./pdf-leser.ts";

vi.mock("./env.ts", () => ({ env: () => ({}) }));
afterEach(() => {
  vi.restoreAllMocks();
  schliessePdfLeser();
});

it.each(["timeout", "closed"])("ordnet einen Abbruch aus einem anderen Server-Bundle als %s ein", async (code) => {
  const { ende } = pdfLeser();
  vi.resetModules();
  const { mitPdf } = await import("./pdf-leser.ts");
  if (code === "timeout") vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(AbortSignal.abort());
  else ende.abort();
  const auftrag = mitPdf(new Uint8Array([1]), 30_000, (leser, quelle, signal) => leser.pageCount(quelle, { signal }));
  await expect(auftrag).rejects.toMatchObject({ code });
});
