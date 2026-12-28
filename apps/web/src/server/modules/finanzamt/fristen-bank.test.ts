import type { EnableBankingClient } from "@haben/import";
import nodemailer from "nodemailer";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/*
 * Kontoabruf unter „Fristen“ und in der Erinnerungsmail (#4221): Die Zustimmung bei Enable Banking steht dort bis zum Ablauf,
 * und ein Abruf, der seit zwei Tagen scheitert oder auf eine TAN wartet, geht einmal mit der Mail hinaus.
 */
const ACTOR = "test-user";
const IBAN_A = "DE12500105170648489890";
const IBAN_B = "DE02120300000000202051";
const GEHEIM = "Kontosperre laut Testbank";

describe.skipIf(!testDatabaseUrl)("Kontoabruf in Fristen und Erinnerungsmail (#4221, Postgres)", () => {
  let sql: postgres.Sql;
  let bank: typeof import("../bank/index.ts");
  let fristen: typeof import("./fristen.ts");
  let erinnerung: typeof import("./fristen-mail.ts");
  let mail: typeof import("../mail/mail.ts");
  let kontoA = "";
  let kontoB = "";
  const sent: { subject: string; text: string; html?: string }[] = [];
  /** Konten, deren Abruf die Bank gerade ablehnt */
  const gestoert = new Set<string>();

  const uhr = (zeit: string) => vi.useFakeTimers({ toFake: ["Date"], now: new Date(zeit), shouldAdvanceTime: true });
  const erinnern = (tag: string) => erinnerung.runDueFristenMails(tag, new Date(`${tag}T07:00:00Z`));
  /** Wie der Zeitplan: morgens erst abrufen, dann erinnern */
  const morgens = async (tag: string) => {
    uhr(`${tag}T07:00:00Z`);
    await bank.runDueBankSyncs(new Date());
    return erinnern(tag);
  };
  const freigaben = async (tag: string) => (await fristen.listFristen(tag)).filter((f) => f.art === "zugang");
  const konto = (uid: string, iban: string, name: string, bankAccountId: string) => ({
    uid,
    iban,
    name,
    bankAccountId,
    syncedTo: null,
    identificationHash: `hash-${uid}`,
  });
  const beide = () => [konto("a", IBAN_A, "Geschäftskonto", kontoA), konto("b", IBAN_B, "Rücklagen", kontoB)];

  async function zustimmung(name: string, werte: { status?: string; bis?: string; accounts?: object[] } = {}): Promise<string> {
    const { encrypt } = await import("../../crypto.ts");
    const [row] = await sql`insert into bank_connections (aspsp_name, aspsp_country, psu_type, status, ciphertext, accounts, valid_until)
      values (${name}, 'DE', 'business', ${werte.status ?? "aktiv"}, ${encrypt(Buffer.from("sitzung"))},
        ${JSON.stringify(werte.accounts ?? beide())}::jsonb, ${werte.bis ?? "2027-06-30T12:00:00Z"}) returning id`;
    return row!.id;
  }

  async function fints(status: "aktiv" | "tan" | "fehler", accounts: object[] = beide()): Promise<string> {
    const [row] = await sql`insert into fints_connections (bank_name, bank_code, url, login, ciphertext, status, last_error, accounts)
      values ('Beispielkasse', '50010517', 'https://bank.example', 'max', ${Buffer.from("x")}, ${status}, ${GEHEIM}, ${JSON.stringify(accounts)}::jsonb) returning id`;
    return row!.id;
  }

  /** Eine Zeile im Abrufprotokoll für beide Konten; `geholt` sind die, die der Lauf übernommen hat */
  async function lauf(verbindungId: string, zeit: string, ergebnis: "ok" | "nichts_neu" | "teilweise" | "fehler", geholt: string[] = []) {
    const { schreibeAbrufLauf } = await import("../abrufprotokoll/index.ts");
    await schreibeAbrufLauf(ACTOR, {
      anbieter: "bank",
      verbindungId,
      verbindungName: "Testbank",
      ausloeser: "zeitplan",
      gestartetAm: new Date(zeit),
      beendetAm: new Date(zeit),
      ergebnis,
      meldung: ergebnis === "ok" ? null : GEHEIM,
      konten: beide().map((k) => ({ kontoId: k.bankAccountId, kontoName: k.name })),
      bezug: geholt.map((kontoId) => ({ art: "konto", kontoId, kontoName: "Konto", von: null, bis: null, neu: 0 })),
    });
  }

  const erinnerungen = (an: boolean) =>
    mail.saveMailSettings(ACTOR, {
      host: "smtp.example.com",
      port: 465,
      secure: true,
      username: "max",
      password: "geheim",
      fromAddress: "haben@example.com",
      reminderTo: "max@example.com",
      remindersEnabled: an,
      reminderDays: [7, 1],
    });

  beforeAll(async () => {
    sql = await setupTestDb();
    Object.assign(process.env, { ENABLE_BANKING_APP_ID: "app-1", ENABLE_BANKING_KEY: "unbenutzt" });
    bank = await import("../bank/index.ts");
    fristen = await import("./fristen.ts");
    erinnerung = await import("./fristen-mail.ts");
    mail = await import("../mail/mail.ts");
    bank.setEnableBankingClientFactory(
      () =>
        ({
          transactions: async (uid: string) => {
            if (gestoert.has(uid)) throw new Error(GEHEIM);
            return [];
          },
          balances: async () => [],
          deleteSession: async () => undefined,
        }) as unknown as EnableBankingClient,
    );
    mail.setMailTransportForTests(() => {
      const transport = nodemailer.createTransport({ jsonTransport: true });
      return {
        sendMail: async (message: { subject: string; text: string; html?: string }) => {
          sent.push(message);
          return transport.sendMail(message);
        },
      } as unknown as ReturnType<typeof nodemailer.createTransport>;
    });
  }, 60_000);

  afterAll(async () => {
    vi.useRealTimers();
    await sql?.end();
  });

  beforeEach(async () => {
    vi.useRealTimers();
    sent.length = 0;
    gestoert.clear();
    await leeren(
      sql,
    )`truncate abruf_laeufe, import_sources, bank_connections, fints_connections, vivid_connections, bank_transactions, bank_imports, bank_accounts,
      mail_log, mail_settings, company cascade`;
    await sql`insert into company (id, name) values (1, 'Testfirma')`;
    kontoA = (await bank.createAccount(ACTOR, { name: "Geschäftskonto", iban: IBAN_A, purpose: "geschaeft" })).id;
    kontoB = (await bank.createAccount(ACTOR, { name: "Rücklagen", iban: IBAN_B, purpose: "geschaeft" })).id;
    await erinnerungen(true);
  });

  describe("Freigabe als Frist", () => {
    it("steht mit dem deutschen Tag des Ablaufs unter Fristen, in der Übersicht und sieben Tage vorher in der Mail", async () => {
      // 23:30 Uhr UTC am 6. ist in Deutschland schon der 7.
      const id = await zustimmung("Testbank", { bis: "2026-12-07T23:30:00Z" });
      const [frist] = await freigaben("2026-12-01");
      expect(frist).toEqual({
        id: `zugang-${id}-2026-12-08`,
        art: "zugang",
        datum: "2026-12-08",
        titel: "Freigabe für Testbank erneuern",
        detail: "Nach Ablauf kann Haben keine Umsätze mehr abrufen. Unter Einstellungen › Bank im Menü der Verbindung neu anmelden.",
        status: "offen",
        link: "/einstellungen?bereich=bank",
      });
      expect(await fristen.ueberfaelligeFristen("2026-12-01", { year: 2026, month: 11 })).toEqual([frist]);
      expect(await erinnern("2026-11-30")).toEqual({ sent: 0 });
      expect(await erinnern("2026-12-01")).toEqual({ sent: 1 });
      expect(sent.map((m) => m.subject)).toEqual(["Frist in 7 Tagen: Freigabe für Testbank erneuern"]);
      expect(sent[0]!.text).toMatch(
        /08\.12\.2026 \(in 7 Tagen\): Freigabe für Testbank erneuern\n {2}[^\n]+\n {2}https?:\/\/[^/]+\/einstellungen\?bereich=bank/,
      );
    });

    it("bleibt nach dem Ablauf überfällig, auch wenn der Abruf die Zustimmung schon als abgelaufen führt", async () => {
      await zustimmung("Testbank", { bis: "2026-12-07T10:00:00Z", status: "abgelaufen" });
      expect(await freigaben("2026-12-09")).toMatchObject([{ datum: "2026-12-07", status: "offen" }]);
      expect(await erinnern("2026-12-09")).toEqual({ sent: 1 });
      expect(sent[0]!.subject).toBe("Frist seit 2 Tagen überfällig: Freigabe für Testbank erneuern");
    });

    it("verschwindet nach dem erneuten Anmelden; die neue Zustimmung steht mit ihrem eigenen Ablauf da", async () => {
      await zustimmung("Testbank", { bis: "2026-12-08T10:00:00Z" });
      const releasedAccounts = [
        { uid: "neu-a", iban: IBAN_A, label: "Geschäftskonto", identificationHash: "hash-a" },
        { uid: "neu-b", iban: IBAN_B, label: "Rücklagen", identificationHash: "hash-b" },
      ];
      const neu = await zustimmung("Testbank", { bis: "2027-06-01T10:00:00Z", status: "wahl", accounts: [] });
      await sql`update bank_connections set released_accounts = ${JSON.stringify(releasedAccounts)}::jsonb where id = ${neu}`;
      // Solange die Konten nicht gewählt sind, ruft noch die alte ab
      expect((await freigaben("2026-12-01")).map((f) => f.datum)).toEqual(["2026-12-08"]);
      await bank.chooseConnectionAccounts(ACTOR, neu, ["neu-a", "neu-b"]);
      expect((await freigaben("2026-12-01")).map((f) => f.datum)).toEqual(["2027-06-01"]);
      expect(await erinnern("2026-12-01")).toEqual({ sent: 0 });
    });

    it("fehlt ohne Konto, das Haben noch abruft", async () => {
      await zustimmung("Testbank", { bis: "2026-12-08T10:00:00Z" });
      await sql`update bank_accounts set closed_on = '2026-10-31' where id = ${kontoA}`;
      expect(await freigaben("2026-12-01")).toHaveLength(1);
      await sql`update bank_accounts set excluded_at = now() where id = ${kontoB}`;
      expect(await freigaben("2026-12-01")).toEqual([]);
    });

    it("nennt Mails mit Bankfreigaben nicht Steuerfristen", async () => {
      await zustimmung("Testbank", { bis: "2026-12-08T10:00:00Z", accounts: [konto("a", IBAN_A, "Geschäftskonto", kontoA)] });
      await zustimmung("Beispielbank", { bis: "2026-12-08T10:00:00Z", accounts: [konto("b", IBAN_B, "Rücklagen", kontoB)] });
      expect(await erinnern("2026-12-01")).toEqual({ sent: 2 });
      expect(sent[0]!.subject).toBe("2 Fristen stehen an");
    });
  });

  describe("Abruf stockt", () => {
    it("meldet Enable Banking erst nach zwei Tagen, einmal, ohne Fehlertext und IBAN, und nach einem gelungenen Abruf wieder", async () => {
      await zustimmung("Testbank");
      expect(await morgens("2026-12-01")).toEqual({ sent: 0 });
      gestoert.add("a").add("b");
      await morgens("2026-12-02");
      await morgens("2026-12-03");
      expect(sent).toEqual([]);

      await morgens("2026-12-04");
      expect(sent.map((m) => m.subject)).toEqual(["Kontoabruf stockt: Testbank"]);
      expect(sent[0]!.text).toMatch(
        /\n\nKontoabruf stockt; [^\n]+:\n- Testbank: fehlgeschlagen seit 02\.12\.2026\n {2}https?:\/\/[^/]+\/einstellungen\?bereich=bank#abrufprotokoll\n\n/,
      );
      expect(sent[0]!.html).toMatch(
        /<li><a href="https?:\/\/[^"]+\/einstellungen\?bereich=bank#abrufprotokoll">Testbank: fehlgeschlagen seit 02\.12\.2026<\/a><\/li>/,
      );
      const [protokoll] = await sql`select subject, reminder_keys, error from mail_log`;
      for (const text of [sent[0]!.text, sent[0]!.html!, JSON.stringify(protokoll)]) {
        expect(text).not.toContain(GEHEIM);
        expect(text).not.toMatch(/DE\d{2}|\.\.\.|…\d{4}/);
      }

      await morgens("2026-12-05");
      expect(sent).toHaveLength(1);

      gestoert.clear();
      await morgens("2026-12-06");
      gestoert.add("a");
      for (const tag of ["2026-12-07", "2026-12-08"]) await morgens(tag);
      expect(sent).toHaveLength(1);
      await morgens("2026-12-09");
      expect(sent).toHaveLength(2);
      expect(sent[1]!.text).toContain("Testbank: fehlgeschlagen seit 07.12.2026");
    });

    it("meldet nichts nach einem einzelnen Fehlversuch, auch wenn der Server danach zwei Tage aus war", async () => {
      await zustimmung("Testbank");
      await morgens("2026-12-01");
      gestoert.add("a");
      await morgens("2026-12-02");
      gestoert.clear();
      await morgens("2026-12-05");
      expect(sent).toEqual([]);
      // Umgekehrt: aus, dann der erste Fehlversuch seit Tagen
      gestoert.add("a");
      await morgens("2026-12-12");
      expect(sent).toEqual([]);
    });

    it("zählt nur das Konto, das stockt: Läuft der Rest der Verbindung weiter, zählt sein erster Fehlversuch", async () => {
      const id = await zustimmung("Testbank");
      await sql`update bank_connections set last_error = ${GEHEIM}`;
      await lauf(id, "2026-12-01T05:00:00Z", "ok", [kontoA, kontoB]);
      await lauf(id, "2026-12-02T05:00:00Z", "teilweise", [kontoB]);
      await lauf(id, "2026-12-03T05:00:00Z", "teilweise", [kontoB]);
      await erinnern("2026-12-03");
      expect(sent).toEqual([]);
      await lauf(id, "2026-12-04T05:00:00Z", "teilweise", [kontoB]);
      await erinnern("2026-12-04");
      expect(sent[0]!.text).toContain("Testbank: fehlgeschlagen seit 02.12.2026");
      // Kommt das zweite Konto dazu, ist das ein neues Problem
      await lauf(id, "2026-12-05T05:00:00Z", "fehler");
      await erinnern("2026-12-07");
      expect(sent).toHaveLength(2);
      expect(sent[1]!.text).toContain("Testbank: fehlgeschlagen seit 05.12.2026");
      expect(sent[1]!.text).not.toContain("02.12.2026");
    });

    it("zählt Läufe von vor der Wahl eines Kontos nicht", async () => {
      const id = await zustimmung("Testbank");
      await sql`update bank_connections set last_error = ${GEHEIM}`;
      await lauf(id, "2026-10-01T05:00:00Z", "fehler");
      await lauf(id, "2026-10-02T05:00:00Z", "nichts_neu", [kontoA]);
      await lauf(id, "2026-12-01T05:00:00Z", "teilweise", [kontoA]);
      await erinnern("2026-12-02");
      expect(sent).toEqual([]);
    });

    it("meldet eine nötige TAN bei FinTS gleich und danach dieselbe Störung nicht noch einmal", async () => {
      const id = await fints("tan");
      await lauf(id, "2026-11-30T05:00:00Z", "ok", [kontoA, kontoB]);
      await lauf(id, "2026-12-01T05:00:00Z", "fehler");
      await erinnern("2026-12-01");
      expect(sent.map((m) => m.subject)).toEqual(["Kontoabruf stockt: Beispielkasse"]);
      expect(sent[0]!.text).toMatch(/- Beispielkasse: Freigabe nötig \(TAN\)\n {2}https?:\/\/[^/]+\/einstellungen\?bereich=bank\n/);
      expect(sent[0]!.text).not.toContain(GEHEIM);
      await lauf(id, "2026-12-02T05:00:00Z", "fehler");
      await sql`update fints_connections set status = 'fehler'`;
      await erinnern("2026-12-04");
      expect(sent).toHaveLength(1);
      // Freigegeben und abgerufen, am nächsten Tag verlangt die Bank wieder eine TAN
      await lauf(id, "2026-12-04T09:00:00Z", "nichts_neu", [kontoA, kontoB]);
      await lauf(id, "2026-12-05T05:00:00Z", "fehler");
      await sql`update fints_connections set status = 'tan'`;
      await erinnern("2026-12-05");
      expect(sent).toHaveLength(2);
    });

    it.each([
      ["tan", "Freigabe nötig (TAN)"],
      ["fehler", "fehlgeschlagen seit 01.12.2026, Haben versucht es nicht mehr von selbst"],
    ])("meldet nach einem Ausfall auch, dass es ohne die Person nicht weitergeht (FinTS: %s, widerrufene Zustimmung)", async (status, stand) => {
      const eb = await zustimmung("Testbank", { accounts: [konto("a", IBAN_A, "Geschäftskonto", kontoA)] });
      const kasse = await fints("aktiv", [konto("b", IBAN_B, "Rücklagen", kontoB)]);
      for (const id of [eb, kasse]) await lauf(id, "2026-12-01T05:00:00Z", "fehler");
      await erinnern("2026-12-03");
      expect(sent.map((m) => m.subject)).toEqual(["2 Kontoabrufe stocken"]);
      for (const id of [eb, kasse]) await lauf(id, "2026-12-04T05:00:00Z", "fehler");
      await sql`update bank_connections set status = 'abgelaufen'`;
      await sql`update fints_connections set status = ${status}`;
      await erinnern("2026-12-04");
      expect(sent).toHaveLength(2);
      expect(sent[1]!.text).toContain("- Testbank: Freigabe abgelaufen oder widerrufen\n");
      expect(sent[1]!.text).toContain(`- Beispielkasse: ${stand}\n`);
      await erinnern("2026-12-05");
      expect(sent).toHaveLength(2);
    });

    it("meldet einen abgelehnten Zugang nach zwei Tagen, obwohl Haben es nicht weiter versucht (FinTS, Vivid, widerrufene Zustimmung)", async () => {
      const abgelehnt = [await fints("fehler", [konto("a", IBAN_A, "Geschäftskonto", kontoA)])];
      const [vivid] = await sql`insert into vivid_connections (ciphertext, status, last_error, accounts)
        values (${Buffer.from("x")}, 'fehler', ${GEHEIM}, ${JSON.stringify(beide())}::jsonb) returning id`;
      abgelehnt.push(vivid!.id, await zustimmung("Testbank", { status: "abgelaufen" }));
      for (const id of abgelehnt) await lauf(id, "2026-12-01T05:00:00Z", "fehler");
      await erinnern("2026-12-02");
      expect(sent).toEqual([]);
      await erinnern("2026-12-03");
      expect(sent.map((m) => m.subject)).toEqual(["3 Kontoabrufe stocken"]);
      for (const name of ["Beispielkasse", "Vivid"]) {
        expect(sent[0]!.text).toContain(`- ${name}: fehlgeschlagen seit 01.12.2026, Haben versucht es nicht mehr von selbst\n`);
      }
      expect(sent[0]!.text).toContain("- Testbank: Freigabe abgelaufen oder widerrufen\n");
    });

    it("nennt eine abgelaufene Zustimmung nur als Frist, nicht noch einmal als stockenden Abruf", async () => {
      const id = await zustimmung("Testbank", { status: "abgelaufen", bis: "2026-12-01T05:00:00Z" });
      await lauf(id, "2026-12-01T06:00:00Z", "fehler");
      await erinnern("2026-12-04");
      expect(sent[0]!.subject).toBe("Frist seit 3 Tagen überfällig: Freigabe für Testbank erneuern");
      expect(sent[0]!.text).not.toContain("Kontoabruf stockt");
    });

    it("nennt beides in einer Mail, der Betreff die Frist", async () => {
      await zustimmung("Testbank", { bis: "2026-12-11T10:00:00Z", accounts: [konto("a", IBAN_A, "Geschäftskonto", kontoA)] });
      const id = await fints("fehler", [konto("b", IBAN_B, "Rücklagen", kontoB)]);
      await lauf(id, "2026-12-01T05:00:00Z", "fehler");
      expect(await erinnern("2026-12-04")).toEqual({ sent: 1 });
      expect(sent).toHaveLength(1);
      expect(sent[0]!.subject).toBe("Frist in 7 Tagen: Freigabe für Testbank erneuern");
      expect(sent[0]!.text).toContain("- Beispielkasse: fehlgeschlagen seit 01.12.2026, Haben versucht");
    });

    it("schweigt zu stillgelegten und ausgeschlossenen Konten", async () => {
      const id = await fints("tan");
      await lauf(id, "2026-12-01T05:00:00Z", "fehler");
      await sql`update bank_accounts set closed_on = '2026-10-31' where id = ${kontoA}`;
      await sql`update bank_accounts set excluded_at = now() where id = ${kontoB}`;
      await erinnern("2026-12-04");
      expect(sent).toEqual([]);
    });

    it("schickt nichts, wenn die Erinnerungen ausgeschaltet sind", async () => {
      await erinnerungen(false);
      await zustimmung("Testbank", { bis: "2026-12-11T10:00:00Z" });
      const id = await fints("tan");
      await lauf(id, "2026-12-01T05:00:00Z", "fehler");
      expect(await erinnern("2026-12-04")).toBeNull();
      expect(sent).toEqual([]);
    });
  });
});
