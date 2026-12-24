import { type ParsedTransaction, transactionHash } from "@haben/import";
import type { DraftInput } from "../modules/rechnungen/index.ts";
import type postgres from "postgres";
import { setupTestDb, testDatabaseUrl } from "../test-db.ts";

export const ACTOR = "test-user";
export type Vorgang = () => Promise<unknown>;

/** Eigene Testdaten je Suite. Bestehende Postgres-Suiten können ihre Verbindung für die Umsatz- und Sperrhelfer übergeben. */
export function sperrtest(vorhanden?: postgres.Sql) {
  let sql: postgres.Sql;
  if (vorhanden) sql = vorhanden;
  let belege: typeof import("../modules/belege/index.ts");
  let nummer = 0;
  let sachkonten = 0;

  async function einrichten(kontenrahmen: "SKR03" | "SKR04", versteuerung: "ist" | "soll") {
    sql = await setupTestDb();
    const bank = await import("../modules/bank/index.ts");
    belege = await import("../modules/belege/index.ts");
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, versteuerung, kontenrahmen)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 1', '198/113/10010', 'DE123456789', 'BY',
        'DE89370400440532013000', ${versteuerung}, ${kontenrahmen})`;
    return { sql, bank, belege };
  }

  const zeile = (bookingDate: string, ref: string, amount = 10_00): ParsedTransaction => ({
    bookingDate,
    amount,
    currency: "EUR",
    counterpartyName: "Muster GmbH",
    purpose: `Zahlung ${ref}`,
    bankReference: ref,
    index: 0,
  });

  /** Konto mit Umsätzen von gestern, also älter als jede Quelle eines Abrufs; ihre Kennungen steigen in der Reihenfolge der Zeilen */
  async function kontoMit(format: string, zeilen: ParsedTransaction[], provider: string | null = null) {
    const konto = provider
      ? await sql<{ id: string }[]>`insert into bank_accounts (name, purpose, provider, bank_ledger_index)
          values (${provider}, 'zahlungsdienstleister', ${provider}, ${++sachkonten}) returning id`
      : await sql<{ id: string }[]>`insert into bank_accounts (name, iban) values ('Bank', ${`DE${String(++nummer).padStart(20, "0")}`}) returning id`;
    const kontoId = konto[0]!.id;
    await sql`insert into bank_imports (bank_account_id, filename, sha256, format, added, skipped)
      values (${kontoId}, 'Bestand', ${`bestand-${nummer}`}, ${format}, ${zeilen.length}, 0)`;
    const ids: string[] = [];
    for (const z of zeilen) ids.push(await umsatzIn(kontoId, z));
    return { konto: kontoId, ids };
  }

  async function umsatzIn(konto: string, z: ParsedTransaction) {
    const id = `00000000-0000-4000-8000-${String(++nummer).padStart(12, "0")}`;
    await sql`insert into bank_transactions (id, bank_account_id, import_id, booking_date, amount, counterparty_name, purpose, bank_reference, dedup_hash, created_at)
      select ${id}, ${konto}, i.id, ${z.bookingDate}, ${z.amount}, ${z.counterpartyName}, ${z.purpose}, ${z.bankReference!}, ${transactionHash(z, 0)}, now() - interval '1 day'
        from bank_imports i where i.bank_account_id = ${konto}`;
    return id;
  }

  async function warteAuf(anzahl: () => number, ausser: number) {
    for (let versuch = 0; versuch < 500; versuch++) {
      const wartend = await sql`select pid from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock' and pid <> ${ausser}`;
      if (wartend.length >= anzahl()) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error(`Es warten keine ${anzahl()} Vorgänge auf eine Sperre.`);
  }

  /**
   * Hält eine Sperre, startet beide Vorgänge nacheinander, bis jeder wartet, und gibt dann frei. Nur mit `zweiterWartet: false`
   * darf der zweite fertig werden, ohne zu warten. Liefert je gescheitertem Vorgang Code oder Meldung.
   */
  async function gleichzeitig(halten: (halter: postgres.TransactionSql) => Promise<unknown>, erster: Vorgang, zweiter: Vorgang, { zweiterWartet = true } = {}) {
    const verbindung = (await import("postgres")).default(testDatabaseUrl!, { max: 1 });
    const laufend: Promise<unknown>[] = [];
    const fertig: Vorgang[] = [];
    const wartende = () => (zweiterWartet ? laufend.length : Math.max(1, laufend.length - fertig.length));
    try {
      await verbindung.begin(async (halter) => {
        const [session] = await halter<{ pid: number }[]>`select pg_backend_pid() as pid`;
        await halten(halter);
        for (const vorgang of [erster, zweiter]) {
          const ergebnis = vorgang();
          const merken = () => fertig.push(vorgang);
          void ergebnis.then(merken, merken);
          laufend.push(ergebnis);
          await warteAuf(wartende, session!.pid);
        }
      });
    } finally {
      await verbindung.end();
    }
    const ergebnisse = await Promise.allSettled(laufend);
    return ergebnisse.flatMap((e) => (e.status === "fulfilled" ? [] : [e.reason?.cause?.code ?? e.reason?.message]));
  }

  const zuordnung = async (id: string) =>
    (await sql<{ id: string }[]>`select id from allocations where transaction_id = ${id} and reverses_id is null order by created_at desc limit 1`)[0]!.id;

  async function gebuchterBeleg(waehrung?: { currency: string; exchangeRate: string }) {
    const { id } = await belege.uploadDocument(ACTOR, {
      bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, ++nummer]),
      filename: `${nummer}.jpg`,
    });
    await belege.updateDocument(ACTOR, id, {
      supplierName: "Musterlieferant GmbH",
      supplierUstId: "",
      invoiceNumber: `B-${nummer}`,
      documentDate: "2026-10-15",
      dueDate: null,
      positions: [{ category: "software", taxRate: 1900, net: 100_00 }],
      payment: "bank",
      note: "",
      amounts: [{ taxRate: 1900, net: 100_00, tax: 19_00, ...(waehrung && { originalNet: 100_00, originalTax: 19_00 }) }],
      ...waehrung,
    });
    await belege.bookDocument(ACTOR, id);
    return id;
  }

  return { einrichten, zeile, kontoMit, umsatzIn, gleichzeitig, protokoll, festeRechnung, zuordnung, gebuchterBeleg };
}

const protokoll = (halter: postgres.TransactionSql) => halter`select pg_advisory_xact_lock(hashtext('haben.audit_chain'))`;

async function rechnungsdaten(unitPrice: number, correctsId?: string): Promise<DraftInput> {
  const { createContact } = await import("../modules/stammdaten/index.ts");
  const { getInvoice } = await import("../modules/rechnungen/index.ts");
  const contact = correctsId
    ? (await getInvoice(correctsId))!.contact!
    : await createContact(ACTOR, {
        kundennummer: "",
        name: "Nordwerk GmbH",
        strasse: "Hafenstraße 5",
        plz: "20457",
        ort: "Hamburg",
        land: "DE",
        email: "buchhaltung@nordwerk.example",
        ustId: "",
        iban: "",
        leitwegId: "",
        defaultFormat: null,
      });
  return {
    contactId: contact.id,
    issueDate: "2026-10-05",
    serviceFrom: null,
    serviceTo: null,
    paymentTermDays: 14,
    format: "zugferd",
    note: "",
    lines: [{ description: "Leistung", quantity: 1000, unit: "Psch.", unitPrice, taxRate: 1900 }],
  };
}

async function festeRechnung(unitPrice: number, correctsId?: string, waehrung?: Pick<DraftInput, "currency" | "exchangeRate">) {
  const { kleinunternehmerStand } = await import("../modules/auswertungen/index.ts");
  const { createDraft, finalizeInvoice } = await import("../modules/rechnungen/index.ts");
  const draft = await createDraft(
    ACTOR,
    { ...(await rechnungsdaten(unitPrice, correctsId)), ...waehrung },
    correctsId ? { kind: "korrektur", correctsId } : undefined,
  );
  return (await finalizeInvoice(ACTOR, draft.id, kleinunternehmerStand)).id;
}

/** Die ID der normalen Rechnung liegt sicher zwischen Anzahlung und Schlussrechnung, unabhängig von den zufälligen UUIDs. */
export async function rechnungenMitAnzahlung({ anzahlungZuletzt = false } = {}) {
  const { kleinunternehmerStand } = await import("../modules/auswertungen/index.ts");
  const { createDraft, updateDraft, finalizeInvoice } = await import("../modules/rechnungen/index.ts");
  const daten = await rechnungsdaten(50_00);
  const neu = async () => (await createDraft(ACTOR, daten)).id;
  const ids = [await neu(), await neu(), await neu()].sort();
  const [anzahlung, rechnung, schluss] = anzahlungZuletzt ? ids.reverse() : ids;
  await updateDraft(ACTOR, anzahlung!, { ...daten, variant: "abschlag", advanceType: "anzahlung" });
  await finalizeInvoice(ACTOR, anzahlung!, kleinunternehmerStand);
  await finalizeInvoice(ACTOR, rechnung!, kleinunternehmerStand);
  await updateDraft(ACTOR, schluss!, {
    ...daten,
    variant: "schluss",
    serviceFrom: daten.issueDate,
    deducts: [anzahlung!],
    lines: daten.lines.map((line) => ({ ...line, unitPrice: 100_00 })),
  });
  await finalizeInvoice(ACTOR, schluss!, kleinunternehmerStand);
  return { anzahlung: anzahlung!, rechnung: rechnung!, schluss: schluss! };
}
