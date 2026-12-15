import type { ElsterClient } from "@haben/elster";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { EricGeprueftClient } from "../../test-eric.ts";

/*
 * Berichtigung nach § 15a von Hand (#3144): Eingabe je Jahr mit Audit, Regeln beim Speichern, Wirkung auf die
 * Umsatzsteuererklärung und die Summe der Kz 64 aus den gesendeten Voranmeldungen. Kontenrahmen und Versteuerung
 * ändern an der Eingabe nichts; beide Kombinationen laufen trotzdem, weil ustYear aus den Buchungen rechnet.
 */
describe.skipIf(!testDatabaseUrl)("Berichtigung nach § 15a (Postgres)", () => {
  let sql: postgres.Sql;
  let ber15a: typeof import("./berichtigung-15a.ts");
  let ustErklaerung: typeof import("./ust-erklaerung.ts");
  let vorauszahlungen: typeof import("./vorauszahlungen.ts");
  let vat: typeof import("../umsatzsteuer/vat.ts");
  let db: typeof import("../../db/index.ts");
  let crypto: typeof import("../../crypto.ts");
  const actor = "test-user";

  const eingabe = {
    grundstueckeAbziehbar: 0,
    grundstueckeZurueck: 22_250_00,
    andereAbziehbar: 1_200_00,
    andereZurueck: 0,
    einmaligAbziehbar: 0,
    einmaligZurueck: 0,
    gruende: ["vermietung" as const, "veraeusserung" as const],
    begruendung: null,
    notiz: "Berechnung der Steuerberatung vom 3. März",
  };

  beforeAll(async () => {
    sql = await setupTestDb();
    ber15a = await import("./berichtigung-15a.ts");
    ustErklaerung = await import("./ust-erklaerung.ts");
    vorauszahlungen = await import("./vorauszahlungen.ts");
    vat = await import("../umsatzsteuer/vat.ts");
    db = await import("../../db/index.ts");
    crypto = await import("../../crypto.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  async function firma(kontenrahmen: "SKR03" | "SKR04", versteuerung: "ist" | "soll") {
    await leeren(sql)`truncate vat_return_filings, vat_return_submissions, vat_returns, elster_certificates, company cascade`;
    // Die Eingabe lehnt TRUNCATE ab wie jede Tabelle mit Audit; leeren geht per DELETE
    await sql`delete from input_tax_adjustments`;
    await sql`insert into company (id, name, strasse, plz, ort, steuernummer, bundesland, kontenrahmen, versteuerung)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', '198/113/10010', 'BY', ${kontenrahmen}, ${versteuerung})`;
    await db.db.insert(db.schema.elsterCertificates).values({ filename: "test.pfx", ciphertext: crypto.encrypt(Buffer.from("pfx")) });
  }

  beforeEach(() => firma("SKR03", "ist"));

  it("speichert, ändert und löscht die Eingabe des Jahres, jede Änderung im Audit-Log", async () => {
    expect(await ber15a.ladeBerichtigung15a(2025)).toBeNull();
    const [vorher] = await sql`select coalesce(max(id), 0)::int as id from audit_log`;
    await ber15a.speichereBerichtigung15a(actor, 2025, eingabe);
    // Gründe in der Reihenfolge des Vordrucks
    expect(await ber15a.ladeBerichtigung15a(2025)).toMatchObject({ ...eingabe, gruende: ["veraeusserung", "vermietung"] });

    await ber15a.speichereBerichtigung15a(actor, 2025, { ...eingabe, gruende: ["andere"], begruendung: "  Mieter\nzieht aus  " });
    // Die Begründung steht so, wie sie an ELSTER geht
    expect(await ber15a.ladeBerichtigung15a(2025)).toMatchObject({ gruende: ["andere"], begruendung: "Mieter zieht aus" });
    expect(await ber15a.ladeBerichtigung15a(2024)).toBeNull();

    await ber15a.loescheBerichtigung15a(actor, 2025);
    expect(await ber15a.ladeBerichtigung15a(2025)).toBeNull();
    const audit = await sql`select actor, action, row_id from audit_log where table_name = 'input_tax_adjustments' and id > ${vorher!.id} order by id`;
    expect(audit.map((r) => r.action)).toEqual(["INSERT", "UPDATE", "DELETE"]);
    expect(audit.every((r) => r.actor === actor && r.row_id === "2025")).toBe(true);
    await expect(sql`truncate input_tax_adjustments`).rejects.toThrow();
  });

  it("speichert die Begründung für ELSTER nur mit „andere Gründe“ (USt_30936)", async () => {
    await ber15a.speichereBerichtigung15a(actor, 2025, { ...eingabe, gruende: ["veraeusserung"], begruendung: "Mieter zieht aus" });
    expect(await ber15a.ladeBerichtigung15a(2025)).toMatchObject({ gruende: ["veraeusserung"], begruendung: null });
  });

  it("lehnt ab, was ELSTER beanstanden würde", async () => {
    const leer = { ...eingabe, grundstueckeZurueck: 0, andereAbziehbar: 0 };
    await expect(ber15a.speichereBerichtigung15a(actor, 2025, leer)).rejects.toThrow(/mindestens einen Betrag/);
    await expect(ber15a.speichereBerichtigung15a(actor, 2025, { ...eingabe, gruende: [] })).rejects.toThrow(/mindestens einen Grund/);
    await expect(ber15a.speichereBerichtigung15a(actor, 2025, { ...eingabe, gruende: ["andere"] })).rejects.toThrow(/Begründung/);
    await expect(ber15a.speichereBerichtigung15a(actor, 2025, { ...eingabe, gruende: ["andere"], begruendung: "Umbau 🏠" })).rejects.toThrow();
    expect(ber15a.berichtigung15aSchema.safeParse({ ...eingabe, andereAbziehbar: -1 }).success).toBe(false);
    expect(ber15a.berichtigung15aSchema.safeParse({ ...eingabe, notiz: "kurz" }).success).toBe(false);
    expect(await ber15a.ladeBerichtigung15a(2025)).toBeNull();
  });

  it.each([
    ["SKR03", "ist"],
    ["SKR04", "soll"],
  ] as const)("geht in die Umsatzsteuererklärung ein (%s, %s)", async (kontenrahmen, versteuerung) => {
    await firma(kontenrahmen, versteuerung);
    const ohne = await ustErklaerung.ustYear(2025);
    expect(ohne).toMatchObject({ steuer: 0, berichtigung15a: null, kz64Voranmeldungen: 0 });
    expect(ohne.figures.ber15a).toBeUndefined();

    await ber15a.speichereBerichtigung15a(actor, 2025, eingabe);
    const mit = await ustErklaerung.ustYear(2025);
    // Zurückzuzahlen erhöht die Steuer, nachträglich abziehbar mindert sie
    expect(mit.steuer).toBe(22_250_00 - 1_200_00);
    expect(mit.abschluss).toBe(22_250_00 - 1_200_00);
    expect(mit.figures.ber15a).toMatchObject({ grundstueckeZurueck: 22_250_00, andereAbziehbar: 1_200_00 });
    // In die Werte der Übermittlung (annual_submissions.figures) nur, was an ELSTER geht
    expect(mit.figures.ber15a).not.toHaveProperty("notiz");
    expect(mit.figures.ber15a).not.toHaveProperty("geaendertAm");
    // Ein Jahr nur mit § 15a ist keine Nullerklärung
    expect(ustErklaerung.ustIssues(false, mit, 2025).some((i) => /Nullerklärung/.test(i.text))).toBe(false);
  });

  /** Wie ERiC: kein simulierter Client, damit die Echtübermittlung durchgeht */
  const liveClient = (): ElsterClient => {
    const fake = new EricGeprueftClient();
    return { validate: (xml) => fake.validate(xml), send: (...args) => fake.send(...args), fetchPostfach: (...args) => fake.fetchPostfach(...args) };
  };

  async function senden(month: number, kz64: number) {
    const draft = await vat.saveDraft(actor, { year: 2026, month }, { kz81: 0, kz86: 0, kz66: 0, kz64, reason: "§ 15a laut Steuerberatung" });
    await vat.submitReturn(actor, draft.id, liveClient(), { kind: "send", pin: "1", herstellerId: "12345" });
  }

  it("zählt die Kz 64 der zuletzt gesendeten Voranmeldung je Monat", async () => {
    await senden(1, -100_00);
    // Die berichtigte Anmeldung ersetzt die erste
    await vat.createCorrection(actor, { year: 2026, month: 1 });
    await senden(1, -300_00);
    await senden(2, 50_00);
    // Ein Entwurf zählt nicht
    await vat.saveDraft(actor, { year: 2026, month: 3 }, { kz81: 0, kz86: 0, kz66: 0, kz64: 999_00, reason: "noch nicht gesendet" });
    const kz64 = async (year: number) => vorauszahlungen.kz64DerVoranmeldungen(await vorauszahlungen.zuletztGesendet(year));
    expect(await kz64(2026)).toBe(-300_00 + 50_00);
    expect(await kz64(2025)).toBe(0);

    const ust = await ustErklaerung.ustYear(2026);
    expect(ust.kz64Voranmeldungen).toBe(-250_00);
    expect(ustErklaerung.ustIssues(false, ust, 2026).find((i) => /§ 15a/.test(i.text))?.tone).toBe("hinweis");
  });
});
