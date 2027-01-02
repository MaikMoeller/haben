import nodemailer from "nodemailer";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/*
 * Letzte Kündigungstage unter „Fristen“ (#4050): in Liste, Übersicht, Erinnerungsmail und Kalender-Abo, überall getrennt von
 * den Steuerfristen. Software für 588 € im Jahr, verlängert sich jeden Mai um 12 Monate, 3 Monate Kündigungsfrist.
 */

describe.skipIf(!testDatabaseUrl)("Vertragsfristen (Postgres)", () => {
  let sql: postgres.Sql;
  let fristen: typeof import("./fristen.ts");
  let vertraege: typeof import("./fristen-vertraege.ts");
  let erinnerung: typeof import("./fristen-mail.ts");
  let mail: typeof import("../mail/mail.ts");
  const sent: { subject: string; text: string; html?: string }[] = [];

  beforeAll(async () => {
    sql = await setupTestDb();
    fristen = await import("./fristen.ts");
    vertraege = await import("./fristen-vertraege.ts");
    erinnerung = await import("./fristen-mail.ts");
    mail = await import("../mail/mail.ts");
    mail.setMailTransportForTests(() => {
      const transport = nodemailer.createTransport({ jsonTransport: true });
      return {
        sendMail: async (message: { subject: string; text: string; html?: string }) => {
          sent.push(message);
          return transport.sendMail(message);
        },
      } as unknown as ReturnType<typeof nodemailer.createTransport>;
    });
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    sent.length = 0;
    await leeren(sql)`truncate recurring_documents, recurring_invoices, contact_versions, contacts, mail_log, mail_settings, company cascade`;
    await sql`insert into company (id, name) values (1, 'Testfirma')`;
  });

  const SOFTWARE = { min_term_end: "2027-04-30", renewal_months: 12, notice_period: "P3M" };

  async function dauerbeleg(name: string, felder: Record<string, string | number | null> = SOFTWARE): Promise<string> {
    const [zeile] =
      await sql`insert into recurring_documents (name, status, supplier_name, amounts, recurrence, anchor_day, next_date, sha256, filename, mime_type, size)
      values (${name}, 'aktiv', 'Cloudwerk GmbH', '[{"taxRate":1900,"net":49412,"tax":9388,"category":"software"}]', 'P1Y', 1, '2027-05-01', ${"b".repeat(64)},
        'vertrag.pdf', 'application/pdf', 1) returning id`;
    if (Object.keys(felder).length > 0) await sql`update recurring_documents set ${sql(felder)} where id = ${zeile!.id}`;
    return zeile!.id;
  }

  async function rechnung(name: string, felder: Record<string, string | number | boolean | null>): Promise<string> {
    const [kunde] = await sql`insert into contacts (kundennummer, name) values (${name}, 'Rheinpixel GmbH') returning id`;
    const [zeile] = await sql`insert into recurring_invoices (name, contact_id, lines, recurrence, anchor_day, next_date)
      values (${name}, ${kunde!.id}, '[{"description":"Wartung","quantity":1000,"unit":"Monat","unitPrice":8900,"taxRate":1900}]', 'P1M', 1, '2027-01-01')
      returning id`;
    await sql`update recurring_invoices set ${sql(felder)} where id = ${zeile!.id}`;
    return zeile!.id;
  }

  const liste = async (heute: string) => (await fristen.listFristen(heute)).filter((f) => f.art === "vertrag");

  it("nennt den letzten Kündigungstag beider Vorlagen mit Vertragsende und Verlängerung", async () => {
    const software = await dauerbeleg("Buchhaltungssoftware");
    const wartung = await rechnung("Wartungsvertrag", { min_term_end: "2027-06-30", notice_period: "P6W" });
    expect(await liste("2026-12-26")).toEqual([
      {
        id: `vertrag-${software}-2027-01-31`,
        art: "vertrag",
        datum: "2027-01-31",
        titel: "Letzter Kündigungstag für Buchhaltungssoftware",
        detail: "Cloudwerk GmbH, Vertragsende 30.04.2027, sonst Verlängerung um 12 Monate",
        status: "offen",
        link: `/dauerbelege/${software}`,
        vertrag: { name: "Buchhaltungssoftware", ende: "2027-04-30" },
      },
      expect.objectContaining({
        datum: "2027-05-19",
        detail: "Rheinpixel GmbH, Vertragsende 30.06.2027, danach ohne festes Ende",
        link: `/rechnungen/wiederkehrend/${wartung}`,
      }),
    ]);
  });

  it("ohne Laufzeit steht nichts da, auch nicht für beendete, inaktive und ohnehin endende Vorlagen", async () => {
    await dauerbeleg("Ohne Laufzeit", {});
    await dauerbeleg("Beendet", { ...SOFTWARE, status: "beendet" });
    await dauerbeleg("Endet vorher", { ...SOFTWARE, end_date: "2027-04-30" });
    await rechnung("Inaktiv", { min_term_end: "2027-06-30", notice_period: "P6W", active: false });
    expect(await liste("2026-12-26")).toEqual([]);
    // Pausiert heißt nur: keine Belege. Der Vertrag läuft weiter
    await dauerbeleg("Pausiert", { ...SOFTWARE, status: "pausiert" });
    expect((await liste("2026-12-26")).map((f) => f.titel)).toEqual(["Letzter Kündigungstag für Pausiert"]);
  });

  it("nach dem Kündigungstag steht ohne Zutun der nächste da, nie „überfällig“", async () => {
    await dauerbeleg("Software", { ...SOFTWARE, notice_done_for: "2027-04-30" });
    expect(await liste("2027-01-31")).toMatchObject([{ datum: "2027-01-31", status: "erledigt" }]);
    expect(await liste("2027-02-01")).toMatchObject([{ datum: "2028-01-31", status: "offen", vertrag: { ende: "2028-04-30" } }]);
  });

  it("gekündigt und im Nachhinein abgerechnet erinnert nichts mehr, auch wenn die letzte Rechnung nach der nächsten Laufzeit kommt (#4643)", async () => {
    const laufzeit = { min_term_end: "2027-06-30", renewal_months: 1, notice_period: "P1M", notice_done_for: "2027-06-30" };
    const takt = { recurrence: "P1Y", next_date: "2028-01-01", service_period: "vorher" };
    await rechnung("Gekündigt", { ...laufzeit, ...takt, end_date: "2028-01-01" });
    await rechnung("Läuft weiter", { ...laufzeit, ...takt });
    expect(await liste("2027-06-15")).toMatchObject([{ titel: "Letzter Kündigungstag für Läuft weiter", status: "offen", vertrag: { ende: "2027-07-31" } }]);
  });

  it("die Übersicht bekommt offene Kündigungstage der nächsten 30 Tage, der früheste zuerst", async () => {
    await dauerbeleg("Zweiter", { ...SOFTWARE, min_term_end: "2027-04-25" });
    await dauerbeleg("Erster", { ...SOFTWARE, min_term_end: "2027-04-10" });
    await dauerbeleg("Abgehakt", { ...SOFTWARE, min_term_end: "2027-04-12", notice_done_for: "2027-04-12" });
    await dauerbeleg("In 31 Tagen", { ...SOFTWARE, min_term_end: "2027-04-26" });
    expect((await vertraege.naheVertragsfristen("2026-12-26")).map((f) => [f.titel, f.datum])).toEqual([
      ["Letzter Kündigungstag für Erster", "2027-01-10"],
      ["Letzter Kündigungstag für Zweiter", "2027-01-25"],
    ]);
  });

  const mitErinnerung = (reminderDays: number[]) =>
    mail.saveMailSettings("test-user", {
      host: "smtp.example.com",
      port: 465,
      secure: true,
      username: "max",
      password: "geheim",
      fromAddress: "haben@example.com",
      reminderTo: "max@example.com",
      remindersEnabled: true,
      reminderDays,
    });
  const morgens = (tag: string) => erinnerung.runDueFristenMails(tag, new Date(`${tag}T07:00:00Z`));

  it("erinnert per E-Mail in eigenem Abschnitt und je Stufe einmal, abgehakt nicht mehr", async () => {
    await mitErinnerung([14, 3]);
    const software = await dauerbeleg("Buchhaltungssoftware");
    await dauerbeleg("Telefon", { ...SOFTWARE, min_term_end: "2027-04-29", notice_done_for: "2027-04-29" });
    expect(await morgens("2027-01-17")).toEqual({ sent: 1 });
    expect(sent[0]!.subject).toBe("Frist in 14 Tagen: Letzter Kündigungstag für Buchhaltungssoftware");
    expect(sent[0]!.text).toContain("Vertragsfristen; abhaken lassen sie sich an der Vorlage:\n- 31.01.2027 (in 14 Tagen): Letzter Kündigungstag");
    expect(sent[0]!.text).toContain(`/dauerbelege/${software}`);
    expect(sent[0]!.html).toContain("<p>Vertragsfristen; abhaken lassen sie sich an der Vorlage:</p>");
    expect(await morgens("2027-01-18")).toEqual({ sent: 0 });
    await sql`update recurring_documents set notice_done_for = '2027-04-30' where id = ${software}`;
    // Am 28.01. steht nur noch die Voranmeldung für Januar an
    await morgens("2027-01-28");
    expect(sent).toHaveLength(2);
    expect(sent[1]!.subject).toBe("Frist in 13 Tagen: Umsatzsteuer-Voranmeldung Januar 2027");
    expect(sent[1]!.text).not.toContain("Vertragsfristen");
  });

  it("erinnert an den neuen Tag, wenn die Kündigungsfrist nach der ersten Erinnerung berichtigt wird", async () => {
    await mitErinnerung([14]);
    const software = await dauerbeleg("Buchhaltungssoftware");
    expect(await morgens("2027-01-17")).toEqual({ sent: 1 });
    // Im Vertrag stehen nur zwei Monate: Der letzte Kündigungstag ist der 28.02., das Vertragsende bleibt
    await sql`update recurring_documents set notice_period = 'P2M' where id = ${software}`;
    sent.length = 0;
    await morgens("2027-02-14");
    expect(sent[0]!.text).toContain("- 28.02.2027 (in 14 Tagen): Letzter Kündigungstag für Buchhaltungssoftware");
  });

  it.each([
    ["nur Verträge", false, "2 Vertragsfristen stehen an"],
    ["mit Zertifikat", true, "3 Fristen stehen an"],
  ])("der Betreff nennt Vertragsfristen nicht Steuerfristen: %s", async (_fall, zertifikat, betreff) => {
    await sql`delete from elster_certificates`;
    if (zertifikat) await sql`insert into elster_certificates (filename, ciphertext, valid_until) values ('max.pfx', ${Buffer.from([1])}, '2027-01-31')`;
    await mitErinnerung([14]);
    await dauerbeleg("Eins");
    await dauerbeleg("Zwei");
    await morgens("2027-01-17");
    expect(sent.map((m) => m.subject)).toEqual([betreff]);
    if (zertifikat) expect(sent[0]!.text.indexOf("ELSTER-Zertifikat")).toBeLessThan(sent[0]!.text.indexOf("Vertragsfristen;"));
    await sql`delete from elster_certificates`;
  });

  it("im Kalender-Abo tragen sie eine eigene Kategorie, ohne sie bleibt der Kalender, wie er war", async () => {
    const jetzt = new Date("2026-12-26T10:00:00Z");
    const ics = async () => fristen.fristenToIcs(await fristen.listFristen("2026-12-26"), "https://haben.example", jetzt);
    const ohne = await ics();
    expect(ohne).toContain("X-WR-CALNAME:Haben Steuerfristen");
    expect(ohne).not.toContain("CATEGORIES");
    const id = await dauerbeleg("Buchhaltungssoftware");
    const mit = await ics();
    expect(mit).toContain("X-WR-CALNAME:Haben Fristen");
    expect(mit).toContain("CATEGORIES:Vertragsfrist");
    expect(mit.replaceAll("\r\n ", "")).toContain(`UID:vertrag-${id}-2027-01-31@haben`);
    expect(mit).toContain("DTSTART;VALUE=DATE:20270131");
  });
});
