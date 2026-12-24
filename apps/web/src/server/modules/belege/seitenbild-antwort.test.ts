import { describe, expect, it } from "vitest";
import { seitenbildAntwort } from "./seitenbild-antwort.ts";

describe("Antwort mit einem Seitenbild", () => {
  it("liefert das Bild ungecacht und gesperrt gegen Ausführen", async () => {
    const antwort = seitenbildAntwort({ bytes: new Uint8Array([1, 2]), typ: "image/png" });
    expect(antwort.status).toBe(200);
    expect(Object.fromEntries(antwort.headers)).toMatchObject({
      "content-type": "image/png",
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
      "content-security-policy": "sandbox; default-src 'none'",
    });
    expect(new Uint8Array(await antwort.arrayBuffer())).toEqual(new Uint8Array([1, 2]));
  });

  it("unbekannt ist 404, ausgelastet 429", () => {
    expect(seitenbildAntwort(null).status).toBe(404);
    expect(seitenbildAntwort("ausgelastet").status).toBe(429);
  });
});
