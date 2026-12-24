import { beforeEach, describe, expect, it, vi } from "vitest";

const { requireUser, vorschauDatei, bild } = vi.hoisted(() => ({ requireUser: vi.fn(), vorschauDatei: vi.fn(), bild: vi.fn() }));
vi.mock("./rollen.ts", () => ({ requireUser }));
vi.mock("./modules/rechnungen/index.ts", () => ({ vorschauDatei }));
vi.mock("./modules/belege/index.ts", async () => ({
  dateiSeiten: () => ({ bild }),
  seitenbildAntwort: (await import("./modules/belege/seitenbild-antwort.ts")).seitenbildAntwort,
}));

const { Route } = await import("../routes/api/uebernahmeseite/$datei.$nr.ts");

const KENNUNG = "a".repeat(64);
type Handler = (kontext: { request: Request; params: { datei: string; nr: string } }) => Promise<Response>;
const get = (datei = KENNUNG, nr = "1", suche = "?breite=600") =>
  (Route.options.server!.handlers as unknown as { GET: Handler }).GET({
    request: new Request(`http://localhost/api/uebernahmeseite/${datei}/${nr}${suche}`),
    params: { datei, nr },
  });

describe("Seite der Datei beim Übernehmen (#3753)", () => {
  beforeEach(() => {
    requireUser.mockReset().mockResolvedValue({ id: "inhaber" });
    vorschauDatei.mockReset().mockReturnValue({ bytes: new Uint8Array(), filename: "a.pdf", mimeType: "application/pdf" });
    bild.mockReset().mockResolvedValue({ bytes: new Uint8Array([7]), typ: "image/png" });
  });

  it("nur für den Inhaber: die Ablehnung geht durch, die Datei wird nicht angefasst", async () => {
    requireUser.mockResolvedValue(new Response("Nein", { status: 403 }));
    expect((await get()).status).toBe(403);
    expect(requireUser).toHaveBeenCalledWith(expect.any(Request), "inhaber");
    expect(vorschauDatei).not.toHaveBeenCalled();
  });

  it("liefert das Bild der gemerkten Datei", async () => {
    const antwort = await get();
    expect(antwort.status).toBe(200);
    expect(bild).toHaveBeenCalledWith(KENNUNG, expect.any(Function), 1, 600);
  });

  it("404 ohne gemerkte Datei und bei unsinnigen Angaben", async () => {
    vorschauDatei.mockReturnValue(undefined);
    expect((await get()).status).toBe(404);
    for (const antwort of [await get("kurz"), await get(KENNUNG, "0"), await get(KENNUNG, "1", "?breite=99999")]) expect(antwort.status).toBe(404);
    expect(bild).not.toHaveBeenCalled();
  });
});
