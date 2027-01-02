import { empfaengerFuer, joinEmails, type KommunikationEintrag } from "@haben/core";
import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { json, sevdeskFakeFetch } from "./test-sevdesk-api.ts";

// #916, #3773: Kontaktwege, Skonto und IBAN der Kontakte aus sevDesk; alle Werte erfunden
describe.skipIf(!testDatabaseUrl)("sevDesk: Kontaktwege, Skonto und IBAN der Kontakte (Postgres)", () => {
  const TOKEN = "0123456789abcdef0123456789abcdef";
  const IBAN = "DE02120300000000202051";
  let sql: postgres.Sql;
  let sevdesk: typeof import("./sevdesk.ts");

  const way = (contact: string, type: string, value: string, key: string, main = "0") => ({
    id: `${contact}-${value}`,
    objectName: "CommunicationWay",
    contact: { id: contact, objectName: "Contact" },
    type,
    value,
    key: { id: key, objectName: "CommunicationWayKey" },
    main,
  });
  let contacts: Record<string, unknown>[] = [];
  let ways: ReturnType<typeof way>[] = [];
  /** Wie die Wiedergabe einer Sicherung aus einem älteren Skript: nur ?type=EMAIL ist enthalten */
  let onlyEmails = false;

  beforeAll(async () => {
    sql = await setupTestDb();
    sevdesk = await import("./sevdesk.ts");
    const { SevdeskClient } = await import("@haben/import");
    sevdesk.setSevdeskClientFactory(
      (o) =>
        new SevdeskClient({
          ...o,
          minIntervalMs: 0,
          maxRetries: 0,
          sleep: async () => {},
          fetch: sevdeskFakeFetch(({ path, url, list }) => {
            if (path === "/Contact") return list(contacts);
            if (path === "/CommunicationWay" && onlyEmails && url.searchParams.get("type") !== "EMAIL") return json({ message: "Nicht in der Sicherung" }, 410);
            if (path === "/CommunicationWay") return list(ways.filter((w) => w.type === url.searchParams.get("type")));
            return undefined;
          }),
        }),
    );
    await sevdesk.saveSevdeskKey("test-user", TOKEN);
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  /** Ruft ab und gibt die Punkte zu Kontakten zurück */
  async function run() {
    await sevdesk.startSevdeskImport("test-user", { wait: true });
    const latest = (await sevdesk.latestSevdeskImport())!;
    expect(latest.status).toBe("fertig");
    return latest.progress.failed.filter((f) => f.lexofficeId.startsWith("sevdesk/contact")).map((f) => `${f.number}: ${f.message}`);
  }
  const contact = async (name: string) =>
    (await sql`select email, telefon, kommunikation, skonto, iban, payment_term_days, version from contacts where name = ${name}`)[0] as {
      email: string;
      telefon: string;
      kommunikation: { art: string; zweck: string; wert: string }[];
      skonto: unknown;
      iban: string;
      payment_term_days: number | null;
      version: number;
    };
  const short = (c: Awaited<ReturnType<typeof contact>>) => c.kommunikation.map((e) => `${e.art} ${e.zweck} ${e.wert}`);

  it("legt einen Kontakt mit allen Kontaktwegen, Skonto und IBAN an", async () => {
    contacts = [
      {
        id: "71",
        name: "Nordwerk GmbH",
        category: { id: "3" },
        bankAccount: "DE02 1203 0000 0000 2020 51",
        defaultCashbackPercent: "2.5",
        defaultCashbackTime: "10",
      },
    ];
    ways = [
      way("71", "EMAIL", "rechnung@nordwerk.example", "8"),
      way("71", "EMAIL", "info@nordwerk.example", "2", "1"),
      way("71", "PHONE", "+49 40 1234", "2"),
      way("71", "MOBILE", "0151 5678", "4"),
      way("71", "WEB", "www.nordwerk.example", "2"),
    ];
    expect(await run()).toEqual([]);
    const c = await contact("Nordwerk GmbH");
    expect(short(c)).toEqual([
      "email allgemein info@nordwerk.example",
      "email buchhaltung rechnung@nordwerk.example",
      "telefon arbeit +49 40 1234",
      "telefon mobil 0151 5678",
      "webseite allgemein www.nordwerk.example",
    ]);
    expect(c).toMatchObject({
      email: "info@nordwerk.example, rechnung@nordwerk.example",
      telefon: "+49 40 1234",
      iban: IBAN,
      skonto: [{ days: 10, percent: 250 }],
    });
  });

  it("ändert beim erneuten Abruf nichts und holt nichts zurück, was in Haben geändert oder entfernt wurde", async () => {
    const before = await contact("Nordwerk GmbH");
    await run();
    expect(await contact("Nordwerk GmbH")).toEqual(before);

    // Zweck geändert, Mobilnummer entfernt, Telefonnummer korrigiert, IBAN geleert, Skonto wieder „wie in den Einstellungen“
    const edited = before.kommunikation
      .filter((e) => e.zweck !== "mobil")
      .map((e) => (e.zweck === "buchhaltung" ? { ...e, zweck: "mahnungen" } : e.art === "telefon" ? { ...e, wert: "+49 40 9999" } : e));
    await sql`update contacts set kommunikation = ${JSON.stringify(edited)}::text::jsonb, telefon = '+49 40 9999', iban = '', bankverbindungen = '[]', skonto = null where name = 'Nordwerk GmbH'`;
    const own = await contact("Nordwerk GmbH");
    expect(await run()).toEqual([]);
    expect(await contact("Nordwerk GmbH")).toEqual(own);

    // Neu in sevDesk kommt dazu
    ways.push(way("71", "PHONE", "+49 40 5555", "3"));
    await run();
    expect(short(await contact("Nordwerk GmbH"))).toEqual([...short(own), "telefon fax +49 40 5555"]);
  });

  it("ergänzt einen Kontakt aus einem früheren Abruf und sagt, wenn Rechnungen danach an andere Adressen gehen", async () => {
    // Vor #916 kam nur die Haupt-E-Mail als Text an
    await sql`insert into contacts (name, sevdesk_id, email, skonto) values
      ('Altbau KG', '72', 'post@altbau.example', '[]'::jsonb), ('Zweipost OHG', '73', 'eins@zweipost.example', null)`;
    contacts = [
      { id: "72", name: "Altbau KG", category: { id: "3" }, defaultCashbackPercent: "2", defaultCashbackTime: "14" },
      { id: "73", name: "Zweipost OHG", category: { id: "3" } },
    ];
    ways = [
      way("72", "EMAIL", "post@altbau.example", "2", "1"),
      way("72", "EMAIL", "buchhaltung@altbau.example", "8"),
      way("73", "EMAIL", "eins@zweipost.example", "2"),
      way("73", "EMAIL", "zwei@zweipost.example", "7"),
    ];
    const zweck = "Passt das nicht, ändere am Kontakt den Zweck der Adressen.";
    expect(await run()).toEqual([
      `Altbau KG: Rechnungen und Mahnungen gehen an buchhaltung@altbau.example statt an post@altbau.example. ${zweck}`,
      `Zweipost OHG: Rechnungen, Mahnungen und Angebote gehen an eins@zweipost.example, zwei@zweipost.example statt an eins@zweipost.example. ${zweck}`,
    ]);
    // „Kein Skonto“ (leere Liste) bleibt
    expect((await contact("Altbau KG")).skonto).toEqual([]);
    expect(await run()).toEqual([]);
  });

  it("nimmt Rechnungsadressen nur als Allgemein, wenn der Kontakt keine andere gültige Adresse hat", async () => {
    await sql`insert into contacts (name, sevdesk_id, email, kommunikation) values
      ('Eigenpost AG', '78', 'info@eigenpost.example', '[{"art":"email","zweck":"allgemein","wert":"info@eigenpost.example"}]'::jsonb)`;
    contacts = [
      { id: "77", name: "Einpost GmbH", category: { id: "3" } },
      { id: "78", name: "Eigenpost AG", category: { id: "3" } },
      { id: "79", name: "Sammelpost KG", category: { id: "3" } },
    ];
    ways = [
      way("77", "EMAIL", "kein-at.example", "2"),
      way("77", "EMAIL", "rechnung@einpost.example", "8"),
      way("78", "EMAIL", "rechnung@eigenpost.example", "8"),
      way("79", "EMAIL", "a@sammelpost.example; b@sammelpost.example", "2"),
    ];
    const first = await run();
    expect(first).toHaveLength(3);
    expect(short(await contact("Einpost GmbH"))).toEqual(["email allgemein rechnung@einpost.example"]);
    expect(short(await contact("Eigenpost AG"))).toEqual(["email allgemein info@eigenpost.example", "email buchhaltung rechnung@eigenpost.example"]);
    expect(short(await contact("Sammelpost KG"))).toEqual(["email allgemein a@sammelpost.example", "email allgemein b@sammelpost.example"]);
    // Die abgelehnte Adresse steht nur beim ersten Mal da, sonst würde der Schritt nie fertig
    expect(await run()).toEqual([]);
  });

  it("nennt abgelehnte Adressen auch beim Ergänzen eines Kontakts, der schon welche hat", async () => {
    await sql`insert into contacts (name, sevdesk_id, email, kommunikation) values
      ('Bestand GmbH', '82', 'info@bestand.example', '[{"art":"email","zweck":"allgemein","wert":"info@bestand.example"}]'::jsonb)`;
    contacts = [{ id: "82", name: "Bestand GmbH", category: { id: "3" } }];
    ways = [way("82", "EMAIL", "ohne-at.example", "2"), way("82", "PHONE", "030 82", "2")];
    expect((await run())[0]).toContain("ohne-at.example");
    expect(await run()).toEqual([]);
  });

  async function expectSendable(name: string) {
    const { outgoingMailSchema } = await import("../rechnungen/invoice-mail.ts");
    const saved = await contact(name);
    for (const dispatch of ["rechnung", "mahnung", "angebot"] as const) {
      const to = joinEmails(empfaengerFuer(saved.kommunikation as KommunikationEintrag[], dispatch));
      expect(outgoingMailSchema.safeParse({ to, subject: "Betreff", body: "Text" }).success, `${dispatch} an ${to}`).toBe(true);
    }
  }

  // Eine einzige ungültige Adresse in der Empfängerliste lässt den ganzen Versand scheitern
  it.each([
    ["8", "83", "Altfeld KG", "rechnung@altfeld.example"],
    ["2", "84", "Altpost AG", "info@altpost.example"],
  ])("ersetzt ein ungültiges altes E-Mail-Feld durch die Adresse aus sevDesk (Art %s) und nennt es", async (key, id, name, mail) => {
    await sql`insert into contacts (name, sevdesk_id, email) values (${name}, ${id}, 'kein-at.example')`;
    contacts = [{ id, name, category: { id: "3" } }];
    // sevDesk nennt die ungültige Adresse oft selbst noch, aus einem früheren Umzug stammt sie ja
    ways = [way(id, "EMAIL", "kein-at.example", "2"), way(id, "EMAIL", mail, key)];
    const messages = (await run()).join("\n");
    expect(messages.match(/„kein-at\.example“/g)).toHaveLength(1);
    expect(messages).toContain("ungültig, deshalb am Kontakt entfernt");
    const saved = await contact(name);
    expect(short(saved)).toEqual([`email allgemein ${mail}`]);
    expect(saved.email).toBe(mail);
    await expectSendable(name);
    expect(await run()).toEqual([]);
  });

  it.each(["2", "8"])("entfernt die ungültige Adresse auch nach einem Abruf, der nur Telefon ergänzte (Art %s)", async (key) => {
    const [id, name] = [`90${key}`, `Später ${key} GmbH`];
    await sql`insert into contacts (name, sevdesk_id, email) values (${name}, ${id}, 'kein-at.example')`;
    contacts = [{ id, name, category: { id: "3" } }];
    ways = [way(id, "EMAIL", "kein-at.example", key), way(id, "PHONE", "030 90", "2")];
    await run();
    ways = [way(id, "EMAIL", "post@spaeter.example", key), way(id, "PHONE", "030 90", "2")];
    await run();
    expect(short(await contact(name)).sort()).toEqual(["email allgemein post@spaeter.example", "telefon arbeit 030 90"]);
    await expectSendable(name);
  });

  it.each(["2", "8"])("behält aus einem gemischten alten Feld nur die gültige Adresse (Art %s)", async (key) => {
    const [id, name] = [`91${key}`, `Gemischt ${key} GmbH`];
    await sql`insert into contacts (name, sevdesk_id, email) values (${name}, ${id}, 'rechnung@gemischt.example; kaputt.example')`;
    contacts = [{ id, name, category: { id: "3" } }];
    ways = [way(id, "EMAIL", "rechnung@gemischt.example; kaputt.example", key)];
    expect((await run()).join("\n")).toContain("„kaputt.example“: ungültig, deshalb am Kontakt entfernt");
    expect(short(await contact(name))).toEqual(["email allgemein rechnung@gemischt.example"]);
    await expectSendable(name);
    expect(await run()).toEqual([]);
  });

  it("lässt ein ungültiges altes E-Mail-Feld stehen, wenn sevDesk keine gültige Adresse nennt", async () => {
    await sql`insert into contacts (name, sevdesk_id, email) values ('Altrest GmbH', '85', 'kein-at.example')`;
    contacts = [{ id: "85", name: "Altrest GmbH", category: { id: "3" } }];
    ways = [way("85", "PHONE", "030 85", "2")];
    await run();
    expect(short(await contact("Altrest GmbH"))).toEqual(["email allgemein kein-at.example", "telefon arbeit 030 85"]);
  });

  it("sagt auch, wenn nur Mahnungen oder Angebote an andere Adressen gehen", async () => {
    await sql`insert into contacts (name, sevdesk_id, email, kommunikation) values
      ('Mahnweg GmbH', '80', 'x@mahnweg.example, y@mahnweg.example',
        '[{"art":"email","zweck":"e-rechnung","wert":"x@mahnweg.example"},{"art":"email","zweck":"allgemein","wert":"y@mahnweg.example"}]'::jsonb),
      ('Angebotsweg GmbH', '81', 'r@angebotsweg.example', '[]'::jsonb)`;
    contacts = [
      { id: "80", name: "Mahnweg GmbH", category: { id: "3" } },
      { id: "81", name: "Angebotsweg GmbH", category: { id: "3" } },
    ];
    ways = [way("80", "EMAIL", "z@mahnweg.example", "8"), way("81", "EMAIL", "r@angebotsweg.example", "8"), way("81", "EMAIL", "n@angebotsweg.example", "7")];
    expect(await run()).toEqual([
      expect.stringContaining("Mahnweg GmbH: Mahnungen gehen an z@mahnweg.example statt an y@mahnweg.example."),
      expect.stringContaining("Angebotsweg GmbH: Angebote gehen an n@angebotsweg.example statt an r@angebotsweg.example."),
    ]);
  });

  it("nennt, was nicht passt, bis das Feld in Haben gefüllt ist; Skonto gilt nur für Kunden", async () => {
    contacts = [
      {
        id: "74",
        name: "Papier Nord",
        category: { id: "2" },
        bankAccount: "DE03 1203 0000 0000 2020 51",
        defaultCashbackPercent: "3",
        defaultCashbackTime: "7",
      },
    ];
    ways = [way("74", "EMAIL", "kein-at.example", "2"), way("74", "PHONE", "030 11", "2")];
    const [message, ...rest] = await run();
    expect(rest).toEqual([]);
    expect(message).toContain("IBAN „DE03 1203 0000 0000 2020 51“ stimmt nicht");
    expect(message).not.toContain("Skonto");
    expect(message).toContain("E-Mail-Adresse „kein-at.example“: Keine gültige E-Mail-Adresse");
    expect(await contact("Papier Nord")).toMatchObject({ iban: "", skonto: null, email: "", telefon: "030 11" });
    await sql`update contacts set iban = ${IBAN}, bankverbindungen = '[]' where name = 'Papier Nord'`;
    expect((await run())[0]).not.toContain("IBAN");
  });

  it("übernimmt kein Skonto, dessen Frist länger ist als das eigene Zahlungsziel des Kunden (#2585)", async () => {
    await sql`insert into contacts (name, sevdesk_id, payment_term_days) values ('Kurzziel GmbH', '2585', 10), ('Langziel GmbH', '2586', 14)`;
    const cashback = { category: { id: "3" }, defaultCashbackPercent: "2", defaultCashbackTime: "14" };
    contacts = [
      { id: "2585", name: "Kurzziel GmbH", ...cashback },
      { id: "2586", name: "Langziel GmbH", ...cashback },
    ];
    ways = [];
    const messages = await run();
    expect((await contact("Kurzziel GmbH")).skonto).toBeNull();
    expect((await contact("Langziel GmbH")).skonto).toEqual([{ days: 14, percent: 200 }]);
    expect(messages).toEqual([expect.stringContaining("Skonto nur im Archiv: Die Skontofrist von 14 Tagen ist länger als das Zahlungsziel von 10 Tagen")]);
    // Mit längerem Ziel holt der nächste Abruf es nach
    await sql`update contacts set payment_term_days = 30 where name = 'Kurzziel GmbH'`;
    expect(await run()).toEqual([]);
    expect((await contact("Kurzziel GmbH")).skonto).toEqual([{ days: 14, percent: 200 }]);
  });

  const mitZiel = (id: string, name: string, ziel: string | null, mehr: object = {}) => ({ id, name, category: { id: "3" }, defaultTimeToPay: ziel, ...mehr });
  const skonto14 = { defaultCashbackPercent: "2", defaultCashbackTime: "14" };

  it("übernimmt das Zahlungsziel nur in ein leeres Feld, auch 0, und prüft das Skonto daran (#2585)", async () => {
    await sql`insert into contacts (name, sevdesk_id, payment_term_days) values ('Eigenziel GmbH', '2602', 7)`;
    contacts = [
      mitZiel("2600", "Neuziel GmbH", "30", skonto14),
      mitZiel("2601", "Sofort GmbH", "0"),
      mitZiel("2602", "Eigenziel GmbH", "30"),
      mitZiel("2603", "Ohneziel GmbH", null),
      mitZiel("2604", "Zehnziel GmbH", "10", skonto14),
    ];
    ways = [];
    const messages = await run();
    expect(await contact("Neuziel GmbH")).toMatchObject({ payment_term_days: 30, skonto: [{ days: 14, percent: 200 }] });
    expect((await contact("Sofort GmbH")).payment_term_days).toBe(0);
    expect((await contact("Eigenziel GmbH")).payment_term_days).toBe(7);
    expect((await contact("Ohneziel GmbH")).payment_term_days).toBeNull();
    // Das Skonto misst sich am Ziel, das mit demselben Abruf kommt
    expect(await contact("Zehnziel GmbH")).toMatchObject({ payment_term_days: 10, skonto: null });
    expect(messages).toEqual([expect.stringContaining("Zehnziel GmbH: Kontakt übernommen, ohne: Skonto nur im Archiv")]);

    // In Haben geleert bleibt leer
    await sql`update contacts set payment_term_days = null where name = 'Neuziel GmbH'`;
    await run();
    expect((await contact("Neuziel GmbH")).payment_term_days).toBeNull();
  });

  it("nennt ein Zahlungsziel, das Haben nicht annimmt oder das kürzer ist als das Skonto am Kontakt, bis eins dasteht (#2585)", async () => {
    await sql`insert into contacts (name, sevdesk_id, skonto) values ('Altskonto GmbH', '2611', '[{"days":14,"percent":200}]'::jsonb)`;
    contacts = [
      mitZiel("2610", "Langfrist GmbH", "150"),
      mitZiel("2611", "Altskonto GmbH", "10"),
      // Gilt in Haben nur für Rechnungen an Kunden: beim Lieferanten ohne Punkt im Archiv
      mitZiel("2612", "Lieferziel GmbH", "30", { category: { id: "2" } }),
      mitZiel("2613", "Lieferfrist GmbH", "150", { category: { id: "2" } }),
    ];
    expect(await run()).toEqual([
      "Langfrist GmbH: Kontakt übernommen, ohne: Zahlungsziel 150 Tage: Haben nimmt ganze Tage von 0 bis 120, nur im Archiv",
      "Altskonto GmbH: Kontakt übernommen, ohne: Zahlungsziel nur im Archiv: Die Skontofrist von 14 Tagen ist länger als das Zahlungsziel von 10 Tagen",
    ]);
    for (const { name } of contacts) expect((await contact(name as string)).payment_term_days).toBeNull();
    await sql`update contacts set payment_term_days = 30 where sevdesk_id in ('2610', '2611')`;
    expect(await run()).toEqual([]);
  });

  it("nennt ein in Haben geleertes Skonto nicht, wenn das Zahlungsziel aus sevDesk kürzer ist (#2585)", async () => {
    // Stand vor #2585: Skonto übernommen, Zahlungsziel nicht; danach das Skonto in Haben auf „wie in den Einstellungen“ gestellt
    await sql`insert into contacts (name, sevdesk_id, skonto) values ('Leerskonto GmbH', '2620', '[{"days":14,"percent":200}]'::jsonb)`;
    await sql`update contacts set skonto = null where sevdesk_id = '2620'`;
    contacts = [mitZiel("2620", "Leerskonto GmbH", "10", skonto14)];
    ways = [];
    const messages = await run();
    expect(await contact("Leerskonto GmbH")).toMatchObject({ payment_term_days: 10, skonto: null });
    expect(messages).toEqual([]);
  });

  it("nimmt höchstens fünf Einträge je Art und nennt die übrigen", async () => {
    contacts = [{ id: "75", name: "Vielpost AG", category: { id: "3" } }];
    ways = [1, 2, 3, 4, 5, 6].map((n) => way("75", "PHONE", `030 ${n}`, "2"));
    expect(await run()).toEqual(["Vielpost AG: Kontakt übernommen, ohne: Telefonnummer „030 6“: höchstens 5 je Kontakt"]);
    expect((await contact("Vielpost AG")).kommunikation).toHaveLength(5);
  });

  it("läuft mit einer älteren Sicherung ohne Telefonnummern und Webseiten durch und verlangt eine neue", async () => {
    contacts = [{ id: "76", name: "Altsicherung GmbH", category: { id: "3" } }];
    ways = [way("76", "EMAIL", "post@altsicherung.example", "2", "1"), way("76", "PHONE", "030 7", "2")];
    onlyEmails = true;
    expect(await run()).toEqual([]);
    const failed = (await sevdesk.latestSevdeskImport())!.progress.failed.filter((f) => f.lexofficeId === "sevdesk/communicationway");
    expect(failed.map((f) => f.message)).toEqual([expect.stringContaining("Der Sicherung fehlen Telefonnummern und Webseiten.")]);
    expect(await contact("Altsicherung GmbH")).toMatchObject({ email: "post@altsicherung.example", telefon: "" });
    onlyEmails = false;
    await run();
    expect((await contact("Altsicherung GmbH")).telefon).toBe("030 7");
  });
});
