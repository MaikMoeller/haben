import { addMonthsAnchored, MONTHS } from "@haben/core";
import { expect, type Page, test } from "@playwright/test";
import { testClient } from "../src/server/test-db-client.ts";
import { currentDay, SESSION } from "./daten.ts";
import { databaseUrlFuer } from "./durchlaeufe.ts";
import { axeVerstoesse } from "./einrichtung.ts";
import { HANDY } from "./kopfzeile.ts";
import { pickOption } from "./pick-option.ts";
import { planSperre } from "./plan-sperre.ts";
import { gehe, mitServerAufrufen } from "./warten.ts";

/*
 * Rest des Plans in der Liquiditätsvorschau (#3933): den Rest im nächsten Monat als „geschätzt“ sehen, zum Plan und dort den
 * Steuersatz ändern, hell und dunkel, am Handy. Der Plan kommt aus SQL: Der Grundbestand hat keine Umsätze, aus denen er schätzt. Was vom Plan abgeht, rechnen
 * packages/core/src/liquiditaet-planwerte.test.ts und server/modules/liquiditaet/planwerte.test.ts.
 */

test.use({ storageState: SESSION });
planSperre(test, "allein");

/** Der nächste Monat liegt immer ganz in der Vorschau; sein Jahr lässt sich planen */
const MONAT = addMonthsAnchored(currentDay(), 1, 1);
const JAHR = Number(MONAT.slice(0, 4));
const POSTEN = `Umsatzerlöse, Rest für ${MONTHS[Number(MONAT.slice(5, 7)) - 1]} ${JAHR}`;
const VORSCHAU = `/auswertungen/liquiditaet?horizont=6m&zeitraum=${MONAT}`;

/** 50.000 € Umsatz im Monat: mehr als alles Offene im Grundbestand, damit immer ein Rest bleibt */
async function planAnlegen() {
  const sql = testClient(databaseUrlFuer(), { max: 1 });
  const betraege = Array<number>(12).fill(5_000_000);
  try {
    const [plan] = await sql<{ id: string }[]>`
      insert into business_plans (fiscal_year, period_from, period_to, basis_from, basis_to, distribution, adjustment, adjustments)
      values (${JAHR}, ${`${JAHR}-01-01`}, ${`${JAHR}-12-31`}, ${`${JAHR - 1}-01-01`}, ${`${JAHR - 1}-12-31`}, 'gleichmaessig', 0, '{}') returning id`;
    await sql`insert into business_plan_values (plan_id, cost_type, source, base_amounts, amounts)
      values (${plan!.id}, 'erloese', 'vorjahr', ${betraege}, ${sql.json(betraege)})`;
  } finally {
    await sql.end();
  }
}

async function planLoeschen(page: Page) {
  await gehe(page, `/auswertungen/planung?jahr=${JAHR}`);
  await page.getByRole("button", { name: "Plan löschen" }).click();
  await mitServerAufrufen(page, () => page.getByRole("dialog").getByRole("button", { name: "Plan löschen" }).click());
}

test("Liquidität: Der Rest des Plans steht als „geschätzt“ im Verlauf, mit dem Steuersatz aus der Planung", async ({ page }) => {
  await planAnlegen();
  const satz = page.getByRole("combobox", { name: "Steuersatz Umsatzerlöse" });
  try {
    const zeile = page.locator(".liq-posten").getByRole("row").filter({ hasText: POSTEN });
    const betrag = async () => {
      await gehe(page, VORSCHAU);
      await expect(zeile).toContainText("geschätzt");
      const text = await zeile.getByRole("cell").last().textContent();
      return Number(text!.replace(/[^\d,-]/g, "").replace(",", "."));
    };
    const mit19 = await betrag();
    await zeile.getByRole("link").click();
    await expect(page).toHaveURL(new RegExp(`/auswertungen/planung\\?jahr=${JAHR}$`));

    await gehe(page, `/auswertungen/planung?jahr=${JAHR}&zeile=erloese`);
    await expect(satz).toHaveText(/^19\s%/);
    await mitServerAufrufen(page, () => pickOption(satz, "7 %"));
    await expect(page.getByRole("status").filter({ hasText: /^Umsatzerlöse: Steuersatz 7\s% gespeichert\.$/ })).toBeVisible();
    await expect(satz).toHaveText(/^7\s%/);
    expect((await betrag()) / mit19).toBeCloseTo(1.07 / 1.19, 3);

    await page.setViewportSize(HANDY);
    // Am Handy wählt man im Blatt; danach steht der Fokus wieder auf der Auswahl
    await gehe(page, `/auswertungen/planung?jahr=${JAHR}&zeile=erloese`);
    await mitServerAufrufen(page, () => pickOption(satz, "0 %"));
    await expect(satz).toHaveText(/^0\s%/);
    await expect(satz).toBeFocused();
    for (const modus of ["hell", "dunkel"]) {
      await page.evaluate((m) => localStorage.setItem("haben-modus", m), modus);
      for (const [adresse, element] of [
        [VORSCHAU, zeile],
        [`/auswertungen/planung?jahr=${JAHR}&zeile=erloese`, satz],
      ] as const) {
        await gehe(page, adresse);
        const box = (await element.boundingBox())!;
        expect(box.x, `${adresse} ${modus}`).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width, `${adresse} ${modus}`).toBeLessThanOrEqual(HANDY.width);
        expect(await axeVerstoesse(page)).toEqual([]);
      }
    }
  } finally {
    await planLoeschen(page);
  }
});
