import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { sperrtest } from "../../testdaten/test-banksperren.ts";
import {
  ACCOUNT_IBAN,
  bookedEInvoice,
  candidate,
  contactInput,
  einvoice,
  grundstand,
  KONTAKT_IBAN,
  RECHNUNG_IBAN,
  stand,
  transfer,
} from "../belege/test-iban-beleg.ts";

const ENTFALLEN = "Die am Beleg gewählte Bankverbindung gilt nicht mehr, es gilt die bevorzugte des Kontakts";

/* Bankverbindungen des Kontakts am Beleg (#915): „Im Kontakt speichern“ und mehrere zur Wahl; die Entscheidung bei einer Abweichung: iban-entscheidung.test.ts */
describe.skipIf(!testDatabaseUrl)("Bankverbindungen des Kontakts am Beleg (Postgres, #915)", () => {
  let bank: typeof import("./index.ts");
  let contacts: typeof import("../stammdaten/contacts.ts");
  let documents: typeof import("../belege/documents.ts");
  let setKontaktBankverbindungen: typeof import("../stammdaten/index.ts").setKontaktBankverbindungen;
  let sql: postgres.Sql;
  const actor = "test-user";
  const now = new Date("2026-09-16T08:00:00Z");

  beforeAll(async () => {
    sql = await setupTestDb();
    bank = await import("./index.ts");
    contacts = await import("../stammdaten/contacts.ts");
    documents = await import("../belege/documents.ts");
    ({ setKontaktBankverbindungen } = await import("../stammdaten/index.ts"));
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(() => grundstand(sql));

  describe("Im Kontakt speichern", () => {
    const alsWeitere = { iban: RECHNUNG_IBAN, bezeichnung: "Neue Bank" };
    const kontaktBank = async (id: string) => (await sql`select iban, bankverbindungen from contacts where id = ${id}`)[0];

    it("neu: Die IBAN wird die bevorzugte des Kontakts, der Beleg ist ohne Entscheidung nicht mehr gesperrt", async () => {
      const contact = await contacts.createContact(actor, contactInput(""));
      const id = await bookedEInvoice(contact.id);
      await bank.saveDocumentIban(actor, id, await stand(contact.id), alsWeitere);
      expect(await kontaktBank(contact.id)).toMatchObject({ iban: RECHNUNG_IBAN, bankverbindungen: [{ iban: RECHNUNG_IBAN, bevorzugt: true, aktiv: true }] });
      // Der Kontakt hat eine neue Version; der Beleg vergleicht jetzt gleiche IBANs
      expect((await sql`select 1 from contact_versions where contact_id = ${contact.id}`).length).toBeGreaterThan(1);
      expect(await bank.documentIbanCheck(id)).toEqual({ art: "gleich", rechnungsIban: RECHNUNG_IBAN });
      expect(await candidate(id)).toMatchObject({ iban: RECHNUNG_IBAN, ibanSource: "kontakt", problem: null, warning: null });
      expect(await sql`select 1 from document_iban_decisions`).toHaveLength(0);
    });

    it("abweichend, als weitere: Der Beleg geht an die IBAN der E-Rechnung, die bevorzugte bleibt", async () => {
      const contact = await contacts.createContact(actor, contactInput(KONTAKT_IBAN));
      const id = await bookedEInvoice(contact.id);
      await bank.saveDocumentIban(actor, id, await stand(contact.id), alsWeitere);
      expect(await kontaktBank(contact.id)).toMatchObject({
        iban: KONTAKT_IBAN,
        bankverbindungen: [
          { iban: KONTAKT_IBAN, bevorzugt: true },
          { iban: RECHNUNG_IBAN, bezeichnung: "Neue Bank", bevorzugt: false },
        ],
      });
      expect(await candidate(id)).toMatchObject({ iban: RECHNUNG_IBAN, problem: null, ibanDecisionNeeded: false });
      const { id: transferId } = await transfer(id);
      expect((await bank.sepaTransferFile(transferId))?.xml).toContain(`<IBAN>${RECHNUNG_IBAN}</IBAN>`);
    });

    it("abweichend, als bevorzugte: Sie steht danach in iban, die bisherige bleibt als weitere bekannt", async () => {
      const contact = await contacts.createContact(actor, contactInput(KONTAKT_IBAN));
      const id = await bookedEInvoice(contact.id);
      await bank.saveDocumentIban(actor, id, await stand(contact.id), { ...alsWeitere, bevorzugt: true });
      expect(await kontaktBank(contact.id)).toMatchObject({
        iban: RECHNUNG_IBAN,
        bankverbindungen: [
          { iban: KONTAKT_IBAN, bevorzugt: false, aktiv: true },
          { iban: RECHNUNG_IBAN, bevorzugt: true },
        ],
      });
    });

    it("nach einer überholten Entscheidung an diesem Beleg gespeichert: Er geht dorthin, wie der Dialog es sagt", async () => {
      const contact = await contacts.createContact(actor, contactInput(KONTAKT_IBAN));
      const id = await bookedEInvoice(contact.id);
      await bank.decideDocumentIban(actor, id, { wahl: "kontakt", kontaktIban: KONTAKT_IBAN, rechnungsIban: RECHNUNG_IBAN });
      const andere = { iban: "DE44500105175407324931", bevorzugt: true };
      await setKontaktBankverbindungen(actor, { ...(await stand(contact.id)), bankverbindungen: [andere, { iban: KONTAKT_IBAN, aktiv: false }] });
      expect(await bank.documentIbanCheck(id)).toMatchObject({ art: "abweichend", entscheidung: null });
      await bank.saveDocumentIban(actor, id, await stand(contact.id), alsWeitere);
      expect(await candidate(id)).toMatchObject({ iban: RECHNUNG_IBAN, warning: "Am Beleg entschieden: Neue Bank" });
      expect(await bank.documentIbanCheck(id)).toEqual({ art: "gleich", rechnungsIban: RECHNUNG_IBAN });
    });

    it("nur die IBAN, die auf der E-Rechnung steht, und nur solange der Kontakt sie nicht kennt", async () => {
      const contact = await contacts.createContact(actor, contactInput(KONTAKT_IBAN));
      const id = await bookedEInvoice(contact.id);
      await expect(bank.saveDocumentIban(actor, id, await stand(contact.id), { iban: "DE44500105175407324931" })).rejects.toThrow(
        "Die IBANs haben sich geändert",
      );
      await contacts.updateContact(actor, contact.id, contactInput(RECHNUNG_IBAN));
      await expect(bank.saveDocumentIban(actor, id, await stand(contact.id), alsWeitere)).rejects.toThrow("Die IBANs haben sich geändert");
      expect(await kontaktBank(contact.id)).toMatchObject({ iban: RECHNUNG_IBAN, bankverbindungen: [{ iban: RECHNUNG_IBAN }] });
    });

    it("nicht in einen anderen Kontakt, wenn der Lieferant am Beleg inzwischen gewechselt hat", async () => {
      const gesehen = await contacts.createContact(actor, contactInput(KONTAKT_IBAN));
      const neu = await contacts.createContact(actor, { ...contactInput(""), name: "Ganz Andere GmbH" });
      const { id } = await documents.uploadDocument(actor, { bytes: einvoice(), filename: "RE-2026-0815.xml" });
      await sql`update documents set supplier_contact_id = ${neu.id} where id = ${id}`;
      await expect(bank.saveDocumentIban(actor, id, await stand(gesehen.id), alsWeitere)).rejects.toThrow("Der Lieferant am Beleg hat sich geändert");
      expect(await kontaktBank(neu.id)).toMatchObject({ iban: "", bankverbindungen: [] });
      await documents.deleteDocument(actor, id);
    });

    it("danach deaktiviert, geht nichts mehr dorthin, auch nicht mit der früheren Bestätigung nur für den Beleg", async () => {
      for (const iban of ["", KONTAKT_IBAN]) {
        const contact = await contacts.createContact(actor, contactInput(iban));
        const id = await bookedEInvoice(contact.id);
        const bestaetigen = () => bank.decideDocumentIban(actor, id, { wahl: "e-rechnung", kontaktIban: iban || null, rechnungsIban: RECHNUNG_IBAN });
        await bestaetigen();
        await bank.saveDocumentIban(actor, id, await stand(contact.id), alsWeitere);
        const { version, bankverbindungen } = (await contacts.getContact(contact.id))!.contact;
        await setKontaktBankverbindungen(actor, {
          id: contact.id,
          version,
          bankverbindungen: bankverbindungen.map((b) => (b.iban === RECHNUNG_IBAN ? { ...b, bevorzugt: false, aktiv: false } : b)),
        });
        expect(await candidate(id)).toMatchObject({ iban: null, ibanDecisionNeeded: true });
        // Und lässt sich am Beleg allein nicht wieder freigeben
        await expect(bestaetigen()).rejects.toThrow("im Kontakt deaktiviert");
        await leeren(sql)`truncate document_iban_decisions, journal_lines, journal_entries, document_amounts, documents cascade`;
      }
    });

    it("behalten heißt behalten: Kommt die abgelehnte IBAN über einen anderen Beleg in den Kontakt, geht dieser weiter an die bevorzugte", async () => {
      const contact = await contacts.createContact(actor, contactInput(KONTAKT_IBAN));
      const id = await bookedEInvoice(contact.id);
      await bank.decideDocumentIban(actor, id, { wahl: "kontakt", kontaktIban: KONTAKT_IBAN, rechnungsIban: RECHNUNG_IBAN });
      const andere = new TextEncoder().encode(new TextDecoder().decode(einvoice()).replaceAll("RE-2026/0815", "RE-2026/0816"));
      const { id: zweiter } = await documents.uploadDocument(actor, { bytes: andere, filename: "RE-2026-0816.xml" });
      await sql`update documents set supplier_contact_id = ${contact.id} where id = ${zweiter}`;
      await bank.saveDocumentIban(actor, zweiter, await stand(contact.id), alsWeitere);
      expect(await candidate(id)).toMatchObject({ iban: KONTAKT_IBAN, problem: null, warning: "Am Beleg entschieden: IBAN des Kontakts" });
      expect(await bank.documentIbanCheck(id)).toMatchObject({ art: "gleich", dagegen: { iban: KONTAKT_IBAN } });
      const { id: transferId } = await transfer(id);
      const xml = (await bank.sepaTransferFile(transferId))!.xml;
      expect(xml).toContain(`<IBAN>${KONTAKT_IBAN}</IBAN>`);
      expect(xml).not.toContain(`<IBAN>${RECHNUNG_IBAN}</IBAN>`);
    });

    it("ein offen gebliebener Dialog schaltet eine inzwischen deaktivierte IBAN nicht wieder ein", async () => {
      const contact = await contacts.createContact(actor, contactInput(KONTAKT_IBAN));
      const id = await bookedEInvoice(contact.id);
      const gesehen = await stand(contact.id);
      await bank.saveDocumentIban(actor, id, gesehen, alsWeitere);
      await contacts.updateContact(actor, contact.id, {
        ...contactInput(""),
        bankverbindungen: [
          { iban: KONTAKT_IBAN, bevorzugt: true },
          { iban: RECHNUNG_IBAN, aktiv: false },
        ],
      });
      await expect(bank.saveDocumentIban(actor, id, gesehen, alsWeitere)).rejects.toThrow("Der Kontakt wurde zwischenzeitlich geändert");
      expect(await candidate(id)).toMatchObject({ iban: null });
    });

    it("auch, während jemand den Kontakt ändert (#4049)", async () => {
      const contact = await contacts.createContact(actor, contactInput(""));
      const id = await bookedEInvoice(contact.id);
      const gesehen = await stand(contact.id);
      const { gleichzeitig, protokoll } = sperrtest(sql);
      const fehler = await gleichzeitig(
        protokoll,
        () => bank.saveDocumentIban(actor, id, gesehen, alsWeitere),
        () => contacts.updateContact(actor, contact.id, { ...contactInput(RECHNUNG_IBAN), ort: "Hamburg" }),
      );
      expect(fehler).toEqual([]);
      expect(await sql`select iban, ort from contacts where id = ${contact.id}`).toEqual([{ iban: RECHNUNG_IBAN, ort: "Hamburg" }]);
    }, 30_000);

    it("ohne Kontakt am Beleg geht es nicht", async () => {
      const id = await bookedEInvoice(null);
      const contact = await contacts.createContact(actor, contactInput(""));
      await expect(bank.saveDocumentIban(actor, id, await stand(contact.id), alsWeitere)).rejects.toThrow("Am Beleg hängt kein Kontakt");
    });

    it("schon vor dem Buchen, weil es nur den Kontakt ändert", async () => {
      const contact = await contacts.createContact(actor, contactInput(KONTAKT_IBAN));
      const { id } = await documents.uploadDocument(actor, { bytes: einvoice(), filename: "RE-2026-0815.xml" });
      await sql`update documents set supplier_contact_id = ${contact.id} where id = ${id}`;
      await bank.saveDocumentIban(actor, id, await stand(contact.id), alsWeitere);
      expect(await bank.documentIbanCheck(id)).toEqual({ art: "gleich", rechnungsIban: RECHNUNG_IBAN });
      await documents.deleteDocument(actor, id);
    });

    it("eine deaktivierte Bankverbindung ist nicht bekannt und gilt erst nach „Im Kontakt speichern“ wieder", async () => {
      const contact = await contacts.createContact(actor, {
        ...contactInput(""),
        bankverbindungen: [
          { iban: KONTAKT_IBAN, bevorzugt: true },
          { iban: RECHNUNG_IBAN, bezeichnung: "Altes Konto", aktiv: false },
        ],
      });
      const id = await bookedEInvoice(contact.id);
      expect(await candidate(id)).toMatchObject({ iban: null, ibanDecisionNeeded: true });
      expect((await bank.lieferantBank(id))?.bankverbindungen).toHaveLength(2);
      await bank.saveDocumentIban(actor, id, await stand(contact.id), { iban: RECHNUNG_IBAN });
      expect(await kontaktBank(contact.id)).toMatchObject({ bankverbindungen: [{ iban: KONTAKT_IBAN }, { bezeichnung: "Altes Konto", aktiv: true }] });
      expect(await candidate(id)).toMatchObject({ iban: RECHNUNG_IBAN, problem: null });
    });
  });

  describe("mehrere Bankverbindungen am Kontakt", () => {
    const zweite = { iban: RECHNUNG_IBAN, bic: "BYLADEM1001", kontoinhaber: "Netzwerk Hosting Verwaltungs GmbH", bezeichnung: "Zweitkonto" };
    const mitZweiKonten = () =>
      contacts.createContact(actor, { ...contactInput(""), bankverbindungen: [{ iban: KONTAKT_IBAN, bezeichnung: "Hausbank", bevorzugt: true }, zweite] });
    const empfaenger = async (id: string) => {
      const { id: transferId } = await transfer(id);
      return (await bank.sepaTransferFile(transferId))!.xml.match(/<CdtTrfTxInf>[\s\S]*<\/CdtTrfTxInf>/)![0];
    };

    it("eine E-Rechnung mit der zweiten IBAN sperrt nicht; die Datei geht dorthin, mit BIC und Kontoinhaber von dort", async () => {
      const id = await bookedEInvoice((await mitZweiKonten()).id);
      expect(await bank.documentIbanCheck(id)).toEqual({ art: "gleich", rechnungsIban: RECHNUNG_IBAN });
      const xml = await empfaenger(id);
      expect(xml).toContain(`<IBAN>${RECHNUNG_IBAN}</IBAN>`);
      expect(xml).toContain("<BICFI>BYLADEM1001</BICFI>");
      expect(xml).toContain("<Nm>Netzwerk Hosting Verwaltungs GmbH</Nm>");
    });

    it("am Beleg lässt sich eine andere Bankverbindung des Kontakts wählen; die Wahl steht in der Tabelle der Entscheidungen", async () => {
      const id = await bookedEInvoice((await mitZweiKonten()).id);
      await bank.decideDocumentIban(actor, id, { wahl: "bankverbindung", kontaktIban: KONTAKT_IBAN, rechnungsIban: RECHNUNG_IBAN });
      expect(await candidate(id)).toMatchObject({ iban: KONTAKT_IBAN, ibanSource: "kontakt", problem: null, warning: "Am Beleg entschieden: Hausbank" });
      expect(await empfaenger(id)).toContain(`<IBAN>${KONTAKT_IBAN}</IBAN>`);
      expect(await sql`select wahl, kontakt_iban from document_iban_decisions`).toEqual([{ wahl: "bankverbindung", kontakt_iban: KONTAKT_IBAN }]);
    });

    it("ohne E-Rechnung geht die Datei an die bevorzugte, am Beleg ist die zweite wählbar", async () => {
      const id = await bookedEInvoice((await mitZweiKonten()).id);
      // Beleg ohne IBAN aus einer E-Rechnung, etwa ein PDF
      await sql`alter table documents disable trigger user`;
      await sql`update documents set extracted_by = null where id = ${id}`;
      await sql`alter table documents enable trigger user`;
      expect(await candidate(id)).toMatchObject({ iban: KONTAKT_IBAN, warning: null });
      await bank.decideDocumentIban(actor, id, { wahl: "bankverbindung", kontaktIban: RECHNUNG_IBAN, rechnungsIban: null });
      expect(await candidate(id)).toMatchObject({ iban: RECHNUNG_IBAN, warning: "Am Beleg entschieden: Zweitkonto" });
      // Entfällt sie, geht er wieder an die bevorzugte und sagt es, in der Liste wie am Beleg
      await sql`update contacts set bankverbindungen = bankverbindungen - 1`;
      expect(await candidate(id)).toMatchObject({ iban: KONTAKT_IBAN, warning: ENTFALLEN });
      expect(await bank.belegGirocode(id, "2026-09-17")).toMatchObject({ iban: KONTAKT_IBAN, warning: ENTFALLEN });
    });

    it("wählbar ist nur eine aktive Bankverbindung dieses Kontakts; wird die gewählte deaktiviert, gilt wieder die Regel, mit Hinweis", async () => {
      const contact = await mitZweiKonten();
      const id = await bookedEInvoice(contact.id);
      const waehlen = (kontaktIban: string) => bank.decideDocumentIban(actor, id, { wahl: "bankverbindung", kontaktIban, rechnungsIban: RECHNUNG_IBAN });
      await expect(waehlen("DE44500105175407324931")).rejects.toThrow("Die IBANs haben sich geändert");
      await waehlen(KONTAKT_IBAN);
      await contacts.updateContact(actor, contact.id, {
        ...contactInput(""),
        bankverbindungen: [
          { iban: KONTAKT_IBAN, aktiv: false },
          { ...zweite, bevorzugt: true },
        ],
      });
      expect(await candidate(id)).toMatchObject({ iban: RECHNUNG_IBAN, warning: ENTFALLEN });
      await expect(waehlen(KONTAKT_IBAN)).rejects.toThrow("Die IBANs haben sich geändert");
    });

    it("entfällt die statt der E-Rechnung gewählte, geht der Beleg an die bevorzugte und sagt es", async () => {
      const contact = await mitZweiKonten();
      const id = await bookedEInvoice(contact.id);
      await bank.decideDocumentIban(actor, id, { wahl: "bankverbindung", kontaktIban: KONTAKT_IBAN, rechnungsIban: RECHNUNG_IBAN });
      const neue = "DE44500105175407324931";
      await contacts.updateContact(actor, contact.id, {
        ...contactInput(""),
        bankverbindungen: [{ iban: KONTAKT_IBAN, aktiv: false }, zweite, { iban: neue, bevorzugt: true }],
      });
      expect(await candidate(id)).toMatchObject({ iban: neue, problem: null, warning: ENTFALLEN });
    });

    it("ändert sich der Kontakt, während die Datei entsteht, geht sie nicht mehr an die alte IBAN", async () => {
      const contact = await mitZweiKonten();
      const id = await bookedEInvoice(contact.id);
      const { id: bankAccountId } = await bank.createAccount(actor, { name: "Geschäftskonto", iban: ACCOUNT_IBAN });
      const andere = await sql.reserve();
      try {
        await andere`begin`;
        // Jemand löscht die Bankverbindung und hat noch nicht fertig gespeichert
        await andere`update contacts set bankverbindungen = bankverbindungen - 1 where id = ${contact.id}`;
        const datei = bank.createSepaTransfer(actor, { bankAccountId, executionDate: "2026-09-17", items: [{ documentId: id, skonto: false }] }, now);
        const ergebnis = datei.then(
          () => "erzeugt",
          (e: Error) => e.message,
        );
        await vi.waitFor(async () => {
          const [warten] = await sql`select count(*)::int as n from pg_locks where not granted`;
          expect(warten!.n).toBeGreaterThan(0);
        }, 10_000);
        await andere`commit`;
        expect(await ergebnis).toContain("Netzwerk Hosting GmbH: Die Bankverbindung hat sich gerade geändert");
      } finally {
        andere.release();
      }
      expect(await sql`select 1 from sepa_transfers`).toHaveLength(0);
    });

    it("eine fremde IBAN sperrt wie bei einer einzigen Bankverbindung", async () => {
      const contact = await contacts.createContact(actor, {
        ...contactInput(""),
        bankverbindungen: [{ iban: KONTAKT_IBAN, bevorzugt: true }, { iban: "DE44500105175407324931" }],
      });
      const id = await bookedEInvoice(contact.id);
      expect(await bank.documentIbanCheck(id)).toMatchObject({ art: "abweichend", kontaktIban: KONTAKT_IBAN });
      expect(await candidate(id)).toMatchObject({ iban: null, ibanDecisionNeeded: true });
    });

    it("im Bankabgleich zählen alle aktiven als IBAN des Lieferanten", async () => {
      const id = await bookedEInvoice((await mitZweiKonten()).id);
      const posten = (await bank.openItems()).find((i) => i.type === "document" && i.id === id);
      expect(posten?.partyIbans).toEqual([KONTAKT_IBAN, RECHNUNG_IBAN]);
    });
  });
});
