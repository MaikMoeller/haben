import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const server = vi.hoisted(() => ({
  merkeUebernahmeDatei: vi.fn(),
  uebernahmeDateiDa: vi.fn(),
  getUebernahmeSeitentext: vi.fn(),
  sucheInUebernahmeDatei: vi.fn(),
}));
vi.mock("../server/functions/fremdrechnung.ts", () => server);

const { uebernahmeQuelle } = await import("./uebernahme-quelle.ts");

const angaben = { ok: true, seiten: 2, groessen: [{ breite: 595, hoehe: 842 }] };
let ende: AbortController;
// Je Test eine neue Datei: Schon hochgeladene merkt sich das Modul
let file: File;
const quelle = (mitSuche = true) => uebernahmeQuelle(file, () => {}, ende.signal, mitSuche);

describe("Quelle der Seitenansicht beim Übernehmen (#3753)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("document", { visibilityState: "visible", addEventListener: vi.fn() });
    server.merkeUebernahmeDatei.mockReset().mockResolvedValue({ datei: "k1", angaben });
    server.uebernahmeDateiDa.mockReset().mockResolvedValue(true);
    server.getUebernahmeSeitentext.mockReset();
    server.sucheInUebernahmeDatei.mockReset();
    ende = new AbortController();
    file = new File(["%PDF"], "a.pdf", { type: "application/pdf" });
  });
  afterEach(() => {
    ende.abort();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("schickt die Datei für die Angaben und bildet die Adressen mit ihrer Kennung", async () => {
    const q = quelle();
    expect(await q.info()).toEqual({ pages: 2, sizes: [{ width: 595, height: 842 }] });
    expect((server.merkeUebernahmeDatei.mock.calls[0]![0].data as FormData).get("file")).toEqual(file);
    expect(q.imageUrl(2, 600)).toBe("/api/uebernahmeseite/k1/2?breite=600");
  });

  it("Server hat die Datei vergessen: neu schicken und noch einmal fragen", async () => {
    server.getUebernahmeSeitentext.mockResolvedValueOnce("fehlt").mockResolvedValueOnce({ width: 1, height: 1, lines: [], truncated: false });
    const q = quelle();
    await q.info();
    expect(await q.text!(1)).toEqual({ width: 1, height: 1, lines: [], truncated: false });
    expect(server.merkeUebernahmeDatei).toHaveBeenCalledTimes(2);
  });

  it("fragt regelmäßig nach und schickt nur, was fehlt; nach dem Schließen gar nicht mehr", async () => {
    await quelle().info();
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(server.uebernahmeDateiDa).toHaveBeenCalledWith({ data: { datei: "k1" } });
    expect(server.merkeUebernahmeDatei).toHaveBeenCalledTimes(1);
    server.uebernahmeDateiDa.mockResolvedValue(false);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(server.merkeUebernahmeDatei).toHaveBeenCalledTimes(2);
    ende.abort();
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    expect(server.uebernahmeDateiDa).toHaveBeenCalledTimes(2);
  });

  it("ein Seitenbild lässt nachsehen und eine vergessene Datei neu schicken, auch bei mehreren Seiten nur einmal", async () => {
    const q = quelle();
    await q.info();
    server.uebernahmeDateiDa.mockResolvedValue(false);
    for (const seite of [1, 2, 3]) q.imageUrl(seite, 600);
    await vi.advanceTimersByTimeAsync(0);
    expect(server.uebernahmeDateiDa).toHaveBeenCalledTimes(1);
    expect(server.merkeUebernahmeDatei).toHaveBeenCalledTimes(2);
  });

  it("die zweite Ansicht derselben Datei lädt nichts hoch, solange der Server sie hat", async () => {
    await quelle().info();
    expect(await quelle().info()).toEqual({ pages: 2, sizes: [{ width: 595, height: 842 }] });
    expect(server.merkeUebernahmeDatei).toHaveBeenCalledTimes(1);
    server.uebernahmeDateiDa.mockResolvedValue(false);
    await quelle().info();
    expect(server.merkeUebernahmeDatei).toHaveBeenCalledTimes(2);
  });

  it("leere Suche fragt den Server nicht; ohne Suche gibt es keine", async () => {
    expect(await quelle().search!("  ")).toEqual({ hits: [], truncated: false });
    expect(server.sucheInUebernahmeDatei).not.toHaveBeenCalled();
    expect(quelle(false).search).toBeUndefined();
  });
});
