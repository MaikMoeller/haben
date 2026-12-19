import { strToU8, zipSync } from "fflate";
import { generateKeyPairSync } from "node:crypto";
import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { GooglePlayClient } from "@haben/import";
import { setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/* Store mit stillgelegtem Konto (#2899): kein Abruf von Hand; archivierte Berichte nur bis zum letzten Tag, jeder mit Entwurf */

const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const serviceAccountJson = JSON.stringify({ type: "service_account", client_email: "haben@projekt.iam.gserviceaccount.com", private_key: rsa });
const kopf = "Description,Transaction Date,Transaction Time,Tax Type,Transaction Type,Refund Type,Product Title,Merchant Currency,Amount (Merchant Currency)";
const bericht = (monat: string, tag: string) =>
  zipSync({
    [`earnings_${monat}.csv`]: strToU8(
      [kopf, `GPA.1,"${tag}",12:00:00 PM PDT,,Charge,,App,EUR,10.00`, `GPA.1,"${tag}",12:00:00 PM PDT,,Google fee,,App,EUR,-1.50`].join("\n"),
    ),
  });
const google = new Map<string, Uint8Array>([
  ["earnings/earnings_202608.zip", bericht("202608", "Aug 3, 2026")],
  ["earnings/earnings_202609.zip", bericht("202609", "Sep 3, 2026")],
]);
let abrufe = 0;
const googleClient: GooglePlayClient = {
  listEarnings: async () => {
    abrufe++;
    return [...google.keys()].map((name) => ({ name, month: `${name.slice(18, 22)}-${name.slice(22, 24)}`, size: 1 }));
  },
  download: async (name) => google.get(name)!,
};

describe.skipIf(!testDatabaseUrl)("Store bei stillgelegtem Konto (Postgres)", () => {
  let stores: typeof import("./index.ts");
  let bank: typeof import("../bank/index.ts");
  let sql: postgres.Sql;
  const actor = "test-user";
  const NOW = new Date("2026-11-10T10:00:00Z");

  beforeAll(async () => {
    sql = await setupTestDb();
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, versteuerung, kontenrahmen)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 1', '198/113/10010',
              'DE123456789', 'BY', 'DE89370400440532013000', 'ist', 'SKR03')`;
    stores = await import("./index.ts");
    bank = await import("../bank/index.ts");
    stores.setStoreClientFactories({ googleplay: () => googleClient, appstore: () => ({ financeDetail: async () => null }) });
    await stores.saveStoreConnection(actor, { store: "googleplay", bucket: "pubsite_prod_rev_1", serviceAccountJson, fetchFrom: "2026-08" });
    const stammdaten = await import("../stammdaten/index.ts");
    const kontakt = await stammdaten.createContact(actor, {
      kundennummer: "",
      name: "Google Commerce Ltd",
      strasse: "Gordon House, Barrow Street",
      plz: "D04",
      ort: "Dublin",
      land: "IE",
      email: "",
      ustId: "IE9825613N",
      iban: "",
      leitwegId: "",
      defaultFormat: null,
    });
    await stores.setStoreContact(actor, { store: "googleplay", contactId: kontakt.id });
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  it("übernimmt archivierte Berichte bis zum letzten Tag mit Entwurf und lässt spätere mit Grund aus", async () => {
    // Ohne Konto archiviert der Abruf nur; danach entsteht das Konto und wird zum 31.08.2026 stillgelegt
    await stores.syncStore(actor, "googleplay", NOW);
    const { id } = await bank.createProviderAccount(actor, { name: "Google Play", provider: "googleplay" });
    await bank.closeAccount(actor, { id, closedOn: "2026-08-31" });
    // Der Bericht 08/2026 bucht am 31.08. (noch erlaubt), der Bericht 09/2026 am 30.09.
    const uebernommen = await stores.importStoreReports(actor, "googleplay");
    expect(uebernommen).toMatchObject({ added: 1, drafts: 1 });
    expect(uebernommen.messages.join(" ")).toMatch(/nicht übernommen\. Google Play ist seit dem 31\.08\.2026 stillgelegt/);
    const umsaetze = await sql`select booking_date::text as tag from bank_transactions where bank_account_id = ${id}`;
    expect(umsaetze.map((u) => u.tag)).toEqual(["2026-08-31"]);
    expect(await sql`select id from invoices`).toHaveLength(1);
  });

  it("„Jetzt abrufen“ fragt den Store nicht ab und nennt den Grund", async () => {
    const vorher = abrufe;
    const ergebnis = await stores.syncStore(actor, "googleplay", NOW);
    expect(ergebnis).toMatchObject({ added: [], error: null, imported: { accountName: "Google Play", added: 0, drafts: 0 } });
    expect(ergebnis.imported.messages.join(" ")).toMatch(/seit dem 31\.08\.2026 stillgelegt und wird nicht abgerufen/);
    expect(abrufe).toBe(vorher);
  });

  it("wieder aufgenommen kommt der spätere Bericht mit seinem Entwurf nach", async () => {
    const [konto] = await sql<{ id: string }[]>`select id from bank_accounts where provider = 'googleplay'`;
    const id = konto!.id;
    await bank.reopenAccount(actor, id);
    await stores.syncStore(actor, "googleplay", NOW);
    expect(await sql`select id from bank_transactions where bank_account_id = ${id}`).toHaveLength(2);
    expect(await sql`select id from invoices`).toHaveLength(2);
  });
});
