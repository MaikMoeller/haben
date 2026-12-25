import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { LeseAnfrage } from "../../lese-route.ts";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/*
 * Dateinamen von Saldenliste und Kontenblatt als CSV (/api/konten/<Jahr>, #2535): der Zeitraum wie bei BWA und Kassenbuch,
 * hinten der Betrieb aus den Firmendaten. Alle Daten sind erfunden.
 */

vi.mock("../../rollen.ts", () => ({ pruefeZugriff: async () => ({ id: "stb", name: "Kanzlei", email: "k@example.de", role: "steuerberatung" }) }));

describe.skipIf(!testDatabaseUrl)("Dateinamen von Saldenliste und Kontenblatt (Postgres, #2535)", () => {
  let sql: postgres.Sql;
  let abruf: (abfrage?: string) => Promise<Response>;

  beforeAll(async () => {
    sql = await setupTestDb();
    const { Route } = await import("../../../routes/api/konten/$jahr.ts");
    const { handlers } = Route.options.server as { handlers: { GET: (args: LeseAnfrage<"jahr">) => Promise<Response> } };
    abruf = (abfrage = "") => handlers.GET({ request: new Request(`http://localhost/api/konten/2026${abfrage}`), params: { jahr: "2026" } });
  }, 60_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate journal_lines, journal_entries, company cascade`;
    await sql`insert into company (id, name, rechtsform, strasse, plz, ort, email, steuernummer, bundesland, kontenrahmen, versteuerung)
      values (1, 'Käthe Groß IT · Beratung GmbH', 'gmbh', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'BY', 'SKR03', 'ist')`;
  });

  /** Der Name, wie ihn der Browser aus `Content-Disposition` liest: genau ein Parameter, keine Zeichen außerhalb von RFC 8187 */
  const dateiname = (r: Response) =>
    decodeURIComponent(r.headers.get("content-disposition")!.match(/^attachment; filename\*=UTF-8''([A-Za-z0-9\-._~!&%]+)$/)![1]!);

  it.each([
    ["", "Saldenliste-2026-Käthe-Groß-IT-Beratung-GmbH.csv"],
    ["?zeitraum=jahr", "Saldenliste-2026-Käthe-Groß-IT-Beratung-GmbH.csv"],
    ["?zeitraum=q1", "Saldenliste-2026-Q1-Käthe-Groß-IT-Beratung-GmbH.csv"],
    ["?zeitraum=m3", "Saldenliste-2026-03-Käthe-Groß-IT-Beratung-GmbH.csv"],
    ["?zeitraum=m12", "Saldenliste-2026-12-Käthe-Groß-IT-Beratung-GmbH.csv"],
    ["?konto=1200", "Kontenblatt-1200-2026-Käthe-Groß-IT-Beratung-GmbH.csv"],
    ["?zeitraum=q4&konto=1200", "Kontenblatt-1200-2026-Q4-Käthe-Groß-IT-Beratung-GmbH.csv"],
    ["?zeitraum=m2&konto=12001234", "Kontenblatt-12001234-2026-02-Käthe-Groß-IT-Beratung-GmbH.csv"],
    ["?von=2026-01-15&bis=2026-02-10&konto=1200", "Kontenblatt-1200-2026-01-15-bis-2026-02-10-Käthe-Groß-IT-Beratung-GmbH.csv"],
    // Aus der BWA: von–bis ist dort meist genau ein Monat
    ["?von=2026-12-01&bis=2026-12-31&konto=1200", "Kontenblatt-1200-2026-12-Käthe-Groß-IT-Beratung-GmbH.csv"],
  ])("%s heißt %s", async (abfrage, name) => {
    const antwort = await abruf(abfrage);
    expect(antwort.status).toBe(200);
    expect(dateiname(antwort)).toBe(name);
  });

  it("nennt im abweichenden Wirtschaftsjahr die Tage und Monate, die in der Datei stehen, wie die BWA", async () => {
    // Beginn im Oktober: Das Wirtschaftsjahr 2026 geht vom 1.10.2025 bis zum 30.9.2026
    await sql`update company set wirtschaftsjahr_beginn = 10, name = 'Muster GmbH' where id = 1`;
    expect(dateiname(await abruf())).toBe("Saldenliste-2025-10-01-bis-2026-09-30-Muster-GmbH.csv");
    expect(dateiname(await abruf("?zeitraum=m10&konto=1200"))).toBe("Kontenblatt-1200-2025-10-Muster-GmbH.csv");
    expect(dateiname(await abruf("?zeitraum=q1"))).toBe("Saldenliste-2025-Q4-Muster-GmbH.csv");
  });

  it.each([
    ["Header und Anführungszeichen", 'Evil"\r\nBcc: angreifer@example.com\r\n\r\n; filename="x.exe', "-Evil-Bcc-angreifer@example.com-;-filename=-x.exe"],
    ["Pfad", "../../etc/passwd", "-..-..-etc-passwd"],
    ["Klammern, Hochkomma und Stern", "Bau (Süd) 'Nord' * GmbH", "-Bau-(Süd)-'Nord'-GmbH"],
    ["Sonderzeichen am Anfang und am Ende", '"Bau" e.K.', "-Bau-e.K"],
    ["nur Sonderzeichen", "/// ...", ""],
    ["ohne Namen", "", ""],
  ])("%s im Firmennamen: ein sauberer Name in einem Header", async (_, name, ende) => {
    await sql`update company set name = ${name} where id = 1`;
    expect(dateiname(await abruf())).toBe(`Saldenliste-2026${ende}.csv`);
    expect(dateiname(await abruf("?konto=1200"))).toBe(`Kontenblatt-1200-2026${ende}.csv`);
  });

  it.each([
    "konto=1200%0d%0aSet-Cookie:%20a=1",
    "konto=1200%22%3B%20filename%3Dx.exe",
    "konto=..%2F..",
    // Ziffern, aber nicht 0 bis 9
    "konto=%EF%BC%91%EF%BC%92%EF%BC%90%EF%BC%90",
    "konto=1200&von=2026-01-01%0d%0a&bis=2026-01-31",
    "konto=1200&von=2025-12-31&bis=2026-01-31",
    "konto=1200&von=2026-12-31&bis=2027-01-31",
    "von=2026-01-01&bis=2026-01-31",
    "zeitraum=q1%0d%0aSet-Cookie:%20a=1",
  ])("eine Adresse mit %s gibt es nicht: 404 ohne Dateinamen", async (abfrage) => {
    const antwort = await abruf(`?${abfrage}`);
    expect(antwort.status).toBe(404);
    expect(antwort.headers.get("content-disposition")).toBeNull();
  });

  it("kürzt einen sehr langen Betrieb, Konto und Zeitraum bleiben ganz", async () => {
    await sql`update company set name = ${"ü".repeat(200)} where id = 1`;
    const name = dateiname(await abruf("?von=2026-01-15&bis=2026-02-10&konto=12001234"));
    expect(name).toMatch(/^Kontenblatt-12001234-2026-01-15-bis-2026-02-10-ü+\.csv$/);
    expect(new TextEncoder().encode(name).length).toBeLessThanOrEqual(200);
  });
});
