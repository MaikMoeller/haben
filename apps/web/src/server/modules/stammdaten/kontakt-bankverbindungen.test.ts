import type { KontaktBankverbindung } from "@haben/core";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

const HAUSBANK = "DE89370400440532013000";
const ZWEITE = "DE02120300000000202051";
const DRITTE = "DE02100100100006820101";

const eintrag = (iban: string, rest: Partial<KontaktBankverbindung> = {}): KontaktBankverbindung => ({
  iban,
  bic: "",
  kontoinhaber: "",
  bezeichnung: "",
  bevorzugt: false,
  aktiv: true,
  ...rest,
});

describe.skipIf(!testDatabaseUrl)("Bankverbindungen am Kontakt (Postgres, #915)", () => {
  let stammdaten: typeof import("./index.ts");
  let sql: postgres.Sql;
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    stammdaten = await import("./index.ts");
  }, 60_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate sepa_transfer_items, sepa_transfers, bank_accounts, documents, contact_versions, contacts, audit_log cascade`;
  });

  const eingabe = (iban: string) => ({
    kundennummer: "",
    name: "Netzwerk Hosting GmbH",
    strasse: "",
    plz: "",
    ort: "",
    land: "DE",
    email: "",
    ustId: "",
    iban,
    leitwegId: "",
    defaultFormat: null,
    isCustomer: false,
    isSupplier: true,
  });
  const anlegen = (iban = HAUSBANK) => stammdaten.createContact(actor, eingabe(iban));
  const laden = async (id: string) => (await stammdaten.getContact(id))!.contact;
  const setzen = async (id: string, liste: KontaktBankverbindung[]) =>
    stammdaten.setKontaktBankverbindungen(actor, { id, version: (await laden(id)).version, bankverbindungen: liste });

  /** Eine in Haben erzeugte SEPA-Überweisung für einen Beleg des Kontakts */
  const ueberweisung = (contactId: string, iban: string) =>
    sql.begin(async (tx) => {
      await tx`select set_config('haben.actor', ${actor}, true)`;
      const [beleg] = await tx`insert into documents (supplier_contact_id, filename, mime_type, sha256, size)
        values (${contactId}, 'a.pdf', 'application/pdf', ${"a".repeat(64)}, 1) returning id`;
      const [konto] = await tx`insert into bank_accounts (name, iban) values ('Geschäftskonto', 'DE75512108001245126199') returning id`;
      const [datei] = await tx`insert into sepa_transfers (bank_account_id, message_id, execution_date, number_of_transactions, control_sum, xml)
        values (${konto!.id}, 'HABEN-1', '2026-09-17', 1, 100, '<x/>') returning id`;
      await tx`insert into sepa_transfer_items (transfer_id, document_id, end_to_end_id, amount, skonto, creditor_name, creditor_iban, remittance)
        values (${datei!.id}, ${beleg!.id}, 'HABEN-2', 100, 0, 'Netzwerk Hosting GmbH', ${iban}, 'RE-1')`;
    });

  /** Stand aus der Zeit, als Haben die IBAN noch so speicherte, wie jemand sie eingab */
  const mitLeerzeichen = (id: string) =>
    sql.begin(async (tx) => {
      const roh = "DE89 3704 0044 0532 0130 00";
      await tx`select set_config('haben.actor', ${actor}, true)`;
      await tx`update contacts set iban = ${roh}, bankverbindungen = ${JSON.stringify([eintrag(roh, { bevorzugt: true })])}::text::jsonb where id = ${id}`;
    });

  it("die IBAN eines neuen Kontakts wird seine bevorzugte Bankverbindung, ohne IBAN bleibt die Liste leer", async () => {
    expect((await anlegen("DE89 3704 0044 0532 0130 00")).bankverbindungen).toEqual([eintrag(HAUSBANK, { bevorzugt: true })]);
    expect((await anlegen("")).bankverbindungen).toEqual([]);
  });

  it("mehrere anlegen, eine andere bevorzugen: das Feld iban folgt, die Version steigt, das Änderungsprotokoll nennt beides", async () => {
    const { id, version } = await anlegen();
    await setzen(id, [
      eintrag(HAUSBANK, { bevorzugt: true }),
      eintrag(ZWEITE, { bezeichnung: "Gutschriften", bic: "BYLADEM1001", kontoinhaber: "Netzwerk GmbH" }),
    ]);
    expect((await laden(id)).iban).toBe(HAUSBANK);
    await setzen(id, [eintrag(HAUSBANK), eintrag(ZWEITE, { bezeichnung: "Gutschriften", bevorzugt: true })]);
    expect(await laden(id)).toMatchObject({ iban: ZWEITE, version: version + 2 });
    const [zeile] = await sql`select actor, old_value ->> 'iban' as alt, new_value ->> 'iban' as neu, new_value -> 'bankverbindungen' as liste
      from audit_log where table_name = 'contacts' order by id desc limit 1`;
    expect(zeile).toMatchObject({ actor, alt: HAUSBANK, neu: ZWEITE });
    expect(zeile!.liste).toHaveLength(2);
  });

  it("lehnt ab, was nicht eindeutig sagt, wohin das Geld geht", async () => {
    const { id } = await anlegen();
    await expect(setzen(id, [eintrag(HAUSBANK), eintrag(ZWEITE)])).rejects.toThrow(/Genau eine/);
    await expect(setzen(id, [eintrag(HAUSBANK, { bevorzugt: true }), eintrag(ZWEITE, { bevorzugt: true })])).rejects.toThrow(/Genau eine/);
    await expect(setzen(id, [eintrag(HAUSBANK, { bevorzugt: true }), eintrag(HAUSBANK)])).rejects.toThrow(/doppelt/);
    await expect(setzen(id, [eintrag("DE89370400440532013001", { bevorzugt: true })])).rejects.toThrow(/IBAN/);
    await expect(setzen(id, [eintrag(HAUSBANK, { bevorzugt: true, bic: "KURZ" })])).rejects.toThrow(/BIC/);
    expect((await laden(id)).bankverbindungen).toEqual([eintrag(HAUSBANK, { bevorzugt: true })]);
  });

  it("die Datenbank selbst lässt iban und bevorzugte Bankverbindung nicht auseinanderlaufen", async () => {
    const { id } = await anlegen();
    const direkt = (anweisung: string) =>
      sql.begin(async (tx) => {
        await tx`select set_config('haben.actor', ${actor}, true)`;
        await tx.unsafe(anweisung, [id]);
      });
    await expect(direkt(`update contacts set iban = '${ZWEITE}' where id = $1`)).rejects.toThrow(/contacts_bankverbindungen/);
    await expect(direkt(`update contacts set bankverbindungen = jsonb_set(bankverbindungen, '{0,iban}', '"${ZWEITE}"') where id = $1`)).rejects.toThrow(
      /contacts_bankverbindungen/,
    );
  });

  it("speichert nicht über einen Stand hinweg, den die Person nicht gesehen hat", async () => {
    const { id, version } = await anlegen();
    await setzen(id, [eintrag(ZWEITE, { bevorzugt: true })]);
    await expect(stammdaten.setKontaktBankverbindungen(actor, { id, version, bankverbindungen: [eintrag(HAUSBANK, { bevorzugt: true })] })).rejects.toThrow(
      /zwischenzeitlich geändert/,
    );
    expect((await laden(id)).iban).toBe(ZWEITE);
  });

  it("löschen geht, solange keine SEPA-Überweisung dorthin ging, danach nur deaktivieren", async () => {
    const { id } = await anlegen();
    await setzen(id, [eintrag(HAUSBANK, { bevorzugt: true }), eintrag(ZWEITE), eintrag(DRITTE)]);
    await ueberweisung(id, ZWEITE);
    await setzen(id, [eintrag(HAUSBANK, { bevorzugt: true }), eintrag(ZWEITE)]);
    await expect(setzen(id, [eintrag(HAUSBANK, { bevorzugt: true })])).rejects.toThrow(/ging schon eine Überweisung.*deaktivieren/);
    await setzen(id, [eintrag(HAUSBANK, { bevorzugt: true }), eintrag(ZWEITE, { aktiv: false })]);
    expect(await stammdaten.gesperrteBankverbindungen(id)).toEqual([ZWEITE]);
  });

  describe("Speichern des Kontakts", () => {
    it("ohne Angabe zur IBAN bleiben alle Bankverbindungen", async () => {
      const { id } = await anlegen();
      const liste = [eintrag(HAUSBANK, { bevorzugt: true }), eintrag(ZWEITE)];
      await setzen(id, liste);
      const { iban: _iban, ...ohne } = eingabe("");
      expect(await stammdaten.updateContact(actor, id, { ...ohne, ort: "Berlin" })).toMatchObject({ iban: HAUSBANK, bankverbindungen: liste, ort: "Berlin" });
    });

    it("eine andere IBAN ersetzt die bevorzugte; ging dorthin schon eine Überweisung, bleibt die bisherige deaktiviert stehen", async () => {
      const { id } = await anlegen();
      expect(await stammdaten.updateContact(actor, id, eingabe(DRITTE))).toMatchObject({
        iban: DRITTE,
        bankverbindungen: [eintrag(DRITTE, { bevorzugt: true })],
      });
      await ueberweisung(id, DRITTE);
      expect((await stammdaten.updateContact(actor, id, eingabe(ZWEITE))).bankverbindungen).toEqual([
        eintrag(DRITTE, { aktiv: false }),
        eintrag(ZWEITE, { bevorzugt: true }),
      ]);
    });

    it("eine geleerte IBAN neben weiteren lehnt Haben ab: Wohin überwiesen wird, entscheidet ein Mensch", async () => {
      const { id } = await anlegen();
      await setzen(id, [eintrag(HAUSBANK, { bevorzugt: true }), eintrag(ZWEITE)]);
      await expect(stammdaten.updateContact(actor, id, eingabe(""))).rejects.toThrow(/weitere Bankverbindungen/);
      expect((await laden(id)).iban).toBe(HAUSBANK);
    });

    it("iban und Liste zusammen müssen dieselbe bevorzugte nennen; sonst ginge eine davon still verloren", async () => {
      const { id } = await anlegen();
      const liste = [eintrag(HAUSBANK), eintrag(ZWEITE, { bevorzugt: true })];
      const beides = (iban: string) => stammdaten.updateContact(actor, id, { ...eingabe(iban), bankverbindungen: liste });
      await expect(beides(HAUSBANK)).rejects.toThrow(/verschiedene bevorzugte IBANs/);
      expect((await laden(id)).iban).toBe(HAUSBANK);
      expect(await beides(ZWEITE)).toMatchObject({ iban: ZWEITE, bankverbindungen: liste });
      // Leer sagt nichts, etwa die Vorgabe der API
      expect(await beides("")).toMatchObject({ iban: ZWEITE, bankverbindungen: liste });
    });

    it("eine deaktivierte kommt über das Feld iban nicht zurück", async () => {
      const { id } = await anlegen();
      await setzen(id, [eintrag(HAUSBANK, { bevorzugt: true }), eintrag(ZWEITE, { aktiv: false })]);
      await expect(stammdaten.updateContact(actor, id, eingabe(ZWEITE))).rejects.toThrow(/deaktiviert/);
      expect((await laden(id)).iban).toBe(HAUSBANK);
    });

    it("eine früher mit Leerzeichen gespeicherte IBAN gilt beim Ändern als dieselbe, auch nach einer Überweisung", async () => {
      const { id } = await anlegen();
      await mitLeerzeichen(id);
      await ueberweisung(id, HAUSBANK);
      const benannt = [eintrag(HAUSBANK, { bevorzugt: true, bezeichnung: "Hausbank" })];
      await setzen(id, benannt);
      expect(await laden(id)).toMatchObject({ iban: HAUSBANK, bankverbindungen: benannt });
    });

    it("eine früher mit Leerzeichen gespeicherte IBAN steht nach dem Ersetzen nicht doppelt da und kommt deaktiviert nicht still zurück", async () => {
      const { id } = await anlegen();
      await mitLeerzeichen(id);
      await ueberweisung(id, HAUSBANK);
      await stammdaten.updateContact(actor, id, eingabe(ZWEITE));
      expect((await laden(id)).bankverbindungen).toEqual([eintrag(HAUSBANK, { aktiv: false }), eintrag(ZWEITE, { bevorzugt: true })]);
      await expect(stammdaten.updateContact(actor, id, eingabe(HAUSBANK))).rejects.toThrow(/deaktiviert/);
    });
  });

  it("zwei gleichzeitig: Die zweite Person sieht die Änderung der ersten, keine IBAN geht verloren", async () => {
    const { id, version } = await anlegen();
    const { withActor } = await import("../../db/actor.ts");
    const speichern = (iban: string) =>
      withActor(actor, async (tx) => {
        await stammdaten.addKontaktBankverbindung(tx, { id, version }, { iban, bic: "", kontoinhaber: "", bezeichnung: "", bevorzugt: false });
        await new Promise((fertig) => setTimeout(fertig, 300));
      });
    const ergebnisse = await Promise.allSettled([speichern(ZWEITE), speichern(DRITTE)]);
    expect(ergebnisse.map((e) => e.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect((await laden(id)).bankverbindungen).toHaveLength(2);
  });

  it("höchstens zehn je Kontakt", async () => {
    // Prüfziffern nach ISO 13616: D = 13, E = 14, dann 00
    const iban = (nr: number) => {
      const bban = `500105170000${String(nr).padStart(6, "0")}`;
      return `DE${String(98n - (BigInt(`${bban}131400`) % 97n)).padStart(2, "0")}${bban}`;
    };
    const liste = Array.from({ length: 11 }, (_, i) => eintrag(iban(i + 1), { bevorzugt: i === 0 }));
    const { id } = await anlegen("");
    await setzen(id, liste.slice(0, 10));
    await expect(setzen(id, liste)).rejects.toThrow("Höchstens 10 Bankverbindungen");
  });

  it("meldet die Änderung an Webhooks", async () => {
    const [mcp, webhooks] = await Promise.all([import("../mcp/index.ts"), import("../webhooks/index.ts")]);
    webhooks.setAnstossenForTests(false);
    await leeren(sql)`truncate webhook_deliveries, webhooks, "user" cascade`;
    await sql`insert into "user" (id, name, email, role) values (${actor}, 'Inhaber', 'inhaber@example.com', 'inhaber')`;
    await mcp.setMcpEnabled(actor, true);
    await webhooks.createWebhook(actor, { url: "http://127.0.0.1:9/x", events: ["kontakt.geaendert"] });
    const { id } = await anlegen();
    await setzen(id, [eintrag(HAUSBANK, { bevorzugt: true }), eintrag(ZWEITE)]);
    expect(await sql`select 1 from webhook_deliveries`).toHaveLength(1);
  });

  it("die Suche nach den letzten Ziffern findet auch eine weitere IBAN", async () => {
    const { id } = await anlegen();
    await setzen(id, [eintrag(HAUSBANK, { bevorzugt: true }), eintrag(ZWEITE)]);
    expect((await stammdaten.listContacts(false, undefined, "202051")).map((c) => c.id)).toEqual([id]);
  });
});
