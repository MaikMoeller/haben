import { expect, type Page, test } from "@playwright/test";
import { TEST_PIN, testZertifikatsdatei } from "../src/test-fixtures/elster-zertifikat.ts";
import { YEAR } from "./daten.ts";
import { durchlaufSeite, einrichten, ohneAxeVerstoesse } from "./einrichtung.ts";
import { abzugSichern } from "./abzug.ts";
import { gehe } from "./warten.ts";

/**
 * Belege, Bank und Steuern in eigener, leerer Datenbank (Projekt „belege-steuern“, e2e/durchlaeufe.ts), parallel zu
 * app.spec.ts. Hier nur die Einrichtung wie in app.spec.ts und die Steuerdaten mit ELSTER-Zertifikat; der Abzug danach
 * (e2e/abzug.ts) ist der Anfang der Abschnitte belege-steuern-*.spec.ts, die parallel mit je eigenem Server laufen
 * (ABZUG_AUS in e2e/durchlaeufe.ts).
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

const go = (path: string) => gehe(page, path);

test("Einrichtung", async () => {
  await einrichten(page);
});

test("Steuerdaten hinterlegen und das Postfach testweise abrufen", async () => {
  await go("/einstellungen?bereich=persoenlich");
  const taxpayer = page.getByRole("form", { name: "Persönliche Angaben" });
  await taxpayer.getByLabel("Steuer-ID").fill("65929970489");
  await taxpayer.getByLabel("Vorname").fill("Max");
  await taxpayer.getByLabel("Nachname").fill("Mustermann");
  // „41“ heißt 2041, höchstens 20 Jahre voraus: Das Feld meldet den Tag, statt ihn still zu speichern (#3972)
  const geburtsdatum = taxpayer.getByLabel("Geburtsdatum");
  await geburtsdatum.fill("1.4.41");
  await taxpayer.getByRole("button", { name: "Speichern" }).click();
  await expect(geburtsdatum).toBeFocused();
  await expect(geburtsdatum).toHaveValue("01.04.2041");
  await expect(geburtsdatum).toHaveAccessibleDescription(/^Wähle einen Tag bis zum \d\d\.\d\d\.\d{4}\.$/);
  await geburtsdatum.fill("1985-04-12");
  await taxpayer.getByRole("button", { name: "Speichern" }).click();
  await expect(taxpayer.getByRole("status")).toBeVisible();
  await go("/einstellungen?bereich=elster");
  const cert = page.getByRole("form", { name: "ELSTER-Zertifikat" });
  // Mit der PIN liest Haben das Ablaufdatum aus der Datei (#1366); die Testdatei ist aufgebaut wie eine aus Mein ELSTER
  await cert
    .getByLabel("Zertifikatsdatei")
    .setInputFiles({ name: "test.pfx", mimeType: "application/x-pkcs12", buffer: Buffer.from(testZertifikatsdatei("rc2-40")) });
  await cert.getByLabel("Zertifikats-PIN (optional)").fill(TEST_PIN);
  await cert.getByRole("button", { name: "Hochladen" }).click();
  await expect(cert.getByRole("status")).toHaveText("Zertifikat verschlüsselt gespeichert, gültig bis 01.01.2030.");
  // Den Dateinamen zeigt schon die Dateiauswahl; „Entfernen“ gibt es erst, wenn das Zertifikat gespeichert ist
  await expect(cert.getByRole("button", { name: "Entfernen" })).toBeVisible();
  await expect(cert.getByText("test.pfx").first()).toBeVisible();
  await expect(cert.getByText("gültig bis 01.01.2030", { exact: true })).toBeVisible();
  await expect(cert.getByLabel("Zertifikats-PIN (optional)")).toHaveValue("");
  const formate = page.getByRole("group", { name: "Formate prüfen" });
  await formate.getByRole("button", { name: "Formate mit ERiC prüfen" }).click();
  await expect(formate.getByRole("status")).toHaveText("Alle 2 Nachrichten sind gültig (simuliert, ohne ERiC).");

  // Der Testabruf des Postfachs liefert einen Bescheid; unter der Tabelle steht, was „Einspruch bis“ heißt
  await go("/finanzamt");
  const postfach = page.getByRole("form", { name: "Postfach abrufen" });
  await postfach.getByLabel("Zertifikats-PIN").fill("123456");
  await postfach.getByRole("button", { name: "Testweise abrufen" }).click();
  const bescheide = page.getByRole("region", { name: "Bescheide aus dem ELSTER-Postfach" });
  await expect(bescheide.getByRole("columnheader", { name: "Einspruch bis" })).toBeVisible();
  await expect(bescheide.getByText("Bis zum Datum unter „Einspruch bis“ kannst du Einspruch einlegen.")).toBeVisible();
});

test("Keine Fehler im Browser", async () => {
  expect(pageErrors).toEqual([]);
});

test("Abzug für die Abschnitte sichern", async () => {
  await abzugSichern("belege-steuern", page.context());
});

test("Für die Einkommensteuer: Gewinn, Einkunftsart und der Hinweis auf § 35 EStG für Anlage G (#2739)", async () => {
  await go("/einstellungen");
  const firma = page.getByRole("form", { name: "Firmendaten" });
  await firma.getByLabel("Einkunftsart").selectOption("gewerbe");
  await firma.getByRole("button", { name: "Speichern" }).click();
  await expect(page.getByText("Firmendaten gespeichert.")).toBeVisible();

  await go(`/jahreserklaerung/${YEAR - 1}`);
  const est = page.getByRole("region", { name: "Für die Einkommensteuer" });
  await expect(est.getByRole("row", { name: /^Anlage/ })).toContainText("Anlage G");
  await expect(est.getByRole("row", { name: /^Einkunftsart/ })).toContainText("Gewerbebetrieb");
  await expect(est.getByRole("row", { name: /laut EÜR/ })).toContainText("€");
  await expect(est.getByText(/Steuerermäßigung nach § 35 EStG/)).toBeVisible();
  await expect(est.getByRole("textbox")).toHaveCount(0);
  await expect(est.getByRole("region", { name: `Anlage G ${YEAR - 1} in Mein ELSTER` })).toBeVisible();
  // Abgeben lässt sich die Einkommensteuererklärung nur in Mein ELSTER: keine Karte zum Senden oder Vermerken
  await expect(page.getByRole("button", { name: /Einkommensteuererklärung/ })).toHaveCount(0);

  // Gewerbesteuer (#3638): Angaben speichern, dann stehen Messbetrag und Gewerbesteuer für Anlage G da, der Bescheid geht vor
  const gewst = page.getByRole("region", { name: `Gewerbesteuer ${YEAR - 1}`, exact: true });
  await expect(gewst.getByRole("table")).toHaveCount(0);
  await expect(est.getByRole("row", { name: /^Gewerbesteuer-Messbetrag/ })).toHaveCount(0);
  await gewst.getByLabel("Hebesatz der Gemeinde (%)").fill("400");
  await gewst.getByLabel("Steuermessbetrag laut Bescheid").fill("1.190,00");
  await gewst.getByRole("button", { name: "Angaben speichern" }).click();
  await expect(gewst.getByText("Angaben gespeichert.")).toBeVisible();
  await expect(gewst.getByRole("row", { name: /^Gewerbesteuer \(Hebesatz 400 %\)/ })).toBeVisible();
  await expect(est.getByRole("row", { name: /^Gewerbesteuer-Messbetrag laut Bescheid/ })).toContainText("1.190,00");
  await expect(est.getByRole("row", { name: /^Tatsächlich zu zahlende Gewerbesteuer laut Rechnung von Haben/ })).toContainText("€");
  await ohneAxeVerstoesse(page, [`/jahreserklaerung/${YEAR - 1}`]);
});
