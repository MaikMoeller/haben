import { expect, type Locator, type Request } from "@playwright/test";
import { axeVerstoesse } from "./einrichtung.ts";
import { fokusAuf } from "./warten.ts";

/** Das Ziel ist sichtbar und frei änderbar. Beim Suchen und Auswählen bleiben die Angaben im Browser. */
export async function pruefeFintsFormular(form: Locator) {
  const page = form.page();
  const suche = form.getByRole("combobox", { name: "Bank (optional)" });
  const blz = form.getByLabel("Bankleitzahl");
  const adresse = form.getByLabel("FinTS-Adresse der Bank");
  // Mit „Weiter“ schließt der Dialog, und das Formular setzt den Fokus selbst; der Dialog holt ihn nicht zurück (#4267)
  await fokusAuf(page, suche);
  // Die Standardfarbe der Platzhalter erreicht im dunklen Modus nur 3,77 : 1.
  const hinweisfarbe = await form
    .locator(".field-hint")
    .first()
    .evaluate((el) => getComputedStyle(el).color);
  for (const feld of [suche, adresse]) {
    const platzhalter = await feld.evaluate((el) => {
      const { color, opacity } = getComputedStyle(el, "::placeholder");
      return { color, opacity };
    });
    expect(platzhalter).toEqual({ color: hinweisfarbe, opacity: "1" });
  }
  await suche.press("Tab");
  await expect(blz).toBeFocused();
  await blz.fill("1203");
  await adresse.fill("http://bank.example/fints");
  await form.getByRole("button", { name: "Verbinden" }).click();
  await expect(form.getByText("Die Bankleitzahl hat acht Ziffern.")).toBeVisible();
  await expect(form.getByText("Die FinTS-Adresse beginnt mit https://.")).toBeVisible();
  await expect(form.getByText("Der Anmeldename fehlt.")).toBeVisible();
  await expect(form.getByText("Die PIN fehlt.")).toBeVisible();
  await expect(blz).toBeFocused();

  await suche.fill("Targo");
  await expect(page.getByRole("option", { name: /TARGOBANK/ })).toContainText("30020900");
  await expect(blz).toHaveValue("1203");
  await expect(adresse).toHaveValue("http://bank.example/fints");
  await suche.press("Enter");
  await expect(blz).toHaveValue("30020900");
  await expect(adresse).toHaveValue("https://fints.targobank.de/travicretail_fints30pintanbroker/FinTs30PinTanHttpGate");
  await expect(blz).not.toHaveAttribute("aria-invalid", "true");
  await expect(adresse).not.toHaveAttribute("aria-invalid", "true");

  await suche.fill("unbekannt");
  await expect(page.getByText(/Keine Bank gefunden/)).toBeVisible();
  await suche.press("Tab");
  await expect(suche).toHaveValue("TARGOBANK");
  await blz.fill("50050201");
  await expect(adresse).toHaveValue("");
  await adresse.fill("https://bank.example/eigener-pfad");
  await suche.fill("50050201");
  await expect(page.getByRole("option", { name: /1822direkt/ })).toContainText("IBAN-BLZ 50050201");
  await suche.press("Tab");
  await expect(adresse).toHaveValue("https://bank.example/eigener-pfad");
  await suche.fill("DE24 5005 0201 0000 0000 00");
  await expect(page.getByRole("option", { name: /1822direkt/ })).toContainText("FinTS-BLZ 50050222");
  await page.getByRole("option", { name: /Frankfurter Sparkasse/ }).click();
  await expect(adresse).toHaveValue("https://banking-hs6.s-fints-pt-hs.de/fints30");

  await zugangEintragen(form);
  const iban = "DE02120300000000202051";
  const anfragen: string[] = [];
  const pruefe = (r: Request) => anfragen.push(r.url(), r.postData() ?? "");
  page.on("request", pruefe);
  try {
    await suche.fill(iban);
    await suche.press("Enter");
    await expect(suche).toHaveValue(/DKB/);
    await expect(blz).toHaveValue("12030000");
    await expect(adresse).toHaveValue("https://fints.dkb.de/fints");
    await zugangLeer(form);
    expect(await axeVerstoesse(page)).toEqual([]);
    expect(anfragen.join(" ")).not.toContain(iban);
  } finally {
    page.off("request", pruefe);
  }

  // Auch eine neue Adresse bei derselben Bankleitzahl ist ein anderes Ziel für die Zugangsdaten.
  await zugangEintragen(form);
  await adresse.fill("https://bank.example/neuer-pfad");
  await expect(blz).toHaveValue("12030000");
  await expect(suche).toHaveValue("");
  await zugangLeer(form);
  await adresse.press("/"); // Beim Weitertippen muss der Hinweis bleiben.
  await zugangLeer(form);
}

async function zugangEintragen(form: Locator) {
  await form.getByLabel("Anmeldename").fill("muster");
  await form.getByLabel("Kunden-ID").fill("kunde");
  await form.getByLabel("PIN").fill("12345");
  await expect(form.getByText(/Gib deine Zugangsdaten erneut ein/)).toHaveCount(0);
}

async function zugangLeer(form: Locator) {
  await expect(form.getByLabel("Anmeldename")).toHaveValue("");
  await expect(form.getByLabel("Kunden-ID")).toHaveValue("");
  await expect(form.getByLabel("PIN")).toHaveValue("");
  await expect(form.getByText(/Gib deine Zugangsdaten erneut ein/)).toHaveAttribute("aria-live", "polite");
}
