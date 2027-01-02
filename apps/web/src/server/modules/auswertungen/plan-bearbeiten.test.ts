import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import type { PlanEingabe } from "./plan-speicher.ts";

vi.mock("../../today.ts", () => ({ today: () => "2026-12-24" }));

/* Bearbeiten und Neu-Vorbelegen gegen Postgres (#1611, PR 6). Alle Daten sind erfunden. */
describe.skipIf(!testDatabaseUrl)("Plan bearbeiten (Postgres, PR 6)", () => {
  let sql: postgres.Sql;
  let bearbeiten: typeof import("./plan-bearbeiten.ts");
  let neu: typeof import("./plan-neu-vorbelegen.ts");
  let speicher: typeof import("./plan-speicher.ts");
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    [bearbeiten, neu, speicher] = await Promise.all([import("./plan-bearbeiten.ts"), import("./plan-neu-vorbelegen.ts"), import("./plan-speicher.ts")]);
  }, 60_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate business_plan_values, business_plans, journal_lines, journal_entries, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, versteuerung, kontenrahmen, rechtsform)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'post@example.com', '198/113/10010', 'BY', 'ist', 'SKR03', 'einzelunternehmen')`;
  });

  const zeile = (over: Partial<PlanEingabe["zeilen"][number]> = {}): PlanEingabe["zeilen"][number] => ({
    kostenart: "raum",
    herkunft: "vorjahr",
    herkunftId: null,
    bezeichnung: "",
    basis: Array<number>(12).fill(10_000),
    betraege: Array<number>(12).fill(10_000),
    ausgenommen: null,
    steuersatz: null,
    ...over,
  });
  const eingabe = (zeilen = [zeile()]): PlanEingabe => ({
    basis: { von: "2026-01-01", bis: "2026-12-31" },
    verteilung: "saisonal",
    regler: 0,
    reglerJeKostenart: {},
    zeilen,
  });
  const anlegen = async (plan = eingabe()) => {
    const { id, version } = await speicher.planAnlegen(actor, 2027, plan);
    return { id, version, plan };
  };

  it("speichert einen Hand-Monat mit 0 und nimmt ihn über null zurück, mit Audit und Versionsschutz", async () => {
    const ab = Number((await sql`select coalesce(max(id), 0) as id from audit_log`)[0]!.id);
    const { id, version } = await anlegen();
    const nullVersuch = await bearbeiten.planMonatAendern(actor, id, 2027, version, "raum", "2027-02-01", 0);
    expect(nullVersuch.version).toBe(version + 1);
    let geladen = (await speicher.planLaden(2027))!;
    expect(geladen.zeilen.find((z) => z.herkunft === "hand")).toMatchObject({ betraege: [null, 0, ...Array(10).fill(null)] });
    expect(geladen.werte[1]).toMatchObject({ betrag: 0, herkuenfte: ["hand"] });
    const audit = await sql`select action, actor from audit_log where id > ${ab} and table_name like 'business_plan%' order by id`;
    expect(audit.some((e) => e.actor === actor && e.action === "INSERT")).toBe(true);
    expect(audit.some((e) => e.actor === actor && e.action === "UPDATE")).toBe(true);
    await expect(bearbeiten.planMonatAendern(actor, id, 2027, version, "raum", "2027-02-01", null)).rejects.toThrow(/zwischenzeitlich/);
    await expect(neu.planNeuVorbelegung(id, 2027, version)).rejects.toThrow(/zwischenzeitlich/);
    await bearbeiten.planMonatAendern(actor, id, 2027, nullVersuch.version, "raum", "2027-02-01", null);
    geladen = (await speicher.planLaden(2027))!;
    expect(geladen.zeilen.some((z) => z.herkunft === "hand")).toBe(false);
    await expect(bearbeiten.planMonatAendern(actor, id, 2027, nullVersuch.version + 1, "raum", "2026-02-01", 1)).rejects.toThrow(/Monat/);
  });

  it("rechnet den Regler nur für die gewählte Kostenart und lässt feste Werte stehen", async () => {
    const fest = zeile({
      herkunft: "dauerbeleg",
      herkunftId: "38760000-0000-4000-8000-000000000001",
      bezeichnung: "Miete",
      basis: null,
      betraege: Array(12).fill(80_000),
    });
    const { id, version } = await anlegen(eingabe([zeile(), fest]));
    const ergebnis = await bearbeiten.planReglerAendern(actor, id, 2027, version, "raum", 1_000);
    const geladen = (await speicher.planLaden(2027))!;
    expect(ergebnis.version).toBe(version + 1);
    expect(geladen.reglerJeKostenart).toEqual({ raum: 1_000 });
    expect(geladen.zeilen.find((z) => z.herkunft === "vorjahr")?.betraege).toEqual(Array(12).fill(11_000));
    expect(geladen.zeilen.find((z) => z.herkunft === "dauerbeleg")?.betraege).toEqual(Array(12).fill(80_000));
  });

  it("zeigt eine Vorschau und speichert nur genau diesen Stand; Hand und Ausnahme bleiben erhalten", async () => {
    const { createManualEntry } = await import("../buchhaltung/manual.ts");
    await createManualEntry(
      actor,
      {
        date: "2026-11-10",
        description: "Erfundene Miete",
        lines: [
          { account: "4210", debit: 10_000, credit: 0 },
          { account: "1890", debit: 0, credit: 10_000 },
        ],
      },
      "2026-12-24",
    );
    const hand = zeile({ herkunft: "hand", basis: null, betraege: [0, ...Array(11).fill(null)] });
    const ausgenommen = zeile({ kostenart: "kfz", ausgenommen: "Von Hand ausgenommen" });
    const { id, version } = await anlegen(eingabe([zeile(), hand, ausgenommen]));
    const vorschau = await neu.planNeuVorbelegung(id, 2027, version);
    expect(vorschau.plan.zeilen).toContainEqual(hand);
    expect(vorschau.plan.zeilen).toContainEqual(ausgenommen);
    expect(vorschau.diff).toBeDefined();
    const veraendert = { ...vorschau.plan, regler: 999 };
    await expect(neu.planNeuVorbelegungSpeichern(actor, id, 2027, version, veraendert)).rejects.toThrow(/Vorschau/);
    const gespeichert = await neu.planNeuVorbelegungSpeichern(actor, id, 2027, version, vorschau.plan);
    expect(gespeichert.version).toBe(version + 1);
    const geladen = (await speicher.planLaden(2027))!;
    expect(geladen.zeilen).toContainEqual(hand);
    expect(geladen.zeilen).toContainEqual(ausgenommen);
  });

  it("meldet fehlende Basis und veränderte Wirtschaftsjahre, ohne den Plan zu überschreiben", async () => {
    const { id, version } = await anlegen();
    await expect(neu.planNeuVorbelegung(id, 2027, version)).rejects.toThrow(/vollen gebuchten Monat/);
    await sql`update business_plans set period_from = '2027-02-01'`;
    await expect(bearbeiten.planMonatAendern(actor, id, 2027, version, "raum", "2027-02-01", 1)).rejects.toThrow(
      /Das Wirtschaftsjahr hat sich seit dem Anlegen geändert/,
    );
    expect((await speicher.planLaden(2027))!.version).toBe(version);
  });
});
