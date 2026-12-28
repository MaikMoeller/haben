import { expect, type Page } from "@playwright/test";
import { dkbCsv } from "./bank-bestaetigen-schritte.ts";
import { gehe } from "./warten.ts";

/**
 * Zahlung von einer IBAN, die der Kontakt des Kunden nicht kennt (#915): Sie kommt nicht still dazu, „Im Kontakt speichern“ an
 * der Zuordnung legt sie als weitere an. `nummer` ist eine offene Rechnung über 595,00 €, das Girokonto ordnet eindeutige
 * Eingänge selbst zu.
 */
export async function zahlerIbanSpeichern(page: Page, actor: string, nummer: string) {
  const { db, schema } = await import("../src/server/db/index.ts");
  const { eq } = await import("drizzle-orm");
  const bank = await import("../src/server/modules/bank/index.ts");
  const { setKontaktBankverbindungen } = await import("../src/server/modules/stammdaten/index.ts");
  const kontakt = async () => {
    const { invoices: r, contacts: c } = schema;
    const spalten = { id: c.id, name: c.name, version: c.version, iban: c.iban, bankverbindungen: c.bankverbindungen };
    const [einer] = await db.select(spalten).from(r).innerJoin(c, eq(c.id, r.contactId)).where(eq(r.number, nummer));
    return einer!;
  };
  const { id, name, version } = await kontakt();
  await setKontaktBankverbindungen(actor, { id, version, bankverbindungen: [{ iban: "DE89370400440532013000", bezeichnung: "Hausbank", bevorzugt: true }] });
  const zahlung = ["24.10.26", "Weidenhof Holding GmbH", `Rechnung ${nummer}`, "595,00", "DE75512108001245126199"] as const;
  await bank.importStatement(actor, dkbCsv([[...zahlung]]), null);

  await gehe(page, "/bank?konto=alle&filter=alle");
  await page
    .locator(".tx-wrap")
    .filter({ hasText: `Rechnung ${nummer}` })
    .locator(".tx-row")
    .click();
  const panel = page.getByRole("complementary", { name: "Zuordnung" });
  const angebot = panel.getByText(`Die IBAN steht nicht im Kontakt „${name}“.`);
  await expect(angebot).toBeVisible();
  await panel.getByRole("button", { name: "Im Kontakt speichern" }).click();

  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("DE75 5121 0800 1245 1261 99");
  await expect(dialog).toContainText("Prüfe vorher über einen Weg, den du schon kennst");
  await expect(dialog.getByLabel("Weitere Bankverbindung")).toBeChecked();
  await expect(dialog.getByLabel("Kontoinhaber (optional)")).toHaveValue("Weidenhof Holding GmbH");
  await dialog.getByRole("button", { name: "Im Kontakt speichern" }).click();
  await expect(page.getByText(`Die IBAN steht jetzt im Kontakt „${name}“.`)).toBeVisible();
  await expect(angebot).toHaveCount(0);
  // Überwiesen wird weiter an die Hausbank
  expect(await kontakt()).toMatchObject({ iban: "DE89370400440532013000", bankverbindungen: [{ bevorzugt: true }, { iban: zahlung[4], bevorzugt: false }] });
}
