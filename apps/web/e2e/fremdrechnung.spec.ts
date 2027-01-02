import { expect, type Page, test } from "@playwright/test";
import { buildEInvoice } from "@haben/dokumente";
import type postgres from "postgres";
import { testClient } from "../src/server/test-db-client.ts";
import { sampleDocument } from "../../../packages/dokumente/src/samples.ts";
import { day } from "./daten.ts";
import { axeVerstoesse, CUSTOMERS, durchlaufSeite, einrichten, INVOICES, kontaktAnlegen, kundeWaehlen, rechnungFestschreiben } from "./einrichtung.ts";
import { databaseUrlFuer } from "./durchlaeufe.ts";
import { axeInAllenAnsichten, datei, formularOeffnen, fremdesPdf, rueckfrage, uebernehmen } from "./fremdrechnung-formular.ts";
import { pickOption } from "./pick-option.ts";
import { textPdf } from "../src/server/modules/belege/test-text-pdf.ts";
import { gehe, serverAufrufe } from "./warten.ts";

/**
 * Eigener Durchlauf zu #660: Ausgangsrechnungen, die ein anderes Programm geschrieben hat, als PDF hochladen und
 * übernehmen. Fremde Nummer und Original bleiben, die Rechnung ist festgeschrieben und gebucht. Geprüft wird, was
 * der Nutzer sieht: PDF ohne E-Rechnung von Hand ausfüllen, Kunden im Formular neu anlegen, eine schon vorhandene
 * Nummer ablehnen und die Angaben aus einer E-Rechnung (ZUGFeRD aus Haben selbst) vorbelegen. Buchung, Zahlung und
 * die Steuerfälle (SKR03/SKR04 × Ist/Soll) prüft fremdrechnung.test.ts.
 * Die Karte „Zu übernehmen“ prüft fremdrechnung-eingang.spec.ts.
 */
test.describe.configure({ mode: "serial" });

let page: Page;
let pageErrors: string[] = [];

test.beforeAll(async ({ browser }) => {
  ({ page, pageErrors } = await durchlaufSeite(browser));
});

test.afterAll(async () => {
  await page.context().close();
});

const KUNDE = `${CUSTOMERS[0]!.name} · ${CUSTOMERS[0]!.city}`;

async function angabenEintragen(nummer: string): Promise<void> {
  await page.getByLabel("Rechnungsnummer").fill(nummer);
  await page.getByLabel("Rechnungsdatum").fill(day(-20));
  await page.getByLabel("Fällig am").fill(day(-6));
  await page.getByLabel("Netto 1 (€)").fill("4.000,00");
  await page.getByLabel("Steuer 1 (€)").fill("760,00");
}

test("Einrichtung mit einem Kunden", async () => {
  await einrichten(page);
  await kontaktAnlegen(page, CUSTOMERS[0]!);
});

test("PDF ohne E-Rechnung: Angaben von Hand eintragen, übernehmen, die Rechnung ist festgeschrieben", async () => {
  await formularOeffnen(page);
  await datei(page, "FS-1001.pdf", await fremdesPdf(page, "FS-1001"));
  await expect(page.getByRole("status").filter({ hasText: "keine E-Rechnung" })).toBeVisible();
  expect(await axeVerstoesse(page)).toEqual([]);

  // Abschnitte stehen eine Stufe unter der Überschrift der Karte (#3293); eine gleiche Stufe meldet axe nicht
  const form = page.getByRole("form", { name: "Angaben zur Rechnung" });
  await expect(form.getByRole("heading", { level: 3 })).toHaveText(["Rechnung", "Kunde", "Steuer", "Bankabgleich", "So wird gebucht"]);
  await expect(form.getByRole("heading", { level: 2 })).toHaveCount(0);
  await expect(form.getByLabel("Leistung von", { exact: true })).toHaveAccessibleDescription(/vor der Leistung|Vorauszahlung/i);

  // Ohne Kunden geht es nicht weiter: Die Meldung steht am Feld, der Fokus springt hin, gefragt wird nicht
  await angabenEintragen("FS-1001");
  await page.getByRole("button", { name: "Übernehmen" }).click();
  const feld = page.getByRole("combobox", { name: "Kunde", exact: true });
  await expect(feld).toBeFocused();
  await expect(feld).toHaveAccessibleDescription(/Der Kunde fehlt\./);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page).toHaveURL(/\/rechnungen$/);

  await kundeWaehlen(page, KUNDE);
  // Für den Bankabgleich (#2554): gebucht wird damit nichts, die Rechnung trägt die Angaben
  await page.getByLabel("Bestellnummer").fill("PO-77812");
  await page.getByLabel("Verwendungszweck").fill("Kd 4711 Best FS-1001");

  // Die Rückfrage nennt Nummer, Kunde und Betrag; Abbrechen übernimmt nichts (#3293)
  const dialog = await rueckfrage(page);
  await expect(dialog).toHaveAccessibleName("Rechnung FS-1001 übernehmen?");
  for (const text of ["FS-1001", CUSTOMERS[0]!.name, "4.760,00 €"]) await expect(dialog.locator("dl")).toContainText(text);
  await expect(dialog).toContainText("Danach lässt sich nichts mehr ändern.");
  await axeInAllenAnsichten(page, "Rückfrage beim Übernehmen");
  await dialog.getByRole("button", { name: "Abbrechen" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByLabel("Rechnungsnummer")).toHaveValue("FS-1001");
  await mitDatenbank(async (sql) => {
    expect(await sql`select count(*)::int as n from invoices where number = 'FS-1001'`).toEqual([{ n: 0 }]);
  });
  await uebernehmen(page);
  await page.waitForURL(/rechnungen\/[0-9a-f-]{36}$/);
  await expect(page.getByRole("heading", { name: "Rechnung FS-1001" })).toBeVisible();
  const sql = testClient(databaseUrlFuer("fremdrechnung"), { max: 1, onnotice: () => {} });
  try {
    const [zeile] = await sql`select buyer_order_reference, payment_reference from invoices where number = 'FS-1001'`;
    expect(zeile).toEqual({ buyer_order_reference: "PO-77812", payment_reference: "Kd 4711 Best FS-1001" });
  } finally {
    await sql.end();
  }
  await expect(page.getByText("4.760,00 €").first()).toBeVisible();

  // Die Rechnung steht unter der fremden Nummer in der Liste und läuft als offener Posten weiter
  await gehe(page, "/rechnungen");
  await expect(page.locator("a.table-row").filter({ hasText: /FS-1001/ })).toBeVisible();
});

test("Fehlt der Kunde, legt man ihn im Formular an und er ist gleich gewählt", async () => {
  await formularOeffnen(page);
  await datei(page, "FS-1002.pdf", await fremdesPdf(page, "FS-1002"));
  await angabenEintragen("FS-1002");
  await page.getByRole("button", { name: "Neuen Kunden anlegen" }).click();
  const dialog = page.getByRole("dialog", { name: "Neuen Kunden anlegen" });
  await dialog.getByLabel("Name oder Firma").fill("Schreinerei Huber");
  await dialog.getByLabel("Ort").fill("München");
  await dialog.getByRole("button", { name: "Kunden anlegen" }).click();
  await expect(dialog).toBeHidden();
  // Das Formular hinter dem Dialog ist unberührt und hat den neuen Kunden
  await expect(page.getByRole("combobox", { name: "Kunde", exact: true })).toHaveValue(/Schreinerei Huber/);
  await expect(page.getByLabel("Rechnungsnummer")).toHaveValue("FS-1002");
  await uebernehmen(page);
  await page.waitForURL(/rechnungen\/[0-9a-f-]{36}$/);
  await expect(page.getByRole("heading", { name: "Rechnung FS-1002" })).toBeVisible();
});

test("Fehlt der Kunde erst dem Server, steht die Meldung ebenso am Feld; solange läuft, sagt es der Knopf (#3293)", async () => {
  await formularOeffnen(page);
  await datei(page, "FS-1099.pdf", await fremdesPdf(page, "FS-1099"));
  await angabenEintragen("FS-1099");
  await kundeWaehlen(page, KUNDE);
  // Der Kunde, den es nicht (mehr) gibt: die Anfrage mit einer anderen contactId, angehalten, bis der Ladetext geprüft ist
  const { promise: angehalten, resolve: weiter } = Promise.withResolvers<void>();
  await page.route("**/_serverFn/**", async (route) => {
    const body = route.request().postData();
    if (!body?.includes('"contactId"')) return route.fallback();
    await angehalten;
    await route.continue({ postData: body.replace(/"contactId":"[0-9a-f-]{36}"/, '"contactId":"00000000-0000-4000-8000-000000000000"') });
  });
  try {
    await uebernehmen(page);
    await expect(page.getByRole("button", { name: "Übernehme …" })).toBeDisabled();
    weiter();
    const feld = page.getByRole("combobox", { name: "Kunde", exact: true });
    await expect(feld).toHaveAccessibleDescription(/Der Kunde fehlt\./);
    await expect(feld).toBeFocused();
    await expect(page.getByRole("alert")).toHaveCount(0);
    // Ein danach neu angelegter Kunde nimmt die Meldung mit, wie einer aus der Liste
    await page.getByRole("button", { name: "Neuen Kunden anlegen" }).click();
    const dialog = page.getByRole("dialog", { name: "Neuen Kunden anlegen" });
    await dialog.getByLabel("Name oder Firma").fill("Gärtnerei Sommer");
    await dialog.getByLabel("Ort").fill("Regensburg");
    await dialog.getByRole("button", { name: "Kunden anlegen" }).click();
    await expect(dialog).toBeHidden();
    await expect(feld).toHaveValue(/Gärtnerei Sommer/);
    await expect(feld).not.toHaveAttribute("aria-invalid", "true");
    await expect(page.getByText("Der Kunde fehlt.")).toHaveCount(0);
  } finally {
    await page.unroute("**/_serverFn/**");
  }
});

test("Den gewählten Kunden über den Stift bearbeiten übernimmt die Rechnung nicht mit, das Feld zeigt den geänderten Kunden", async () => {
  await formularOeffnen(page);
  await datei(page, "FS-1003.pdf", await fremdesPdf(page, "FS-1003"));
  await angabenEintragen("FS-1003");
  await kundeWaehlen(page, KUNDE);
  // Der Dialog steht im Formular der Übernahme; sein Absenden darf nur den Kontakt speichern
  const pencil = page.getByRole("button", { name: `${CUSTOMERS[0]!.name} bearbeiten` });
  const dialog = page.getByRole("dialog", { name: "Kontakt bearbeiten" });
  const customer = page.getByRole("combobox", { name: "Kunde", exact: true });
  await pencil.click();
  await dialog.getByLabel("Ort").fill("Altona");
  const calls = serverAufrufe(page);
  await dialog.getByRole("button", { name: "Speichern" }).click();
  await expect(dialog).toBeHidden();
  await calls.fertig();
  await expect(page).toHaveURL(/\/rechnungen$/);
  await expect(page.getByLabel("Rechnungsnummer")).toHaveValue("FS-1003");
  // Das Formular hält seine Kunden selbst; der geänderte Ort steht trotzdem im Feld
  await expect(customer).toHaveValue(`${CUSTOMERS[0]!.name} · Altona`);
  // Zurück auf den Ort der Einrichtung, die folgenden Tests rechnen mit ihm
  await pencil.click();
  await dialog.getByLabel("Ort").fill(CUSTOMERS[0]!.city);
  await dialog.getByRole("button", { name: "Speichern" }).click();
  await expect(dialog).toBeHidden();
  await expect(customer).toHaveValue(KUNDE);
  await gehe(page, "/rechnungen");
  await expect(page.getByRole("link", { name: /FS-1003/ })).toHaveCount(0);
});

test("E-Rechnung im PDF: Nummer, Datum, Betrag und Kunde kommen aus der Datei", async () => {
  // Eine eigene Rechnung hat ein ZUGFeRD-PDF; hochgeladen als „fremde“ ist sie die Vorlage für die Vorbelegung
  await rechnungFestschreiben(page, INVOICES[0]!);
  const nummer = ((await page.getByRole("heading", { level: 1 }).textContent()) ?? "").replace(/^Rechnung\s+/, "").trim();
  // Herunterladen steht im Seitenkopf, die PDF-Vorschau bietet nur „PDF öffnen“ (#2113)
  const href = await page.locator(".page-head").getByRole("link", { name: "PDF herunterladen" }).getAttribute("href");
  const antwort = await page.request.get(href ?? "");
  expect(antwort.ok()).toBe(true);
  const pdf = await antwort.body();

  await formularOeffnen(page);
  await datei(page, "eigene-zugferd.pdf", pdf);
  await expect(page.getByLabel("Rechnungsnummer")).toHaveValue(nummer);
  await expect(page.getByLabel("Rechnungsdatum")).toHaveValue(INVOICES[0]!.date.split("-").reverse().join("."));
  await expect(page.getByLabel("Steuer 1 (€)")).not.toHaveValue("");
  await expect(page.getByRole("combobox", { name: "Kunde", exact: true })).toHaveValue(KUNDE);
  await expect(page.getByRole("form", { name: "Angaben zur Rechnung" }).getByRole("status")).toHaveCount(0);
  // Verwendungszweck aus der Datei (BT-83, #2554): Haben schreibt in die eigene E-Rechnung die Rechnungsnummer
  await expect(page.getByLabel("Verwendungszweck")).toHaveValue(nummer);

  // Es ist die eigene Rechnung: die Nummer gibt es schon, es entsteht keine zweite Rechnung
  await uebernehmen(page);
  await expect(page.getByRole("alert")).toContainText("gibt es in Haben schon");
  await expect(page).toHaveURL(/\/rechnungen$/);
});

test("Fremde Nummer im eigenen Format: die nächste eigene Rechnung bekommt eine höhere Nummer (#2569)", async () => {
  // Die eigene Rechnung aus dem Test davor trägt das Format ab Werk, {JJJJ}-{NNN}
  const jahr = INVOICES[0]!.date.slice(0, 4);
  await formularOeffnen(page);
  await datei(page, `${jahr}-050.pdf`, await fremdesPdf(page, `${jahr}-050`));
  await angabenEintragen(`${jahr}-050`);
  await page.getByLabel("Rechnungsdatum").fill(INVOICES[0]!.date);
  await page.getByLabel("Fällig am").fill(INVOICES[0]!.date);
  await kundeWaehlen(page, KUNDE);
  await uebernehmen(page);
  await page.waitForURL(/rechnungen\/[0-9a-f-]{36}$/);
  await expect(page.getByRole("heading", { name: `Rechnung ${jahr}-050` })).toBeVisible();

  await rechnungFestschreiben(page, INVOICES[0]!);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(`Rechnung ${jahr}-051`);
});

test("Steuerbehandlung: nur, was die Übernahme annimmt; die Befreiungsvorschrift ist nur bei „steuerfrei“ Pflicht", async () => {
  await formularOeffnen(page);
  await datei(page, "FS-1003.pdf", await fremdesPdf(page, "FS-1003"));
  const behandlung = page.getByLabel("Steuerbehandlung");
  const vorschrift = page.getByLabel("Befreiungsvorschrift");
  // Nicht angeboten: Kleinunternehmer ohne eingeschaltete Einstellung
  await expect(behandlung.locator("option[value=kleinunternehmer]")).toHaveCount(0);
  await expect(behandlung.locator("option[value=steuerfrei]")).toHaveCount(1);
  await expect(vorschrift).toHaveCount(0);
  // Regulär zwei Sätze; beim Wechsel ohne deutsche Umsatzsteuer rechnet Haben die Nettobeträge zusammen (#1880)
  await page.getByLabel("Netto 1 (€)").fill("1.000,00");
  await page.getByLabel("Steuer 1 (€)").fill("190,00");
  await page.getByRole("button", { name: "Weiteren Steuersatz" }).click();
  await page.getByLabel("Steuersatz 2").selectOption("700");
  await page.getByLabel("Netto 2 (€)").fill("500,00");
  await page.getByLabel("Steuer 2 (€)").fill("35,00");
  await behandlung.selectOption("steuerfrei");
  await expect(vorschrift).toHaveJSProperty("required", true);
  // Die Vorschrift steht im Hinweis unter der Auswahl, nicht im Namen
  await expect(behandlung).toHaveAccessibleDescription(/Steuerbefreiung nach § 4 UStG/);
  // Ohne deutsche Umsatzsteuer gilt 0 %: nur der Nettobetrag, zusammengefasst aus den Zeilen (#1880)
  await expect(page.getByLabel("Steuersatz 1")).toHaveCount(0);
  await expect(page.getByLabel("Steuer 1 (€)")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Weiteren Steuersatz" })).toHaveCount(0);
  await expect(page.getByLabel("Netto (€)")).toHaveValue("1.500,00");
  await behandlung.selectOption("ig_lieferung");
  await expect(behandlung).toHaveAccessibleDescription(/§ 4 Nr\. 1 Buchst\. b, § 6a UStG/);
  await expect(page.getByLabel("Netto (€)")).toHaveValue("1.500,00");
  // Zurück auf regulär: eine Zeile zu 0 % ohne Steuer, wie im Rechnungseditor
  await behandlung.selectOption("regulaer");
  await expect(page.getByLabel("Steuersatz 1")).toHaveValue("0");
  await expect(page.getByLabel("Netto 1 (€)")).toHaveValue("1.500,00");
  await expect(page.getByLabel("Steuer 1 (€)")).toHaveValue("0,00");
  await expect(page.getByLabel("Steuersatz 2")).toHaveCount(0);
});

test("Auslandsleistung: Leistungsort wie im Rechnungseditor, bei der sonstigen EU-Leistung Pflicht, nie aus der Kundenanschrift vorbelegt (#1392)", async () => {
  await formularOeffnen(page);
  await datei(page, "FS-1005.pdf", await fremdesPdf(page, "FS-1005"));
  const behandlung = page.getByLabel("Steuerbehandlung");
  const land = page.getByLabel("Land des tatsächlichen Leistungsorts");
  // Die Auswahl, nicht ihre offene Liste („… Einträge“)
  const auslandsSteuer = page.getByRole("combobox", { name: "Ausländische Umsatzsteuer", exact: true });
  await expect(land).toHaveCount(0);
  await behandlung.selectOption("drittland");
  await expect(land).toHaveValue("");
  await expect(land).toHaveJSProperty("required", false);
  await expect(page.getByText("Gesamtumsatz: Leistungsort ungeklärt.")).toBeVisible();
  await land.fill("ch");
  await expect(land).toHaveValue("CH");
  await pickOption(auslandsSteuer, "Geprüft");
  await expect(page.getByText("Gesamtumsatz: Leistungsort ungeklärt.")).toHaveCount(0);
  // Eine andere Behandlung verlangt eine neue Bestätigung
  await behandlung.selectOption("eu_sonstige");
  await expect(land).toHaveValue("");
  await expect(land).toHaveJSProperty("required", true);
  // Eine Auswahl wie die übrigen Felder der Steuer (#355): Pflicht über aria-required
  await expect(auslandsSteuer).toHaveAttribute("aria-required", "true");
  await behandlung.selectOption("regulaer");
  await expect(land).toHaveCount(0);
});

test("Verkauf aus dem Anlagevermögen wie im Rechnungseditor: gespeichert und auf dem Verkaufskonto gebucht (#2873)", async () => {
  await formularOeffnen(page);
  await datei(page, "FS-1006.pdf", await fremdesPdf(page, "FS-1006"));
  const feld = page.getByLabel("Verkauf aus dem Anlagevermögen", { exact: true });
  await expect(feld).toHaveText("Nein");
  await expect(feld).toHaveAccessibleDescription(/in der EÜR in Zeile 19 und nicht im Gesamtumsatz\./);
  // Wie im Rechnungseditor: „nicht steuerbar“ setzt das Kennzeichen zurück, das die Übernahme sonst ablehnt
  await pickOption(feld, "Ja");
  await page.getByLabel("Steuerbehandlung").selectOption("nicht_steuerbar");
  await expect(feld).toHaveText("Nein");
  await page.getByLabel("Steuerbehandlung").selectOption("regulaer");
  await page.getByLabel("Steuersatz 1").selectOption("1900");
  await angabenEintragen("FS-1006");
  await kundeWaehlen(page, KUNDE);
  await pickOption(feld, "Ja");
  expect(await axeVerstoesse(page)).toEqual([]);
  await uebernehmen(page);
  await page.waitForURL(/rechnungen\/[0-9a-f-]{36}$/);
  await expect(page.getByRole("heading", { name: "Rechnung FS-1006" })).toBeVisible();
  const sql = testClient(databaseUrlFuer("fremdrechnung"), { max: 1, onnotice: () => {} });
  try {
    const [rechnung] = await sql`select id, tax_details from invoices where number = 'FS-1006'`;
    expect(rechnung!.tax_details.assetDisposal).toBe(true);
    const konten = await sql`select l.account from journal_lines l join journal_entries e on e.id = l.entry_id
      where e.source_type = 'invoice' and e.source_id = ${rechnung!.id} and l.credit > 0 and l.account like '8%'`;
    // SKR03: „Erlöse aus Verkäufen Sachanlagevermögen 19 % USt (bei Buchgewinn)“ statt 8400; SKR04 prüft fremdrechnung.test.ts
    expect(konten.map((k) => k.account)).toEqual(["8820"]);
  } finally {
    await sql.end();
  }
});

test("Ein negativer Betrag wird schon im Formular abgefangen", async () => {
  await formularOeffnen(page);
  await datei(page, "FS-1004.pdf", await fremdesPdf(page, "FS-1004"));
  await angabenEintragen("FS-1004");
  await page.getByLabel("Netto 1 (€)").fill("-100,00");
  await kundeWaehlen(page, KUNDE);
  await page.getByRole("button", { name: "Übernehmen" }).click();
  await expect(page.getByRole("alert")).toContainText("Trag Netto und Steuer als Betrag ab 0 ein, etwa 1.000,00.");
  await expect(page).toHaveURL(/\/rechnungen$/);
});

test("Storno aus dem Fremdsystem: E-Rechnung mit Bezug (BT-25) auf eine übernommene Rechnung (#1900)", async () => {
  // Rechnung und Storno als ZUGFeRD aus einem anderen Programm; das Storno nennt die Rechnung als vorausgegangene
  const leistung = { issueDate: day(-20), dueDate: day(-6), serviceFrom: day(-20), serviceTo: day(-20) };
  const rechnung = { ...sampleDocument({ number: "SHOP-R1" }), ...leistung };
  const storno = {
    ...sampleDocument({ kind: "storno", number: "SHOP-S1" }),
    ...leistung,
    issueDate: day(-5),
    corrects: { number: "SHOP-R1", issueDate: day(-20) },
  };
  const rechnungPdf = Buffer.from((await buildEInvoice(rechnung)).pdf);
  const stornoPdf = Buffer.from((await buildEInvoice(storno)).pdf);

  await formularOeffnen(page);
  await datei(page, "SHOP-R1.pdf", rechnungPdf);
  await kundeWaehlen(page, KUNDE);
  await uebernehmen(page);
  await page.waitForURL(/rechnungen\/[0-9a-f-]{36}$/);

  await formularOeffnen(page);
  await page.locator("input[type=file]").setInputFiles({ name: "SHOP-S1.pdf", mimeType: "application/pdf", buffer: stornoPdf });
  const form = page.getByRole("form", { name: "Storno aus dem Fremdsystem" });
  await expect(form.getByRole("status").filter({ hasText: "Die Datei storniert" })).toContainText("Die Datei storniert die Rechnung SHOP-R1");
  await expect(form).toContainText("SHOP-S1");
  // Kein Rechnungsformular mit negativen Beträgen
  await expect(page.getByRole("form", { name: "Angaben zur Rechnung" })).toHaveCount(0);
  expect(await axeVerstoesse(page), "Storno aus dem Fremdsystem").toEqual([]);
  const stornoFrage = await rueckfrage(page, "Storno übernehmen");
  await expect(stornoFrage).toHaveAccessibleName("Storno SHOP-S1 übernehmen?");
  for (const text of ["SHOP-S1", "SHOP-R1", CUSTOMERS[0]!.name, "-17.409,58"]) await expect(stornoFrage.locator("dl")).toContainText(text);
  await stornoFrage.getByRole("button", { name: "Storno übernehmen" }).click();
  await page.waitForURL(/rechnungen\/[0-9a-f-]{36}$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(/Stornorechnung\s+SHOP-S1/);
});

test("Rundungsbetrag aus der E-Rechnung (BT-114): 43,78 € übernehmen und stornieren (#4610)", async () => {
  const bezug = { number: "SHOP-RUND-1", issueDate: day(-20) };
  const zeile = (unitPrice: number) => ({ description: "Artikel", quantity: 1000, unit: "Psch." as const, unitPrice, taxRate: 1900 as const });
  const datumUndZeilen = { issueDate: day(-20), dueDate: day(-6), serviceFrom: day(-20), serviceTo: day(-20) };
  // Haben selbst schreibt keinen Rundungsbetrag; das Shopsystem tut es
  const xml = async (kind: "rechnung" | "storno", number: string) => {
    const doc = { ...sampleDocument({ kind, number, lines: [zeile(3175), zeile(503)] }), ...datumUndZeilen };
    const { xml: text } = await buildEInvoice(kind === "storno" ? { ...doc, issueDate: day(-5), corrects: bezug } : doc);
    return Buffer.from(text.replace("<ram:GrandTotalAmount>", "<ram:RoundingAmount>0.01</ram:RoundingAmount><ram:GrandTotalAmount>"));
  };

  await formularOeffnen(page);
  await datei(page, "SHOP-RUND-1.xml", await xml("rechnung", bezug.number));
  await kundeWaehlen(page, KUNDE);
  await expect(page.getByText("Rundungsbetrag laut E-Rechnung (BT-114): 0,01 €")).toBeVisible();
  const frage = await rueckfrage(page);
  await expect(frage.locator("dl")).toContainText("43,78");
  await frage.getByRole("button", { name: "Übernehmen", exact: true }).click();
  await page.waitForURL(/rechnungen\/[0-9a-f-]{36}$/);

  await formularOeffnen(page);
  await page.locator("input[type=file]").setInputFiles({ name: "SHOP-RUND-2.xml", mimeType: "application/xml", buffer: await xml("storno", "SHOP-RUND-2") });
  const form = page.getByRole("form", { name: "Storno aus dem Fremdsystem" });
  await expect(form).toContainText("Rundungsbetrag (BT-114)");
  expect(await axeVerstoesse(page), "Storno mit Rundungsbetrag").toEqual([]);
  const stornoFrage = await rueckfrage(page, "Storno übernehmen");
  await expect(stornoFrage.locator("dl")).toContainText("-43,78");
  await stornoFrage.getByRole("button", { name: "Storno übernehmen" }).click();
  await page.waitForURL(/rechnungen\/[0-9a-f-]{36}$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(/Stornorechnung\s+SHOP-RUND-2/);
});

test("Korrektur aus dem Fremdsystem: Teilgutschrift zu einer übernommenen Rechnung, steht danach unter Korrekturen (#3108)", async () => {
  // Der Shop schreibt eine Gutschrift über die Reisekosten mit Bezug auf die Rechnung (BT-25); Buchung und Grenzen prüft
  // fremdkorrektur-uebernommen.test.ts
  const leistung = { issueDate: day(-20), dueDate: day(-6), serviceFrom: day(-20), serviceTo: day(-20) };
  const rechnung = { ...sampleDocument({ number: "SHOP-R3" }), ...leistung };
  const reisekosten = [{ description: "Reisekosten Hamburg", quantity: 1000, unit: "Psch.", unitPrice: 18990, taxRate: 1900 as const }];
  const gutschrift = {
    ...sampleDocument({ kind: "korrektur", number: "SHOP-G3", lines: reisekosten }),
    ...leistung,
    issueDate: day(-4),
    corrects: { number: "SHOP-R3", issueDate: day(-20) },
  };
  await formularOeffnen(page);
  await datei(page, "SHOP-R3.pdf", Buffer.from((await buildEInvoice(rechnung)).pdf));
  await kundeWaehlen(page, KUNDE);
  await uebernehmen(page);
  await page.waitForURL(/rechnungen\/[0-9a-f-]{36}$/);
  const rechnungUrl = page.url();

  await formularOeffnen(page);
  await page
    .locator("input[type=file]")
    .setInputFiles({ name: "SHOP-G3.pdf", mimeType: "application/pdf", buffer: Buffer.from((await buildEInvoice(gutschrift)).pdf) });
  const form = page.getByRole("form", { name: "Korrektur aus dem Fremdsystem" });
  await expect(form.getByRole("status").filter({ hasText: "Die Datei korrigiert" })).toContainText("Die Datei korrigiert die Rechnung SHOP-R3");
  // Bezug, Beträge je Satz und der Stand der Rechnung danach (17.409,58 € − 225,98 €)
  await expect(form).toContainText("SHOP-G3");
  await expect(form.getByText("Netto 19 %")).toBeVisible();
  await expect(form).toContainText("-189,90");
  await expect(form).toContainText("17.183,60");
  await expect(page.getByRole("form", { name: "Storno aus dem Fremdsystem" })).toHaveCount(0);
  expect(await axeVerstoesse(page), "Korrektur aus dem Fremdsystem").toEqual([]);
  const korrekturFrage = await rueckfrage(page, "Korrektur übernehmen");
  await expect(korrekturFrage).toHaveAccessibleName("Korrektur SHOP-G3 übernehmen?");
  for (const text of ["SHOP-G3", "SHOP-R3", CUSTOMERS[0]!.name, "-225,98"]) await expect(korrekturFrage.locator("dl")).toContainText(text);
  await korrekturFrage.getByRole("button", { name: "Korrektur übernehmen" }).click();
  await page.waitForURL(/rechnungen\/[0-9a-f-]{36}$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(/Rechnungskorrektur\s+SHOP-G3/);

  await gehe(page, new URL(rechnungUrl).pathname);
  await expect(page.getByRole("region", { name: "Korrekturen" })).toContainText("SHOP-G3");
});

test("Storno oder Korrektur zu einer Rechnung vor dem Start: unbezahlt ins Archiv, bezahlt gebucht (#2911)", async () => {
  // Die Rechnung steht in den alten Büchern, lange vor der ersten Buchung in Haben; die Korrektur kommt danach
  const alt = `${Number(day(0).slice(0, 4)) - 2}-12-15`;
  const korrektur = (nummer: string, rechnung: string) => ({
    ...sampleDocument({
      kind: "storno",
      number: nummer,
      lines: [{ description: "Widerruf Bestellung", quantity: 1000, unit: "Stk.", unitPrice: 25_13, taxRate: 1900 }],
    }),
    issueDate: day(-1),
    dueDate: day(-1),
    serviceFrom: alt,
    serviceTo: alt,
    corrects: { number: rechnung, issueDate: alt },
  });
  const hochladen = async (nummer: string, rechnung: string, { problem = false } = {}) => {
    await formularOeffnen(page);
    await page
      .locator("input[type=file]")
      .setInputFiles({ name: `${nummer}.pdf`, mimeType: "application/pdf", buffer: Buffer.from((await buildEInvoice(korrektur(nummer, rechnung))).pdf) });
    const form = page.getByRole("form", { name: "Storno oder Korrektur vor dem Start" });
    if (!problem) await expect(form.getByText(`Die Datei mindert die Rechnung ${rechnung}`)).toBeVisible();
    else await expect(form).toBeVisible();
    await expect(page.getByRole("form", { name: "Angaben zur Rechnung" })).toHaveCount(0);
    return form;
  };

  const offen = await hochladen("SHOP-K1", "SHOP-ALT-1");
  // Angaben aus der Datei als Liste, eine Überschrift weniger: Die Frage ist die legend (#3293)
  await expect(offen.locator("dl.facts")).toContainText("Nummer der Korrektur");
  await expect(offen.locator("dl.facts dd.amount")).toContainText("29,90");
  await expect(offen.getByRole("heading")).toHaveCount(0);
  await axeInAllenAnsichten(page, "vor dem Start: eingelesen");
  // Ohne Antwort auf die Frage nach der Zahlung geht nichts: Der Fehler steht an der Frage, der Fokus springt hin
  await offen.getByRole("button", { name: "Weiter" }).click();
  const frage = offen.getByRole("group", { name: "War die Rechnung SHOP-ALT-1 im alten Programm bezahlt?" });
  await expect(frage).toHaveAttribute("aria-invalid", "true");
  await expect(frage).toContainText("Bitte angeben, ob die Rechnung SHOP-ALT-1 im alten Programm bezahlt war.");
  await expect(offen.getByRole("radio", { name: "Ja, bezahlt" })).toBeFocused();
  await axeInAllenAnsichten(page, "vor dem Start: Fehler");
  await offen.getByRole("radio", { name: "Nein, noch offen" }).check();
  await expect(frage).not.toHaveAttribute("aria-invalid", "true");
  // Ist-Versteuerung: nichts von Hand in die Voranmeldung
  await expect(offen.getByText("Werte von Hand ändern")).toHaveCount(0);
  await axeInAllenAnsichten(page, "vor dem Start: Nein");
  const jahr = day(-1).slice(0, 4);
  const archivFrage = await rueckfrage(page, "Im Archiv ablegen");
  for (const text of ["SHOP-K1", jahr]) await expect(archivFrage.locator("dl")).toContainText(text);
  await expect(archivFrage).toContainText("lässt sich nicht mehr löschen");
  await archivFrage.getByRole("button", { name: "Abbrechen" }).click();
  await expect(page.getByText("Das Original liegt im Archiv")).toHaveCount(0);
  await uebernehmen(page, "Im Archiv ablegen");
  const abgelegt = page.getByRole("status").filter({ hasText: "Das Original liegt im Archiv" });
  await expect(abgelegt).toContainText("Gebucht ist nichts.");
  await expect(abgelegt).toBeFocused();
  await expect(abgelegt.getByRole("link", { name: "Im Archiv öffnen" })).toBeVisible();
  await expect(page.locator("input[type=file]")).toHaveCount(0);
  await axeInAllenAnsichten(page, "vor dem Start: abgelegt");

  await mitDatenbank(async (sql) => {
    await sql`update contacts set is_sammelkontakt = true where name = ${CUSTOMERS[0]!.name}`;
  });
  const bezahlt = await hochladen("SHOP-K2", "SHOP-ALT-2");
  await bezahlt.getByRole("radio", { name: "Ja, bezahlt" }).check();
  await kundeWaehlen(page, KUNDE);
  await axeInAllenAnsichten(page, "vor dem Start: Ja");

  // Fehlt der Kunde erst dem Server, steht die Meldung auch hier am Feld. Als Bytes ersetzt: Das PDF muss heil ankommen
  await page.route("**/_serverFn/**", async (route) => {
    const body = route.request().postDataBuffer()?.toString("latin1");
    if (!body?.includes('"contactId"')) return route.fallback();
    const geaendert = body.replace(/"contactId":"[0-9a-f-]{36}"/, '"contactId":"00000000-0000-4000-8000-000000000000"');
    await route.continue({ postData: Buffer.from(geaendert, "latin1") });
  });
  const kundenfeld = page.getByRole("combobox", { name: "Kunde", exact: true });
  try {
    await uebernehmen(page, "Storno oder Korrektur übernehmen");
    await expect(kundenfeld).toHaveAccessibleDescription(/Der Kunde fehlt\./);
    await expect(kundenfeld).toBeFocused();
    await expect(bezahlt.getByRole("alert")).toHaveCount(0);
  } finally {
    await page.unroute("**/_serverFn/**");
  }
  // Ein im Dialog neu angelegter Kunde ist gewählt: Die Meldung des Servers gilt ihm nicht mehr
  await page.getByRole("button", { name: "Neuen Kunden anlegen" }).click();
  const neu = page.getByRole("dialog", { name: "Neuen Kunden anlegen" });
  await neu.getByLabel("Name oder Firma").fill("Tischlerei Nachgereicht");
  await neu.getByLabel("Ort").fill("Kiel");
  await neu.getByRole("button", { name: "Kunden anlegen" }).click();
  await expect(neu).toBeHidden();
  await expect(kundenfeld).toHaveValue(/Tischlerei Nachgereicht/);
  await expect(kundenfeld).not.toHaveAccessibleDescription(/Der Kunde fehlt\./);
  await kundeWaehlen(page, KUNDE);
  const bezahltFrage = await rueckfrage(page, "Storno oder Korrektur übernehmen");
  for (const text of ["SHOP-K2", "SHOP-ALT-2", `${CUSTOMERS[0]!.name} (${korrektur("SHOP-K2", "SHOP-ALT-2").buyer.name})`, "-29,90"])
    await expect(bezahltFrage.locator("dl")).toContainText(text);
  await bezahltFrage.getByRole("button", { name: "Storno oder Korrektur übernehmen" }).click();
  await page.waitForURL(/rechnungen\/[0-9a-f-]{36}$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(/Rechnungskorrektur\s+SHOP-K2/);

  // Dieselbe Datei noch einmal: Haben nennt den Grund als Fehler und bietet nichts zum Übernehmen an
  const doppelt = await hochladen("SHOP-K2", "SHOP-ALT-2", { problem: true });
  await expect(doppelt.getByRole("alert")).toContainText("Die Nummer SHOP-K2 gibt es in Haben schon.");
  await expect(doppelt.getByRole("radio")).toHaveCount(0);
  await expect(doppelt.getByRole("button", { name: "Weiter" })).toHaveCount(0);
  await axeInAllenAnsichten(page, "vor dem Start: gesperrt");
});

test("Keine Seitenfehler im ganzen Durchlauf", () => {
  expect(pageErrors).toEqual([]);
});

const mitDatenbank = async (run: (sql: postgres.Sql) => Promise<void>) => {
  const sql = testClient(databaseUrlFuer("fremdrechnung"), { max: 2, onnotice: () => {} });
  try {
    await run(sql);
  } finally {
    await sql.end();
  }
};

test("Abgerufene Mails: eine abgelegte Ausgangsrechnung steht nicht als „Übersprungen“ da", async () => {
  await mitDatenbank(async (sql) => {
    // So protokolliert der Abruf eine Mail aus dem Ausgangsordner, deren PDF neu abgelegt wurde (inbox.ts, processMessage)
    await sql`insert into inbox_messages (message_id, sender, subject, direction) values ('ausgang: <ml-1@shop.example>', 'rechnung@shop.example', 'Rechnung ML-1', 'ausgang')`;
    await gehe(page, "/einstellungen?bereich=email");
    const zeile = page.getByRole("region", { name: "Abgerufene Mails" }).getByRole("listitem").filter({ hasText: "Rechnung ML-1" });
    await expect(zeile).toBeVisible();
    await expect(zeile).not.toContainText("Übersprungen");
  });
});

for (const { art, nummer, titel, heisst } of [
  { art: "eigene Rechnung", nummer: "FS-3543", titel: "Als Ausgangsrechnung übernommen", heisst: "Rechnung" },
  { art: "Gutschrift", nummer: "GS-3543", titel: "Als Gutschrift übernommen", heisst: "Gutschrift" },
]) {
  test(`${art} als Beleg hochgeladen, dann als Ausgangsrechnung: Der Beleg ist erledigt und verweist auf die Rechnung (#3543)`, async () => {
    const pdf = await fremdesPdf(page, nummer);
    await gehe(page, "/belege");
    await page.locator("input[type=file][multiple]").setInputFiles([{ name: `${nummer}.pdf`, mimeType: "application/pdf", buffer: Buffer.from(pdf) }]);
    await expect(page.getByText(`${nummer}.pdf: abgelegt.`)).toBeVisible();

    await formularOeffnen(page);
    await datei(page, `${nummer}.pdf`, pdf);
    if (art === "Gutschrift") {
      await page.getByLabel("Der Kunde hat diese Rechnung ausgestellt (Gutschrift)").check();
      await page.getByLabel("Nummer der Gutschrift").fill(nummer);
      await page.getByLabel("Gutschriftdatum").fill(day(-7));
      await page.getByLabel("Netto 1 (€)").fill("9,02");
      await page.getByLabel("Steuer 1 (€)").fill("1,71");
    } else {
      await angabenEintragen(nummer);
    }
    await kundeWaehlen(page, KUNDE);
    await uebernehmen(page);
    await page.waitForURL(/rechnungen\/[0-9a-f-]{36}$/);

    await gehe(page, "/belege");
    await page
      .getByRole("link", { name: new RegExp(`${nummer}\\.pdf`) })
      .first()
      .click();
    await page.waitForURL(/belege\/[0-9a-f-]{36}$/);
    const hinweis = page.getByRole("status").filter({ hasText: titel });
    await expect(hinweis).toBeVisible();
    await expect(page.getByRole("button", { name: "Buchen", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Rückgängig" })).toHaveCount(0);
    expect(await axeVerstoesse(page)).toEqual([]);
    await hinweis.getByRole("link", { name: `Zur ${heisst}` }).click();
    await expect(page.getByRole("heading", { name: `${heisst} ${nummer}` })).toBeVisible();
  });
}

test("Beleg-Gutschrift: erkannt, ohne zweiten Upload übernommen, Beleg abgelegt (#2584)", async () => {
  // Ohne KI-Auslesung erkennt Haben die Gutschrift am Titel und an der eigenen Steuernummer im Text
  const pdf = textPdf([
    [
      "\n\n\n\n\nPrintshop Nord GmbH | Hafenweg 3 | DE-20457 Hamburg",
      "Mustermann IT · Max Mustermann",
      "Musterstraße 12",
      "93047 Regensburg",
      "Provisionsgutschrift Nr. PG-2026-0815",
      "08/2026 Steuernummer: 198/113/10010",
      "Designpreis 9,02 EUR 1,71 EUR 10,73 EUR",
    ].join("\n"),
  ]);
  await gehe(page, "/belege");
  await page.locator("input[type=file][multiple]").setInputFiles([{ name: "provisionsgutschrift.pdf", mimeType: "application/pdf", buffer: Buffer.from(pdf) }]);
  await expect(page.getByText("provisionsgutschrift.pdf: abgelegt.")).toBeVisible();
  await page
    .getByRole("link", { name: /provisionsgutschrift\.pdf/ })
    .first()
    .click();
  await page.waitForURL(/belege\/[0-9a-f-]{36}$/);

  const hinweis = page.getByRole("status").filter({ hasText: "Gutschrift deines Kunden an dich" });
  await expect(hinweis).toBeVisible();
  await hinweis.getByRole("button", { name: "Als Gutschrift übernehmen" }).click();
  const frage = page.getByRole("dialog", { name: "Als Gutschrift übernehmen?" });
  await frage.getByRole("button", { name: "Übernehmen" }).click();

  // Dieselbe Datei liegt jetzt unter „Zu übernehmen“; das Formular öffnet mit der Belegart Gutschrift
  await page.waitForURL(/rechnungen\?uebernehmen=/);
  await expect(page.getByRole("heading", { name: "Ausgangsrechnung hochladen" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Gutschrift", exact: true })).toBeVisible();
  await expect(page.getByLabel("Nummer der Gutschrift")).toBeEditable();
  // Ohne Auslesung trägt der Nutzer Nummer und Datum ein; die Fälligkeit darf leer bleiben
  await page.getByLabel("Nummer der Gutschrift").fill("PG-2026-0815");
  await page.getByLabel("Gutschriftdatum").fill(day(-7));
  await expect(page.getByLabel("Fällig am")).toHaveValue("");
  await kundeWaehlen(page, KUNDE);
  await page.getByLabel("Netto 1 (€)").fill("9,02");
  await page.getByLabel("Steuer 1 (€)").fill("1,71");
  await uebernehmen(page);
  await page.waitForURL(/rechnungen\/[0-9a-f-]{36}$/);
  await expect(page.getByRole("heading", { name: "Gutschrift PG-2026-0815" })).toBeVisible();

  // Der Beleg bleibt als Original, gilt aber als abgelegt; gebucht ist die Ausgangsrechnung
  await gehe(page, "/belege");
  await page
    .getByRole("link", { name: /provisionsgutschrift\.pdf/ })
    .first()
    .click();
  await page.waitForURL(/belege\/[0-9a-f-]{36}$/);
  await expect(page.getByText("Als Gutschrift übernommen").first()).toBeVisible();
  const sql = testClient(databaseUrlFuer("fremdrechnung"), { max: 1, onnotice: () => {} });
  try {
    expect(await sql`select number, due_date::text, note from invoices where number = 'PG-2026-0815'`).toEqual([
      { number: "PG-2026-0815", due_date: day(-7), note: expect.stringContaining("Gutschrift") },
    ]);
    expect(await sql`select abgelegt_grund from documents where filename = 'provisionsgutschrift.pdf'`).toEqual([{ abgelegt_grund: "gutschrift" }]);
  } finally {
    await sql.end();
  }
  expect(pageErrors).toEqual([]);
});

test("Kostenstelle wählen: Die Rückfrage nennt sie, und die Buchung trägt sie (#3806)", async () => {
  await gehe(page, "/einstellungen?bereich=konten");
  const kosten = page.getByRole("region", { name: "Kostenstellen", exact: true });
  const neu = kosten.getByRole("form", { name: "Neue Kostenstelle" });
  await neu.getByLabel("Kennung").fill("PV_1");
  await neu.getByLabel("Name", { exact: true }).fill("Photovoltaik");
  await neu.getByRole("button", { name: "Kostenstelle anlegen" }).click();
  await expect(kosten.getByText("KOST1 · PV_1")).toBeVisible();

  await formularOeffnen(page);
  await datei(page, "FS-3806.pdf", await fremdesPdf(page, "FS-3806"));
  await angabenEintragen("FS-3806");
  await kundeWaehlen(page, KUNDE);
  const form = page.getByRole("form", { name: "Angaben zur Rechnung" });
  await pickOption(form.getByRole("combobox", { name: "KOST1", exact: true }), "PV_1 Photovoltaik");
  // Ohne Kostenstellen in KOST2 steht dafür kein Feld da
  await expect(form.getByRole("combobox", { name: "KOST2", exact: true })).toHaveCount(0);
  await axeInAllenAnsichten(page, "Formular mit Kostenstellen");

  const dialog = await rueckfrage(page);
  await expect(dialog.locator("dl")).toContainText("PV_1 Photovoltaik");
  await dialog.getByRole("button", { name: "Übernehmen", exact: true }).click();
  await page.waitForURL(/rechnungen\/[0-9a-f-]{36}$/);
  await expect(page.getByRole("heading", { name: "Rechnung FS-3806" })).toBeVisible();
  await mitDatenbank(async (sql) => {
    const zeilen = await sql`select distinct l.kost1 from journal_lines l join journal_entries e on e.id = l.entry_id
      join invoices i on i.id = e.source_id where i.number = 'FS-3806' and l.kost1 is not null`;
    expect(zeilen).toEqual([{ kost1: "PV_1" }]);
  });
  expect(pageErrors).toEqual([]);
});

test("Sammelkontakt: Der Empfänger steht in Rückfrage, Liste und Suche hinter dem Kontakt (#4484)", async () => {
  await kontaktAnlegen(page, { name: "Webshop-Kunden", street: "Am Markt 1", zip: "93047", city: "Regensburg" });
  await page.getByLabel("Sammelkontakt", { exact: true }).check();
  await page.getByRole("button", { name: "Speichern", exact: true }).click();
  await expect(page.getByText("Gespeichert.")).toBeVisible();

  const kontaktPfad = new URL(page.url()).pathname;
  await formularOeffnen(page);
  await datei(page, "FS-4484.pdf", await fremdesPdf(page, "FS-4484"));
  await angabenEintragen("FS-4484");
  const form = page.getByRole("form", { name: "Angaben zur Rechnung" });
  await expect(form.getByLabel("Empfänger")).toHaveCount(0);
  await kundeWaehlen(page, "Webshop-Kunden · Regensburg");
  await form.getByLabel("Empfänger").fill("Erika Muster");
  expect(await axeVerstoesse(page)).toEqual([]);
  const dialog = await rueckfrage(page);
  await expect(dialog.locator("dl")).toContainText("Webshop-Kunden (Erika Muster)");
  await dialog.getByRole("button", { name: "Übernehmen", exact: true }).click();
  await page.waitForURL(/rechnungen\/[0-9a-f-]{36}$/);
  await expect(page.locator("section[aria-labelledby=facts-heading]")).toContainText("Webshop-Kunden (Erika Muster)");

  // Der Name reicht weder zum Mahnen noch für einen Ratenbrief. Eine gemeinsame Übersicht fehlt am Kontakt (#4485).
  const id = page.url().split("/").at(-1);
  await gehe(page, kontaktPfad);
  await expect(page.getByRole("link", { name: "Rechnung schreiben" }).first()).toBeVisible();
  await expect(page.getByRole("link", { name: "Offene Rechnungen senden" })).toHaveCount(0);
  // Nach einer Umstellung bleibt auch der Link zum Versandverlauf gesperrt, solange noch Empfänger am offenen Beleg stehen.
  await mitDatenbank(async (sql) => {
    await sql`insert into mail_log (contact_id, kind, recipient, subject, ok)
      select id, 'uebersicht', 'shop@example.com', 'Frühere Übersicht', true from contacts where name = 'Webshop-Kunden'`;
  });
  const sammelkontakt = page.getByLabel("Sammelkontakt", { exact: true });
  await sammelkontakt.uncheck();
  await page.getByRole("button", { name: "Speichern", exact: true }).click();
  await expect(page.getByText("Gespeichert.")).toBeVisible();
  await page.reload();
  await expect(sammelkontakt).not.toBeChecked();
  await expect(page.getByRole("link", { name: /Gesendete Übersichten|Offene Rechnungen senden/ })).toHaveCount(0);
  await sammelkontakt.check();
  await page.getByRole("button", { name: "Speichern", exact: true }).click();
  await expect(page.getByText("Gespeichert.")).toBeVisible();
  for (const pfad of [`/rechnungen/mahnwesen/${id}`, `/rechnungen/${id}/raten`]) {
    await gehe(page, pfad);
    if (pfad.includes("mahnwesen")) await expect(page.locator(".page-head").getByRole("link", { name: "Mahnwesen" })).toBeVisible();
    await expect(page.getByText(/im Shop oder von Hand/)).toBeVisible();
    await expect(page.getByText(/vollständige Anschrift des Empfängers/)).toBeVisible();
    await expect(page.getByRole("link", { name: "Zurück zur Rechnung" })).toHaveAttribute("href", `/rechnungen/${id}`);
  }

  await gehe(page, "/rechnungen");
  const zeile = page.locator("a.table-row").filter({ hasText: "FS-4484" });
  await expect(zeile).toContainText("Webshop-Kunden (Erika Muster)");
  await page.getByRole("searchbox").first().fill("Erika Muster");
  await expect(zeile).toBeVisible();
  await expect(page.locator("a.table-row")).toHaveCount(1);

  // Nur der Name ist bekannt: Das Storno nennt den Sammelkontakt, die Rückfrage sagt das vorher (#4486)
  await zeile.click();
  await page.getByRole("button", { name: "Stornieren", exact: true }).click();
  const storno = page.getByRole("alertdialog").or(page.getByRole("dialog"));
  await expect(storno.getByRole("status")).toContainText("Sammelkontakt statt des Empfängers");
  expect(await axeVerstoesse(page)).toEqual([]);
  await storno.getByRole("button", { name: "Stornieren", exact: true }).click();
  await expect(page.getByRole("heading", { name: /^Stornorechnung/ })).toBeVisible();
  expect(pageErrors).toEqual([]);
});

test("Als versendet markieren: auch bei einer Rechnung aus dem Fremdsystem, „Senden“ wird dabei nie zum nächsten Schritt (#4555)", async () => {
  await formularOeffnen(page);
  await datei(page, "FS-4555.pdf", await fremdesPdf(page, "FS-4555"));
  await angabenEintragen("FS-4555");
  // Noch nicht fällig: Sonst wäre „Mahnen“ der nächste Schritt, und die Prüfung der Hauptaktion sagte nichts
  await page.getByLabel("Fällig am").fill(day(14));
  await kundeWaehlen(page, KUNDE);
  await uebernehmen(page);
  await page.waitForURL(/rechnungen\/[0-9a-f-]{36}$/);
  const rechnung = new URL(page.url()).pathname;

  const bereich = page.getByRole("region", { name: "Versand" });
  const senden = bereich.getByRole("button", { name: "Rechnung senden" });
  await expect(senden).not.toHaveClass(/btn-primary/);
  await bereich.getByRole("button", { name: "Anders versendet" }).click();
  await page.getByRole("menuitem", { name: "Als versendet markieren …" }).click();
  const dialog = page.getByRole("dialog", { name: "Als versendet markieren" });
  await pickOption(dialog.getByRole("combobox", { name: "Weg" }), "Post");
  await dialog.getByRole("button", { name: "Als versendet markieren" }).click();

  await expect(bereich.getByRole("status").filter({ hasText: "ist markiert: per Post versendet am" })).toBeFocused();
  await expect(bereich).toContainText("Als versendet markiert");
  await expect(bereich.getByRole("button", { name: "Erneut senden" })).toBeVisible();
  await expect(bereich.getByRole("button", { name: "Anders versendet" })).toHaveCount(0);
  expect(await axeVerstoesse(page)).toEqual([]);

  await gehe(page, "/rechnungen");
  await expect(page.locator(`a[href="${rechnung}"]`).getByTitle(/^per Post versendet am /)).toBeVisible();

  await gehe(page, rechnung);
  await bereich.getByRole("button", { name: "Markierung aufheben" }).click();
  await expect(bereich.getByRole("status").filter({ hasText: "Die Markierung ist aufgehoben." })).toBeFocused();
  await expect(senden).not.toHaveClass(/btn-primary/);
  await expect(bereich.getByRole("button", { name: "Anders versendet" })).toBeVisible();
  expect(pageErrors).toEqual([]);
});

test("Mit Sphären steht die fehlende KOST1 am Feld, ohne Rückfrage (#3806)", async () => {
  // Nach den Buchungen dieses Durchlaufs lässt sich die Rechtsform nicht mehr ändern: an den Triggern vorbei
  await mitDatenbank(async (sql) => {
    await sql.begin(async (tx) => {
      await tx`set local session_replication_role = replica`;
      await tx`update company set rechtsform = 'gmbh', sphaeren = true`;
    });
  });
  await formularOeffnen(page);
  await datei(page, "FS-3807.pdf", await fremdesPdf(page, "FS-3807"));
  await angabenEintragen("FS-3807");
  await kundeWaehlen(page, KUNDE);
  const form = page.getByRole("form", { name: "Angaben zur Rechnung" });
  const kost1 = form.getByRole("combobox", { name: "KOST1", exact: true });
  await expect(form.getByText("Pflicht, weil Sphären eingeschaltet sind.")).toBeVisible();

  await form.getByRole("button", { name: "Übernehmen", exact: true }).click();
  await expect(kost1).toHaveAttribute("aria-invalid", "true");
  await expect(kost1).toBeFocused();
  await expect(form.locator(".field-error")).toContainText("KOST1");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await axeInAllenAnsichten(page, "Formular mit fehlender KOST1");

  await pickOption(kost1, "PV_1 Photovoltaik");
  await expect(form.locator(".field-error")).toHaveCount(0);
  expect(pageErrors).toEqual([]);
});
