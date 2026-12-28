import { EventEmitter, once } from "node:events";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import type { PlanEingabe } from "./plan-speicher.ts";

vi.mock("../../today.ts", () => ({ today: () => "2026-12-24" }));

/* Plan für die BWA speichern (#1611). Alle Daten sind erfunden. */
describe.skipIf(!testDatabaseUrl)("Plan speichern (Postgres, #1611)", () => {
  let plan: typeof import("./index.ts");
  let sql: postgres.Sql;
  const actor = "test-user";
  const MIETE = "38760000-0000-4000-8000-000000000001";

  beforeAll(async () => {
    sql = await setupTestDb();
    plan = await import("./index.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate business_plan_values, business_plans, company cascade`;
    await firma(1);
  });

  const firma = (
    beginn: number,
  ) => sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, versteuerung, kontenrahmen, rechtsform, wirtschaftsjahr_beginn)
    values (1, 'Muster GmbH', 'Musterstraße 1', '93047', 'Regensburg', 'post@example.com', '198/113/10010', 'BY', 'soll', 'SKR04', 'gmbh', ${beginn})
    on conflict (id) do update set wirtschaftsjahr_beginn = excluded.wirtschaftsjahr_beginn`;

  const jeMonat = (betrag: number) => Array<number>(12).fill(betrag);
  type Zeile = PlanEingabe["zeilen"][number];
  const zeile = (over: Partial<Zeile> = {}): Zeile => ({
    ...{
      kostenart: "raum",
      herkunft: "vorjahr",
      herkunftId: null,
      bezeichnung: "Raumkosten",
      basis: jeMonat(9_000),
      betraege: jeMonat(10_000),
      ausgenommen: null,
      steuersatz: null,
    },
    ...over,
  });
  const eingabe = (over: Partial<PlanEingabe> = {}): PlanEingabe => ({
    basis: { von: "2026-01-01", bis: "2026-12-31" },
    verteilung: "saisonal",
    regler: 500,
    reglerJeKostenart: { raum: -10_000, erloese: 1_000 },
    zeilen: [zeile(), zeile({ herkunft: "dauerbeleg", herkunftId: MIETE, bezeichnung: "Miete Büro", basis: null, betraege: jeMonat(80_000) })],
    ...over,
  });
  /** Einträge im Audit-Log zu beiden Tabellen seit `ab` */
  const audit = async (ab = 0) =>
    (await sql`select table_name, action, actor from audit_log where id > ${ab} and table_name like 'business_plan%' order by id`).map(
      (r) => `${r.table_name} ${r.action} ${r.actor}`,
    );
  const letzterEintrag = async () => Number((await sql`select coalesce(max(id), 0) as id from audit_log`)[0]!.id);

  it("legt einen Plan an und liest ihn mit Monaten und Werten zurück, das Audit-Log nennt den Nutzer", async () => {
    const ab = await letzterEintrag();
    const { id, version } = await plan.planAnlegen(actor, 2027, eingabe());
    const geladen = (await plan.planLaden(2027))!;
    expect(geladen).toMatchObject({
      ...{ id, version, jahr: 2027, zeitraum: { von: "2027-01-01", bis: "2027-12-31" }, zeitraumGeaendert: false },
      ...{ basis: { von: "2026-01-01", bis: "2026-12-31" }, verteilung: "saisonal", regler: 500, reglerJeKostenart: { raum: -10_000, erloese: 1_000 } },
    });
    expect(geladen.zeilen.toSorted((a, b) => a.herkunft.localeCompare(b.herkunft))).toEqual(eingabe().zeilen.toReversed());
    expect(geladen.werte).toHaveLength(12);
    expect(geladen.werte[0]).toEqual({ kostenart: "raum", monat: "2027-01-01", betrag: 90_000, herkuenfte: ["dauerbeleg", "vorjahr"] });
    expect(await audit(ab)).toEqual([`business_plans INSERT ${actor}`, `business_plan_values INSERT ${actor}`, `business_plan_values INSERT ${actor}`]);
    expect(await plan.planLaden(2026)).toBeNull();
  });

  it("nimmt das letzte, laufende und nächste Wirtschaftsjahr, jedes einmal", async () => {
    for (const jahr of [2025, 2026, 2027]) await plan.planAnlegen(actor, jahr, eingabe());
    for (const jahr of [2024, 2028]) await expect(plan.planAnlegen(actor, jahr, eingabe())).rejects.toThrow("nur für das letzte, das laufende und das nächste");
    await expect(plan.planAnlegen(actor, 2026, eingabe())).rejects.toThrow("schon einen Plan");
  });

  it("nimmt bei abweichendem Wirtschaftsjahr dessen Monate und meldet eine spätere Umstellung", async () => {
    await firma(10);
    await plan.planAnlegen(actor, 2027, eingabe());
    const geladen = (await plan.planLaden(2027))!;
    expect([geladen.zeitraum.von, geladen.monate[0], geladen.monate.at(-1), geladen.zeitraumGeaendert]).toEqual([
      "2026-10-01",
      "2026-10-01",
      "2027-09-01",
      false,
    ]);
    await firma(1);
    expect(await plan.planLaden(2027)).toMatchObject({ zeitraum: { von: "2026-10-01", bis: "2027-09-30" }, zeitraumGeaendert: true });
  });

  it("schreibt beim Ändern nur, was sich ändert", async () => {
    const { id, version } = await plan.planAnlegen(actor, 2027, eingabe());
    const [bleibt, miete] = eingabe().zeilen as [Zeile, Zeile];
    const hand = zeile({ herkunft: "hand", bezeichnung: "", basis: null, betraege: [0, ...Array<null>(11).fill(null)] });
    const ab = await letzterEintrag();
    const neu = await plan.planAendern(
      actor,
      id,
      version,
      eingabe({ regler: 0, verteilung: "gleichmaessig", zeilen: [bleibt, { ...miete, betraege: jeMonat(85_000) }, hand] }),
    );
    expect(neu.version).toBe(version + 1);
    expect(await audit(ab)).toEqual([`business_plan_values INSERT ${actor}`, `business_plan_values UPDATE ${actor}`, `business_plans UPDATE ${actor}`]);
    const geladen = (await plan.planLaden(2027))!;
    expect(geladen).toMatchObject({ regler: 0, verteilung: "gleichmaessig", version: version + 1 });
    expect(geladen.werte.slice(0, 2).map((w) => [w.betrag, w.herkuenfte])).toEqual([
      [0, ["hand"]],
      [95_000, ["dauerbeleg", "vorjahr"]],
    ]);
    await plan.planAendern(actor, id, neu.version, eingabe({ zeilen: [bleibt] }));
    expect((await plan.planLaden(2027))!.zeilen).toEqual([bleibt]);
  });

  it("speichert den Steuersatz je Zeile und nimmt nur Sätze, die es gibt (#3933)", async () => {
    const { id, version } = await plan.planAnlegen(actor, 2027, eingabe({ zeilen: [zeile()] }));
    const ab = await letzterEintrag();
    await plan.planAendern(actor, id, version, eingabe({ zeilen: [zeile({ steuersatz: 1900 })] }));
    expect((await plan.planLaden(2027))!.zeilen[0]!.steuersatz).toBe(1900);
    expect(await audit(ab)).toEqual([`business_plan_values UPDATE ${actor}`, `business_plans UPDATE ${actor}`]);
    await expect(plan.planAendern(actor, id, version + 1, eingabe({ zeilen: [zeile({ steuersatz: 1600 as never })] }))).rejects.toThrow();
  });

  it("überschreibt keinen neueren Stand, auch nicht bei zwei gleichzeitigen Speicherungen", async () => {
    const { id, version } = await plan.planAnlegen(actor, 2027, eingabe());
    const ergebnisse = await Promise.allSettled([100, 200].map((regler) => plan.planAendern(actor, id, version, eingabe({ regler }))));
    expect(ergebnisse.map((e) => e.status).toSorted()).toEqual(["fulfilled", "rejected"]);
    await expect(plan.planLoeschen(actor, id, version)).rejects.toThrow("zwischenzeitlich geändert oder gelöscht");
    expect((await plan.planLaden(2027))!.version).toBe(version + 1);
  });

  it("löscht den Plan samt Zeilen, das Audit-Log behält sie", async () => {
    const { id, version } = await plan.planAnlegen(actor, 2027, eingabe());
    const ab = await letzterEintrag();
    await plan.planLoeschen(actor, id, version);
    expect(await plan.planLaden(2027)).toBeNull();
    expect(await audit(ab)).toEqual([`business_plan_values DELETE ${actor}`, `business_plan_values DELETE ${actor}`, `business_plans DELETE ${actor}`]);
    await expect(plan.planAendern(actor, id, version, eingabe())).rejects.toThrow("zwischenzeitlich geändert oder gelöscht");
    await plan.planAnlegen(actor, 2027, eingabe());
  });

  it.each<[string, Partial<PlanEingabe>, string]>([
    ["ein fehlender Monat", { zeilen: [zeile({ betraege: jeMonat(1).slice(1) })] }, "jeden der 12 Monate"],
    ["ein fehlender Monat der Basis", { zeilen: [zeile({ basis: [1] })] }, "jeden der 12 Monate"],
    ["dieselbe Herkunft doppelt", { zeilen: [zeile(), zeile({ bezeichnung: "andere" })] }, "doppelt im Plan"],
    ["ein leerer Monat ohne „von Hand“", { zeilen: [zeile({ betraege: [null, ...jeMonat(1).slice(1)] })] }, "Nur bei Beträgen von Hand"],
    ["ein Regler unter −100 %", { regler: -10_001 }, "Weniger als −100 %"],
    ["ein Regler je Kostenart unter −100 %", { reglerJeKostenart: { raum: -10_001 } }, "Weniger als −100 %"],
    ["eine verdrehte Basis", { basis: { von: "2026-12-31", bis: "2026-01-01" } }, "endet vor seinem Beginn"],
  ])("lehnt ab: %s", async (_fall, over, meldung) => {
    await expect(plan.planAnlegen(actor, 2027, eingabe(over))).rejects.toThrow(meldung);
    const { id, version } = await plan.planAnlegen(actor, 2027, eingabe());
    await expect(plan.planAendern(actor, id, version, eingabe(over))).rejects.toThrow(meldung);
  });

  it("nimmt im Rumpfjahr nur die Monate ab der Gründung, vor der Gründung gibt es keinen Plan", async () => {
    await sql`update company set founded_on = '2027-03-15'`;
    const zeilen = [zeile({ basis: null, betraege: Array<number>(10).fill(1) })];
    await plan.planAnlegen(actor, 2027, eingabe({ zeilen }));
    const geladen = (await plan.planLaden(2027))!;
    expect(geladen).toMatchObject({ zeitraum: { von: "2027-03-15", bis: "2027-12-31" }, zeitraumGeaendert: false });
    expect([geladen.monate[0], geladen.monate.length]).toEqual(["2027-03-01", 10]);
    await expect(plan.planAnlegen(actor, 2026, eingabe())).rejects.toThrow("letzte, das laufende und das nächste");

    // Gründung nachträglich verlegt: im selben Jahr und hinter dessen Ende
    for (const tag of ["2027-04-01", "2028-02-01"]) {
      await sql`update company set founded_on = ${tag}`;
      expect((await plan.planLaden(2027))!.zeitraumGeaendert).toBe(true);
    }
  });

  it("lehnt „von Hand“ mit einer Quelle ab, sonst zählten zwei Zeilen zusammen", () => {
    const hand = (herkunftId: string | null) => plan.planSchema.safeParse(eingabe({ zeilen: [zeile({ herkunft: "hand", herkunftId, basis: null })] })).success;
    expect([hand(null), hand(MIETE)]).toEqual([true, false]);
  });

  const STROM = "38760000-0000-4000-8000-000000000002";
  const planFuer = (over: Partial<PlanEingabe> = {}, jahr = 2027) => plan.planAnlegen(actor, jahr, eingabe(over));

  it("liest, ändert und löscht nur den eigenen Plan", async () => {
    await planFuer({ zeilen: [zeile({ kostenart: "kfz" })], regler: 7 }, 2026);
    const b = await planFuer();
    expect((await plan.planLaden(2026))!.zeilen).toEqual([zeile({ kostenart: "kfz" })]);
    await plan.planAendern(actor, b.id, b.version, eingabe({ zeilen: [], regler: 0 }));
    expect(await plan.planLaden(2026)).toMatchObject({ version: 1, regler: 7, zeilen: [{ kostenart: "kfz" }] });
    await plan.planLoeschen(actor, b.id, b.version + 1);
    expect(await plan.planLaden(2026)).toMatchObject({ zeilen: [{ kostenart: "kfz" }] });
  });

  it("wartet auf eine laufende Speicherung und überschreibt sie nicht", async () => {
    const { id, version } = await planFuer();
    const signal = new EventEmitter();
    const gesperrt = once(signal, "gesperrt");
    const andere = sql.begin(async (tx) => {
      await tx`update business_plans set version = version + 1, adjustment = 42 where id = ${id}`;
      const frei = once(signal, "frei");
      signal.emit("gesperrt");
      await frei;
    });
    await gesperrt;
    const eigene = plan.planAendern(actor, id, version, eingabe({ regler: 100 })).then(
      () => "gespeichert",
      (e: Error) => e.message,
    );
    await new Promise((r) => setTimeout(r, 300));
    signal.emit("frei");
    await andere;
    expect(await eigene).toContain("zwischenzeitlich geändert");
    expect((await plan.planLaden(2027))!.regler).toBe(42);
  });

  it("speichert den Grund einer ausgenommenen Zeile, sie zählt nicht", async () => {
    await planFuer({ zeilen: [zeile({ ausgenommen: "einmalig" })] });
    expect(await plan.planLaden(2027)).toMatchObject({ zeilen: [{ ausgenommen: "einmalig" }], werte: [] });
  });

  it.each<[string, Partial<Zeile>]>([
    ["Bezeichnung", { bezeichnung: "Halle" }],
    ["Basis", { basis: jeMonat(1) }],
    ["Grund", { ausgenommen: "einmalig" }],
  ])("speichert eine Änderung nur an: %s", async (_feld, over) => {
    const { id, version } = await planFuer({ zeilen: [zeile()] });
    await plan.planAendern(actor, id, version, eingabe({ zeilen: [zeile(over)] }));
    expect((await plan.planLaden(2027))!.zeilen).toEqual([zeile(over)]);
  });

  it("nimmt mehrere Dauerbelege je Kostenart und dieselbe Herkunft in mehreren Kostenarten", async () => {
    const miete = zeile({ herkunft: "dauerbeleg", herkunftId: MIETE });
    await planFuer({ zeilen: [miete, { ...miete, herkunftId: STROM }, { ...miete, kostenart: "kfz" }] });
    expect((await plan.planLaden(2027))!.zeilen).toHaveLength(3);
  });

  it("nimmt einen Plan ohne Zeilen", async () => {
    await planFuer({ zeilen: [] });
    expect(await plan.planLaden(2027)).toMatchObject({ zeilen: [], werte: [] });
  });

  it.each([
    ["Beginn", "2027-02-01", "2027-12-31"],
    ["Ende", "2027-01-01", "2027-11-30"],
  ])("meldet ein Wirtschaftsjahr mit anderem %s", async (_was, von, bis) => {
    await planFuer({ zeilen: [] });
    await sql`update business_plans set period_from = ${von}, period_to = ${bis}`;
    expect((await plan.planLaden(2027))!.zeitraumGeaendert).toBe(true);
  });

  it("setzt beim Ändern den Zeitpunkt", async () => {
    const { id, version } = await planFuer();
    await sql`update business_plans set updated_at = '2020-01-01'`;
    await plan.planAendern(actor, id, version, eingabe());
    const [row] = await sql`select updated_at > '2020-01-02' as neu from business_plans`;
    expect(row!.neu).toBe(true);
  });

  it.each<[string, Partial<PlanEingabe>]>([
    ["Regler über +1.000 %", { regler: 100_001 }],
    ["Bezeichnung über 200 Zeichen", { zeilen: [zeile({ bezeichnung: "x".repeat(201) })] }],
    ["leerer Grund", { zeilen: [zeile({ ausgenommen: " " })] }],
    ["Betrag über der sicheren Ganzzahl", { zeilen: [zeile({ betraege: jeMonat(2 ** 53) })] }],
    ["mehr als 2000 Zeilen", { zeilen: Array.from({ length: 2001 }, () => zeile()) }],
  ])("lehnt ab: %s", async (_fall, over) => {
    const { planSchema } = plan;
    expect(planSchema.safeParse(eingabe(over)).success).toBe(false);
    expect(planSchema.safeParse(eingabe()).success).toBe(true);
  });
});
