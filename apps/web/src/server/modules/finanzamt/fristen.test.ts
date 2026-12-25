import type postgres from "postgres";
import nodemailer from "nodemailer";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

describe.skipIf(!testDatabaseUrl)("Fristen, Kalender-Abo und Erinnerungen per E-Mail (Postgres)", () => {
  let fristen: typeof import("./fristen.ts");
  let kalender: typeof import("./kalender-abo.ts");
  let mail: typeof import("../mail/mail.ts");
  let erinnerung: typeof import("./fristen-mail.ts");
  let taxpayer: typeof import("../stammdaten/taxpayer.ts");
  let crypto: typeof import("../../crypto.ts");
  let sql: postgres.Sql;
  const actor = "test-user";
  const sent: { to: string; subject: string; text: string; html?: string }[] = [];
  let failNext = false;

  beforeAll(async () => {
    sql = await setupTestDb();
    await sql`insert into "user"(id,name,email,role) values (${actor}, 'Testinhaber', 'inhaber@example.de', 'inhaber')`;
    fristen = await import("./fristen.ts");
    kalender = await import("./kalender-abo.ts");
    mail = await import("../mail/mail.ts");
    erinnerung = await import("./fristen-mail.ts");
    taxpayer = await import("../stammdaten/taxpayer.ts");
    crypto = await import("../../crypto.ts");
    mail.setMailTransportForTests(() => {
      const transport = nodemailer.createTransport({ jsonTransport: true });
      return {
        sendMail: async (message: { to: string; subject: string; text: string; html?: string }) => {
          if (failNext) {
            failNext = false;
            throw new Error("Authentifizierung fehlgeschlagen");
          }
          sent.push({ to: message.to, subject: message.subject, text: message.text, html: message.html });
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
    await leeren(
      sql,
    )`truncate journal_lines, journal_entries, vat_return_submissions, vat_returns, annual_submissions, year_closings, abschluss_vermerke, elster_certificates,
      mail_log, mail_settings, vat_frequencies, vat_extensions, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, steuernummer, bundesland) values (1, 'Testfirma', 'Musterstraße 1', '77815', 'Bühl', '35/123/45678', 'BW')`;
    await taxpayer.saveTaxpayer(actor, {
      a: { idnr: "65929970489", anrede: "Herrn", vorname: "Max", name: "Muster", geburtsdatum: "1985-04-12" },
    });
    // Erste Buchung im Juli 2026, festgeschrieben in derselben Transaktion
    await sql.begin(async (tx) => {
      const [e] = await tx`insert into journal_entries (date, description, source_type, source_id, kontenrahmen)
        values ('2026-07-15', 'Test', 'invoice', gen_random_uuid(), 'SKR03') returning id`;
      await tx`insert into journal_lines (entry_id, account, debit, credit) values (${e!.id}, '1400', 100, 0), (${e!.id}, '8400', 0, 100)`;
      await tx`update journal_entries set locked_at = now() where id = ${e!.id}`;
    });
  });

  it("sammelt Voranmeldungen, Erklärungen, Vorauszahlungen und das Zertifikat", async () => {
    await sql`insert into vat_returns (year, month, status, kz81, kz86, kz66, kz83, sent_at) values (2026, 7, 'sent', 0, 0, 0, 0, now())`;
    await sql`insert into elster_certificates (filename, ciphertext, valid_until) values ('max.pfx', ${crypto.encrypt(new Uint8Array([1]))}, '2027-01-15')`;
    const list = await fristen.listFristen("2026-10-03");
    const byId = new Map(list.map((f) => [f.id, f]));
    expect(byId.get("ustva-2026-07")).toMatchObject({ status: "erledigt", datum: "2026-08-10" });
    expect(byId.get("ustva-2026-08")).toMatchObject({ status: "offen", datum: "2026-09-10", link: "/umsatzsteuer/2026-08" });
    expect(byId.get("ustva-2026-09")).toMatchObject({ status: "offen", datum: "2026-10-12" }); // 10.10.2026 ist ein Samstag
    expect(byId.has("ustva-2026-06")).toBe(false); // vor der ersten Buchung
    expect(byId.get("euer-2026")).toMatchObject({ datum: "2027-08-02", art: "erklaerung", status: "offen" });
    // Die Einkommensteuererklärung gibt man in Mein ELSTER ab; ohne Vermerk wäre ihre Frist nie erledigt (#2739)
    expect(byId.has("est-2026")).toBe(false);
    expect(byId.get("vz-2026-q4")).toMatchObject({ datum: "2026-12-10", status: "hinweis" });
    expect(byId.has("vz-2026-q3")).toBe(false); // vorbei
    expect(byId.get(`zertifikat-${list.find((f) => f.art === "zertifikat")!.id.slice(11)}`)).toMatchObject({
      datum: "2027-01-15",
      link: "/einstellungen?bereich=elster",
    });
    expect(list.map((f) => f.datum)).toEqual([...list.map((f) => f.datum)].sort());
    // Kleinunternehmer: je Monat bzw. Jahr der Stand laut Änderungsprotokoll, siehe vorjahr.test.ts
  });

  it("lässt die Vorauszahlungshinweise weg, wenn keine festgesetzt sind (#1240)", async () => {
    // Monatliche Abgabe mit Dauerfristverlängerung und angemeldeter Sondervorauszahlung, damit die Liste auch einen
    // Sondervorauszahlungstermin enthält und der Test zeigen kann, dass der Haken ihn stehen lässt
    await sql`insert into vat_frequencies (year, from_month, frequency) values (2025, 1, 'monatlich')
      on conflict (year, from_month) do update set frequency = 'monatlich'`;
    await sql`insert into vat_extensions (year, active, sondervorauszahlung) values (2025, true, 10000)
      on conflict (year) do update set active = true, sondervorauszahlung = 10000`;

    // Ausgangslage: alles außer den Vorauszahlungen, damit der Test auch Umsatzsteuer und Sondervorauszahlung abdeckt
    const vorher = await fristen.listFristen("2026-10-03");
    expect(vorher.some((f) => f.id.startsWith("svz-"))).toBe(true);
    const andereArten = vorher
      .filter((f) => f.art !== "vorauszahlung")
      .map((f) => f.id)
      .sort();
    expect(vorher.some((f) => f.art === "vorauszahlung")).toBe(true);

    await taxpayer.saveTaxpayer(actor, {
      a: { idnr: "65929970489", anrede: "Herrn", vorname: "Max", name: "Muster", geburtsdatum: "1985-04-12" },
      keineVorauszahlungen: true,
    });
    // Der Wert kommt aus dem Formular und wird wieder gelesen
    expect((await taxpayer.loadTaxpayer()).keineVorauszahlungen).toBe(true);
    const list = await fristen.listFristen("2026-10-03");
    expect(list.filter((f) => f.art === "vorauszahlung")).toEqual([]);
    // Nur die Vorauszahlungen fallen weg: Umsatzsteuer-Voranmeldungen, Sondervorauszahlung und Erklärungen bleiben
    expect(
      list
        .filter((f) => f.art !== "vorauszahlung")
        .map((f) => f.id)
        .sort(),
    ).toEqual(andereArten);
    // Die Erklärung bleibt, nur die Zahlungshinweise fallen weg
    expect(list.some((f) => f.id === "euer-2026")).toBe(true);
    // Und der Kalenderexport enthält keinen Vorauszahlungstermin
    // "Sondervorauszahlung" enthält das Wort auch; gemeint ist der Einkommensteuer-Hinweis
    expect(fristen.fristenToIcs(list, "https://haben.example")).not.toContain("Einkommensteuer-Vorauszahlung");

    // Die Zeilen gehören nur diesem Fall; die übrigen Tests rechnen ohne Dauerfristverlängerung
    await sql`delete from vat_extensions where year = 2025`;
    await sql`delete from vat_frequencies where year = 2025`;
  });

  it("speichert den Haken und lässt ihn beim Abwählen weg (#1240)", async () => {
    const person = { idnr: "65929970489", anrede: "Herrn" as const, vorname: "Max", name: "Muster", geburtsdatum: "1985-04-12" };
    await taxpayer.saveTaxpayer(actor, { a: person, keineVorauszahlungen: true });
    expect((await taxpayer.loadTaxpayer()).keineVorauszahlungen).toBe(true);

    // Abgewählt: der Schlüssel verschwindet, die übrigen Angaben bleiben
    await taxpayer.saveTaxpayer(actor, { a: person, keineVorauszahlungen: undefined });
    const danach = await taxpayer.loadTaxpayer();
    expect(danach).not.toHaveProperty("keineVorauszahlungen");
    expect(danach.a?.vorname).toBe("Max");
  });

  /** Die Rechtsform ist ab der ersten Buchung fest; deshalb die Buchung aus beforeEach nach dem Umstellen neu anlegen */
  async function alsKapitalgesellschaft(rechtsform: "gmbh" | "ug", kontenrahmen: "SKR03" | "SKR04" = "SKR03", versteuerung: "ist" | "soll" = "ist") {
    const [entry] = await sql`select date, description, source_type, source_id from journal_entries`;
    await leeren(sql)`truncate journal_lines, journal_entries cascade`;
    await sql`update company set rechtsform = ${rechtsform}, kontenrahmen = ${kontenrahmen}, versteuerung = ${versteuerung}`;
    const [forderung, erloes] = kontenrahmen === "SKR03" ? ["1400", "8400"] : ["1200", "4400"];
    await sql.begin(async (tx) => {
      const [e] = await tx`insert into journal_entries (date, description, source_type, source_id, kontenrahmen)
        values (${entry!.date}, ${entry!.description}, ${entry!.source_type}, ${entry!.source_id}, ${kontenrahmen}) returning id`;
      await tx`insert into journal_lines (entry_id, account, debit, credit) values (${e!.id}, ${forderung}, 100, 0), (${e!.id}, ${erloes}, 0, 100)`;
      await tx`update journal_entries set locked_at = now() where id = ${e!.id}`;
    });
  }

  it.each([
    ["gmbh", "SKR04", "soll"],
    ["ug", "SKR03", "ist"],
  ] as const)("%s, %s, %s: der Umsatzsteuervermerk nach dem Abschluss erledigt die Frist", async (rechtsform, kontenrahmen, versteuerung) => {
    await alsKapitalgesellschaft(rechtsform, kontenrahmen, versteuerung);
    await sql`insert into year_closings (year) values (2026)`;
    const heute = "2027-08-10";
    const frist = async () => (await fristen.listFristen(heute)).find((f) => f.id === "ust-2026")?.status;
    expect(await frist()).toBe("offen");
    const { vermerkeJahresabgabe } = await import("../jahreserklaerung/index.ts");
    await vermerkeJahresabgabe(
      actor,
      "ust",
      2026,
      {
        filedOn: "2027-07-20",
        transferTicket: "UST123456789",
        amount: 0,
        note: "Über die Steuerberatung abgegeben.",
        abweichungBestaetigt: true,
      },
      heute,
    );
    expect(await frist()).toBe("erledigt");
  });

  it("GmbH: Voranmeldungen, Umsatz-, Körperschaft- und Gewerbesteuererklärung und E-Bilanz, keine EÜR, Einkommensteuer oder Vorauszahlungen dafür", async () => {
    await alsKapitalgesellschaft("gmbh");
    const list = await fristen.listFristen("2026-10-03");
    const ids = list.map((f) => f.id);
    expect(ids).toContain("ustva-2026-08");
    expect(ids).toContain("ust-2026");
    expect(list.find((f) => f.id === "kst-2026")).toMatchObject({ titel: "Körperschaftsteuererklärung 2026", link: "/jahreserklaerung/2026" });
    expect(ids).toContain("gewst-2026");
    expect(list.find((f) => f.id === "ebilanz-2026")).toMatchObject({ titel: "E-Bilanz 2026", link: "/abschluss/2026", status: "offen" });
    expect(ids.filter((id) => /^(euer|est|vz)-/.test(id))).toEqual([]);
  });

  it.each([
    ["gmbh", "SKR03"],
    ["ug", "SKR04"],
  ] as const)(
    "%s, %s: E-Bilanz und Körperschaftsteuer außerhalb vermerkt sind erledigt, der Rückzug öffnet die E-Bilanz wieder (#2174)",
    async (rechtsform, kontenrahmen) => {
      await alsKapitalgesellschaft(rechtsform, kontenrahmen);
      const heute = "2027-08-10";
      const stand = async (id: string) => (await fristen.listFristen(heute)).find((f) => f.id === id)?.status;
      expect(await stand("ebilanz-2026")).toBe("offen");
      expect(await stand("kst-2026")).toBe("offen");
      await sql`insert into abschluss_vermerke (year, art, datum) values (2026, 'ebilanz', '2027-07-20'), (2026, 'hinterlegung', '2027-07-25')`;
      await sql`insert into annual_submissions (form, year, kind, ok, code, message, transfer_ticket, figures, filed_on, note, request_xml, response_xml, server_response_xml)
      values ('kst', 2026, 'vermerk', true, 0, 'Außerhalb von Haben abgegeben', 'ABC123456789', '{}', '2027-07-20', 'Steuerberatung über DATEV', '', '', '')`;
      expect(await stand("ebilanz-2026")).toBe("erledigt");
      expect(await stand("kst-2026")).toBe("erledigt");
      expect(await stand("gewst-2026")).toBe("offen");
      await sql`delete from abschluss_vermerke where art = 'ebilanz'`;
      expect(await stand("ebilanz-2026")).toBe("offen");
    },
  );

  // Erste geltende Buchung ist der 15.07.2026; Eröffnung zum 01.01.2025 und Gegenbuchung zählen nicht (#3892)
  it("stornierte Eröffnung: Voranmeldungen, Sondervorauszahlung, Jahreserklärungen und E-Bilanz erst ab der ersten übrigen Buchung (GmbH)", async () => {
    await alsKapitalgesellschaft("gmbh");
    await sql`insert into vat_extensions (year, active) values (2025, true), (2026, true), (2027, true)`;
    const eroeffnung = (reverses: string | null) =>
      sql.begin(async (tx) => {
        const [e] = await tx<{ id: string }[]>`insert into journal_entries (date, description, source_type, source_id, kontenrahmen, reverses_id)
          values ('2025-01-01', 'Eröffnung', 'eroeffnung', gen_random_uuid(), 'SKR03', ${reverses}) returning id`;
        const betrag = reverses ? [0, 100] : [100, 0];
        await tx`insert into journal_lines (entry_id, account, debit, credit) values (${e!.id}, '1200', ${betrag[0]!}, ${betrag[1]!}),
          (${e!.id}, '9000', ${betrag[1]!}, ${betrag[0]!})`;
        await tx`update journal_entries set locked_at = now() where id = ${e!.id}`;
        return e!.id;
      });
    await eroeffnung(await eroeffnung(null));
    const ids = (await fristen.listFristen("2026-10-03")).map((f) => f.id);
    const jahre = (form: string) => ids.filter((id) => id.startsWith(`${form}-`)).sort();
    expect(jahre("ustva")[0]).toBe("ustva-2026-07");
    for (const form of ["ust", "kst", "gewst", "ebilanz"]) expect(jahre(form)).toEqual([`${form}-2026`]);
    expect(jahre("svz")).toEqual(["svz-2027"]);
  });

  it("überfällig für die Übersicht: wie auf der Seite Fristen, ohne die Voranmeldung des Zeitraums, Einsprüche und das Zertifikat (#2103)", async () => {
    await sql`insert into elster_certificates (filename, ciphertext, valid_until) values ('max.pfx', ${crypto.encrypt(new Uint8Array([1]))}, '2026-11-01')`;
    const heute = "2026-11-29";
    const alle = await fristen.listFristen(heute);
    // Das abgelaufene Zertifikat steht offen in der Liste, ist aber nicht dabei (eigene Aufgabe auf der Übersicht)
    expect(alle.some((f) => f.art === "zertifikat" && f.status === "offen" && f.datum < heute)).toBe(true);
    const ids = (await fristen.ueberfaelligeFristen(heute, { year: 2026, month: 10 })).map((f) => f.id);
    expect(ids).toEqual(["ustva-2026-07", "ustva-2026-08", "ustva-2026-09"]);
    // Am Tag der Frist der Voranmeldung Oktober (10.11.) noch nicht überfällig, ein Zeitraum später schon
    expect((await fristen.ueberfaelligeFristen("2026-11-10", { year: 2026, month: 9 })).map((f) => f.id)).toEqual(["ustva-2026-07", "ustva-2026-08"]);
    expect((await fristen.ueberfaelligeFristen(heute, { year: 2026, month: 9 })).map((f) => f.id)).toContain("ustva-2026-10");
  });

  // Dieselbe Regel für Fristen, Übersicht und /umsatzsteuer (#2103): Was die Fristen überfällig nennen, öffnet /umsatzsteuer
  // zuerst, unabhängig von Rechtsform und Versteuerung; die Regel hängt nur am ersten Buchungsmonat und am Zeitraum
  describe.each([
    { rechtsform: "einzelunternehmen", versteuerung: "ist", frequency: "monatlich", aelteste: "2026-07", seitDatum: "2026-08-10", danach: "2026-08" },
    { rechtsform: "einzelunternehmen", versteuerung: "soll", frequency: "vierteljaehrlich", aelteste: "2026-Q3", seitDatum: "2026-10-12", danach: null },
    { rechtsform: "gmbh", versteuerung: "soll", frequency: "monatlich", aelteste: "2026-07", seitDatum: "2026-08-10", danach: "2026-08" },
    { rechtsform: "gmbh", versteuerung: "ist", frequency: "vierteljaehrlich", aelteste: "2026-Q3", seitDatum: "2026-10-12", danach: null },
  ] as const)(
    "überfällig ab dem ersten Buchungsmonat: $rechtsform, $versteuerung, $frequency (#2103)",
    ({ rechtsform, versteuerung, frequency, aelteste, seitDatum, danach }) => {
      it("/umsatzsteuer öffnet die älteste überfällige Voranmeldung der Fristen, ohne Abgabe in Haben", async () => {
        // Die Rechtsform ist ab der ersten Buchung fest; deshalb vor der Buchung umstellen
        const [entry] = await sql`select date, description, source_type, source_id from journal_entries`;
        await leeren(sql)`truncate journal_lines, journal_entries cascade`;
        await sql`update company set rechtsform = ${rechtsform}, versteuerung = ${versteuerung}`;
        await sql.begin(async (tx) => {
          const [e] = await tx`insert into journal_entries (date, description, source_type, source_id, kontenrahmen)
          values (${entry!.date}, ${entry!.description}, ${entry!.source_type}, ${entry!.source_id}, 'SKR03') returning id`;
          await tx`insert into journal_lines (entry_id, account, debit, credit) values (${e!.id}, '1400', 100, 0), (${e!.id}, '8400', 0, 100)`;
          await tx`update journal_entries set locked_at = now() where id = ${e!.id}`;
        });
        await sql`insert into vat_frequencies (year, from_month, frequency) values (2026, 1, ${frequency})`;
        const heute = "2026-11-29";
        const ueberfaellig = (await fristen.listFristen(heute)).filter((f) => f.art === "ustva" && f.status === "offen" && f.datum < heute);
        expect(ueberfaellig[0]).toMatchObject({ id: `ustva-${aelteste}`, datum: seitDatum });
        expect(ueberfaellig.some((f) => f.id === "ustva-2026-06" || f.id === "ustva-2026-Q2")).toBe(false); // vor der ersten Buchung
        const { aeltesterOffenerZeitraum } = await import("../umsatzsteuer/index.ts");
        const { periodKey } = await import("@haben/core");
        const offen = await aeltesterOffenerZeitraum(heute);
        expect(offen && periodKey(offen)).toBe(aelteste);
        // Abgegeben: dann der nächste überfällige, wie bei den Fristen; im Quartal läuft das vierte noch, also keiner
        const [jahr, teil] = aelteste.split("-");
        await sql`insert into vat_returns (year, month, status, kz81, kz86, kz66, kz83, sent_at)
        values (${Number(jahr)}, ${teil!.startsWith("Q") ? 40 + Number(teil!.slice(1)) : Number(teil)}, 'sent', 0, 0, 0, 0, now())`;
        const naechste = (await fristen.listFristen(heute)).find((f) => f.art === "ustva" && f.status === "offen" && f.datum < heute);
        const danachOffen = await aeltesterOffenerZeitraum(heute);
        expect(danachOffen && periodKey(danachOffen)).toBe(danach);
        expect(naechste?.id ?? null).toBe(danach && `ustva-${danach}`);
      });
    },
  );

  it("liefert offene Fristen als Kalender-Abo nur mit gültigem Token", async () => {
    expect(await kalender.calendarTokenActive()).toBe(false);
    const token = await kalender.createCalendarToken(actor);
    expect(await kalender.checkCalendarToken(token)).toBe(true);
    expect(await kalender.checkCalendarToken("falsch")).toBe(false);
    const [row] = await sql`select calendar_token_hash from company`;
    expect(row!.calendar_token_hash).not.toContain(token);

    const second = await kalender.createCalendarToken(actor);
    expect(await kalender.checkCalendarToken(token)).toBe(false);
    expect(await kalender.checkCalendarToken(second)).toBe(true);
    await kalender.revokeCalendarToken(actor);
    expect(await kalender.checkCalendarToken(second)).toBe(false);

    const ics = fristen.fristenToIcs(await fristen.listFristen("2026-10-03"), "https://haben.example", new Date("2026-10-03T10:00:00Z"));
    expect(ics).toMatch(/^BEGIN:VCALENDAR\r\n/);
    expect(ics).toContain("UID:ustva-2026-09@haben\r\nDTSTAMP:20261003T100000Z\r\nDTSTART;VALUE=DATE:20261012\r\nDTEND;VALUE=DATE:20261013");
    expect(ics).toContain("URL:https://haben.example/umsatzsteuer/2026-09");
    expect(ics).toContain("TRIGGER:-P3D");
    expect(ics.split("\r\n").every((line) => Buffer.byteLength(line) <= 75)).toBe(true);
  });

  it("erinnert per E-Mail je Frist und Stufe nur einmal, morgens und mit Protokoll", async () => {
    await mail.saveMailSettings(actor, {
      host: "smtp.example.com",
      port: 465,
      secure: true,
      username: "max",
      password: "geheim",
      fromAddress: "haben@example.com",
      reminderTo: "max@example.com",
      remindersEnabled: true,
      reminderDays: [7, 1],
    });
    const [settings] = await sql`select ciphertext from mail_settings`;
    expect(Buffer.from(settings!.ciphertext).toString()).not.toContain("geheim");
    const audit = await sql`select new_value from audit_log where table_name = 'mail_settings'`;
    expect(audit[0]!.new_value).not.toHaveProperty("ciphertext");

    const morgens = new Date("2026-10-05T06:00:00Z"); // 8 Uhr in Berlin
    // Nachts nichts
    expect(await erinnerung.runDueFristenMails("2026-10-05", new Date("2026-10-05T02:00:00Z"))).toBeNull();

    // 5.10.: Juli (10.8.) und August (10.9.) überfällig, September in 7 Tagen (12.10.)
    expect(await erinnerung.runDueFristenMails("2026-10-05", morgens)).toEqual({ sent: 3 });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toBe("max@example.com");
    expect(sent[0]!.subject).toBe("3 Steuerfristen stehen an");
    expect(sent[0]!.text).toContain("10.09.2026 (seit 25 Tagen überfällig): Umsatzsteuer-Voranmeldung August 2026");
    expect(sent[0]!.text).toContain("12.10.2026 (in 7 Tagen): Umsatzsteuer-Voranmeldung September 2026");

    // Am selben und am nächsten Tag nichts Neues; einen Tag vorher die nächste Stufe
    expect(await erinnerung.runDueFristenMails("2026-10-05", morgens)).toEqual({ sent: 0 });
    expect(await erinnerung.runDueFristenMails("2026-10-06", new Date("2026-10-06T06:00:00Z"))).toEqual({ sent: 0 });
    expect(await erinnerung.runDueFristenMails("2026-10-11", new Date("2026-10-11T06:00:00Z"))).toEqual({ sent: 1 });
    expect(sent.at(-1)!.subject).toBe("Frist morgen: Umsatzsteuer-Voranmeldung September 2026");

    // Erledigtes erinnert nicht mehr: Oktober ist gesendet, nur der überfällige September kommt einmal
    await sql`insert into vat_returns (year, month, status, kz81, kz86, kz66, kz83, sent_at) values (2026, 10, 'sent', 0, 0, 0, 0, now())`;
    expect(await erinnerung.runDueFristenMails("2026-11-09", new Date("2026-11-09T06:00:00Z"))).toEqual({ sent: 1 });
    expect(sent.at(-1)!.subject).toBe("Frist seit 28 Tagen überfällig: Umsatzsteuer-Voranmeldung September 2026");

    // Ein Fehler des Servers wird protokolliert und beim nächsten Lauf nachgeholt
    failNext = true;
    await expect(erinnerung.runDueFristenMails("2026-12-03", new Date("2026-12-03T06:00:00Z"))).rejects.toThrow(/Authentifizierung/);
    expect(await erinnerung.runDueFristenMails("2026-12-03", new Date("2026-12-03T06:00:00Z"))).toMatchObject({ sent: expect.any(Number) });
    const log = await sql`select ok, error from mail_log order by created_at`;
    expect(log.some((r) => !r.ok && r.error === "Authentifizierung fehlgeschlagen")).toBe(true);
    await expect(sql`delete from mail_log`).rejects.toThrow();
  });

  it("nennt den Hinweis zum Mindestbestand nur in einer Mail, die ohnehin geht; ein Fehler darin hält sie nicht auf", async () => {
    await mail.saveMailSettings(actor, {
      host: "smtp.example.com",
      port: 465,
      secure: true,
      username: "max",
      password: "geheim",
      fromAddress: "haben@example.com",
      reminderTo: "max@example.com",
      remindersEnabled: true,
      reminderDays: [7],
    });
    const morgens = new Date("2026-10-05T06:00:00Z");
    let gefragt = 0;
    const hinweis = async () => {
      gefragt++;
      return {
        text: "Kontostand unterschreitet Mindestbestand am 01.12.2026. Erwartet 5.000,00 €, 1.000,00 € unter dem Mindestbestand von 6.000,00 €",
        link: "/auswertungen/liquiditaet",
      };
    };
    expect(await erinnerung.runDueFristenMails("2026-10-05", morgens, hinweis)).toEqual({ sent: 3 });
    expect(sent.at(-1)!.text).toMatch(
      /\n\nKontostand unterschreitet Mindestbestand am 01\.12\.2026\. Erwartet 5\.000,00 €, 1\.000,00 € unter dem Mindestbestand von 6\.000,00 €\nhttps?:\/\/[^\n]+\/auswertungen\/liquiditaet\n/,
    );
    // In der HTML-Fassung ein Link mit dem Text, vor dem Link auf alle Fristen
    expect(sent.at(-1)!.html).toMatch(
      /<p><a href="https?:\/\/[^"]+\/auswertungen\/liquiditaet">Kontostand unterschreitet Mindestbestand am 01\.12\.2026\. [^<]+<\/a><\/p>\n<p><a href="[^"]+\/fristen">/,
    );
    // Nichts Neues: keine Mail und keine Vorschau gerechnet
    expect(await erinnerung.runDueFristenMails("2026-10-05", morgens, hinweis)).toEqual({ sent: 0 });
    expect(gefragt).toBe(1);
    expect(sent).toHaveLength(1);
    // Die nächste Stufe geht auch, wenn der Hinweis scheitert, nur ohne ihn
    const kaputt = async () => {
      throw new Error("Vorschau kaputt");
    };
    expect((await erinnerung.runDueFristenMails("2026-11-03", new Date("2026-11-03T06:00:00Z"), kaputt))?.sent).toBeGreaterThan(0);
    expect(sent).toHaveLength(2);
    expect(sent.at(-1)!.text).not.toContain("Mindestbestand");
  });

  it("schickt eine Test-Mail und behält das Passwort beim Speichern ohne neues", async () => {
    await expect(mail.sendTestMail(actor)).rejects.toThrow(/kein E-Mail-Zugang/);
    const base = {
      host: "smtp.example.com",
      port: 587,
      secure: false,
      username: "max",
      fromAddress: "a@example.com",
      reminderTo: "b@example.com",
      remindersEnabled: false,
      reminderDays: [],
    };
    await expect(mail.saveMailSettings(actor, base)).rejects.toThrow(/Passwort fehlt/);
    await mail.saveMailSettings(actor, { ...base, password: "geheim" });
    await mail.saveMailSettings(actor, { ...base, port: 2525 });
    const [row] = await sql`select port, ciphertext from mail_settings`;
    expect(row!.port).toBe(2525);
    expect(new TextDecoder().decode(crypto.decrypt(row!.ciphertext))).toBe("geheim");
    expect(await mail.sendTestMail(actor)).toEqual({ ok: true, error: null, sentFolderError: null });
    expect(sent.at(-1)).toMatchObject({ to: "b@example.com", subject: "Haben: Test-Mail" });
    expect(await erinnerung.runDueFristenMails("2026-10-05", new Date("2026-10-05T06:00:00Z"))).toBeNull(); // Erinnerungen aus
    expect((await mail.mailSettingsSummary()) as object).not.toHaveProperty("ciphertext");
  });

  it("erledigt die Frist einer Jahreserklärung, die außerhalb von Haben abgegeben und vermerkt wurde", async () => {
    // Jahresfristen entstehen ab dem ersten Buchungsjahr; ohne Buchung in 2025 gibt es keine Frist für 2025
    await sql.begin(async (tx) => {
      const [e] = await tx`insert into journal_entries (date, description, source_type, source_id, kontenrahmen)
        values ('2025-07-15', 'Test 2025', 'invoice', gen_random_uuid(), 'SKR03') returning id`;
      await tx`insert into journal_lines (entry_id, account, debit, credit) values (${e!.id}, '1400', 100, 0), (${e!.id}, '8400', 0, 100)`;
      await tx`update journal_entries set locked_at = now() where id = ${e!.id}`;
    });
    // Frist der EÜR 2025 ohne Berater: 31.07.2026. Am 05.08. liegt sie noch in der 60-Tage-Liste.
    const vorher = await fristen.listFristen("2026-08-05");
    expect(vorher.find((f) => f.id === "euer-2025")?.status).toBe("offen");

    await sql`insert into annual_submissions (form, year, kind, ok, code, message, transfer_ticket, figures, filed_on, note,
                request_xml, response_xml, server_response_xml)
      values ('euer', 2025, 'vermerk', true, 0, 'Außerhalb von Haben abgegeben', 'ABC123456789', '{"amount":0}'::jsonb,
              '2026-07-29', 'Extern über eine andere Software abgegeben', '', '', '')`;

    const nachher = await fristen.listFristen("2026-08-05");
    expect(nachher.find((f) => f.id === "euer-2025")?.status).toBe("erledigt");
    // Älteres Erledigtes fällt nach 60 Tagen aus der Liste, offen bleibt es immer sichtbar
    const spaeter = await fristen.listFristen("2026-11-12");
    expect(spaeter.filter((f) => f.id === "euer-2025" && f.status === "offen")).toHaveLength(0);
  });
});
