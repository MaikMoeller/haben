import { type FintsTestbank, startFintsTestbank } from "@haben/import/fints-testbank";
import type postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

const PRODUKT = "HABENTESTPRODUKT01";
const ACTOR = "test-user";
const BLZ = "12030000";
const GIRO = "DE02120300000000202051";
/** Start in Haben zum Jahreswechsel; der 1. Januar ist die Vorgabe und geht nicht als gewählter Tag mit */
const HEUTE = "2026-01-01";
const FOLGETAG = "2026-01-02";
const VORJAHR = "2025-12-29";

/** Vor den ersten Tag des Kontos übernimmt FinTS nichts (#4626) */
describe.skipIf(!testDatabaseUrl)("Erster Tag eines Kontos bei FinTS (Postgres)", () => {
  let fints: typeof import("./fints.ts");
  let abruf: typeof import("./fints-abruf.ts");
  let vorgang: typeof import("./fints-vorgang.ts");
  let sql: postgres.Sql;
  let bank: FintsTestbank;
  const umsaetze = () => [
    { tag: "2025-03-14", betrag: "1190,00", name: "Muster GmbH", zweck: "RE-2025-0001", ref: "V1" },
    { tag: VORJAHR, betrag: "-20,00", name: "Bank", zweck: "Entgelt 12/2025", ref: "V2" },
    { tag: HEUTE, betrag: "100,00", name: "Kunde AG", zweck: "RE-2026-0001", ref: "N1" },
  ];
  let bestand: ReturnType<typeof umsaetze>;

  beforeAll(async () => {
    sql = await setupTestDb();
    process.env.FINTS_PRODUKT_ID = PRODUKT;
    fints = await import("./fints.ts");
    abruf = await import("./fints-abruf.ts");
    vorgang = await import("./fints-vorgang.ts");
  });

  beforeEach(async () => {
    await leeren(sql)`truncate fints_connections, import_sources, bank_transactions, bank_imports, bank_accounts, abruf_laeufe cascade`;
    bestand = umsaetze();
    bank = await startFintsTestbank({
      produktId: PRODUKT,
      blz: BLZ,
      bankname: "Testbank",
      konten: [{ iban: GIRO, nummer: "0000202051", name: "Girokonto" }],
      umsaetze: { [GIRO]: bestand },
    });
  });

  afterEach(() => bank.schliessen());
  afterAll(() => sql?.end());

  async function verbinden(today = HEUTE, fetchFrom?: string) {
    const wahl = await fints.fintsVerbinden(ACTOR, { blz: BLZ, url: bank.url, benutzer: "max", pin: "12345", fetchFrom }, today);
    if (wahl.art !== "verfahren") throw new Error(`Verfahren erwartet, nicht ${wahl.art}`);
    const schritt = await vorgang.vorgangFortsetzen(ACTOR, wahl.vorgang, { verfahren: 921 });
    if (schritt.art !== "fertig") throw new Error(`Fertig erwartet, nicht ${schritt.art}`);
    return schritt;
  }
  async function abrufen(today: string) {
    const [v] = await sql`select id from fints_connections`;
    const schritt = await abruf.fintsAbrufen(ACTOR, v!.id, today);
    if (schritt.art !== "fertig") throw new Error(`Fertig erwartet, nicht ${schritt.art}`);
    return schritt;
  }
  const buchungstage = async () => (await sql`select booking_date::text as tag from bank_transactions order by 1`).map((r) => r.tag);
  const angefragtAb = () => bank.zustand.anfragen.filter((a) => a.segmente.includes("HKKAZ")).at(-1)?.von;

  it("fragt auch mit der Vorgabe 1. Januar beim zweiten Abruf nicht ins Vorjahr zurück", async () => {
    await verbinden();
    await abrufen(FOLGETAG);
    expect(angefragtAb()).toBe(HEUTE);
    expect(await buchungstage()).toEqual([HEUTE]);
  });

  it.each([
    ["mit der Vorgabe", undefined],
    ["mit gewähltem Tag", HEUTE],
  ])("übernimmt nichts, was die Bank davor mitliefert: %s", async (_fall, fetchFrom) => {
    bank.zustand.liefertAlles = true;
    const schritt = await verbinden(HEUTE, fetchFrom);
    expect(await buchungstage()).toEqual([HEUTE]);
    expect(schritt.hinweise).toContain("Testbank Girokonto …2051: 2 Umsätze vor dem 01.01.2026 nicht übernommen.");
    // Absichtlich ausgelassen: Der Lauf ist nicht „teilweise“
    const [lauf] = await sql`select ergebnis, meldung from abruf_laeufe order by gestartet_am desc limit 1`;
    expect(lauf?.ergebnis).toBe("ok");
    expect(lauf?.meldung).toContain("2 Umsätze vor dem 01.01.2026 nicht übernommen.");
    const [zeitraum] = await sql`select period_from::text as von from bank_imports`;
    expect(zeitraum?.von).toBe(HEUTE);
  });

  it("behält den ersten Tag für Folgeabrufe und beim erneuten Verbinden", async () => {
    bank.zustand.liefertAlles = true;
    await verbinden();
    await verbinden(FOLGETAG);
    await abrufen("2026-01-20");
    expect(await buchungstage()).toEqual([HEUTE]);
  });

  it("nimmt nach Trennen und neu Verbinden eine spät gebuchte Zahlung an", async () => {
    await verbinden();
    bestand.push({ tag: "2026-01-19", betrag: "5,00", name: "Bank", zweck: "Gutschrift", ref: "N4" });
    await abrufen("2026-01-20");
    await sql`delete from fints_connections`;
    await verbinden("2026-01-22");
    bestand.push({ tag: "2026-01-18", betrag: "9,00", name: "Bank", zweck: "Nachbuchung", ref: "N3" });
    await abrufen("2026-01-23");
    expect(await buchungstage()).toEqual([HEUTE, "2026-01-18", "2026-01-19"]);
  });

  it("nimmt eine spät gebuchte Zahlung zwischen erstem Tag und Beginn des Folgeabrufs an", async () => {
    await verbinden();
    await abrufen("2026-01-20");
    bank.zustand.liefertAlles = true;
    bestand.push({ tag: "2026-01-05", betrag: "7,00", name: "Bank", zweck: "Nachbuchung", ref: "N2" });
    await abrufen("2026-01-21");
    expect(angefragtAb()).toBe("2026-01-13");
    expect(await buchungstage()).toEqual([HEUTE, "2026-01-05"]);
  });

  it("verschiebt den ersten Tag nicht mit den Folgeabrufen", async () => {
    await verbinden();
    for (const tag of ["2026-01-20", "2026-01-30", "2026-02-09"]) await abrufen(tag);
    bank.zustand.liefertAlles = true;
    bestand.push({ tag: "2026-01-05", betrag: "7,00", name: "Bank", zweck: "Nachbuchung", ref: "N2" });
    await abrufen("2026-02-10");
    expect(await buchungstage()).toEqual([HEUTE, "2026-01-05"]);
  });
});
