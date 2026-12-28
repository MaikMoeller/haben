import { expect, it, vi } from "vitest";
import { dateiProzess } from "../../datei-prozess.ts";
import { girocodeLesen } from "./girocode-lesen.ts";
import { GIROCODE } from "./test-girocode.ts";

vi.mock("../../datei-prozess.ts", () => ({ dateiProzess: vi.fn() }));

it("lässt neben dem laufenden Bild höchstens vier warten und gibt danach wieder Plätze frei", async () => {
  // Der Prozess liefert für jedes Bild denselben Code. So hängt die Probe nicht von der Laufzeit des Bilddecoders ab.
  vi.mocked(dateiProzess).mockResolvedValue({ daten: [...new TextEncoder().encode(GIROCODE)] });
  const bild = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64");
  const lesen = () => girocodeLesen(bild, "png");
  const antworten = await Promise.all(Array.from({ length: 6 }, lesen));
  expect(antworten.map((code) => code?.amount ?? null)).toEqual([11990, 11990, 11990, 11990, 11990, null]);
  expect(dateiProzess).toHaveBeenCalledTimes(5);
  expect(await lesen()).toMatchObject({ amount: 11990 });
});
