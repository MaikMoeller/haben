import { expect, type Page } from "@playwright/test";
import { EIGENE_SEITE, fakeEigeneSeite } from "./daten.ts";
import { bestaetigen } from "./einrichtung.ts";
import { gehe } from "./warten.ts";

const einstellungen = "/einstellungen?bereich=seiten";

export async function eigeneSeitenPruefen(page: Page) {
  await fakeEigeneSeite(page);
  await page.route("https://lager.example/**", (route) =>
    route.fulfill({ contentType: "text/html", body: "<!doctype html><title>Lager</title><h1>Lager</h1>" }),
  );
  await gehe(page, einstellungen);
  const form = page.getByRole("form", { name: "Neue eigene Seite" });
  // Haben selbst im Rahmen hätte die volle Sitzung: abgelehnt
  await form.getByLabel("Name im Menü").fill("Bank");
  await form.getByLabel("Adresse").fill(new URL("/bank", page.url()).href);
  await form.getByRole("button", { name: "Seite hinzufügen" }).click();
  await expect(page.getByText(/muss unter einer anderen Adresse laufen als Haben/).last()).toBeVisible();

  await form.getByLabel("Name im Menü").fill(EIGENE_SEITE.name);
  await form.getByLabel("Adresse").fill(EIGENE_SEITE.url);
  await form.getByRole("button", { name: "Seite hinzufügen" }).click();
  await expect(page.getByText("Seite angelegt. Sie steht jetzt im Menü.")).toBeVisible();
  const menu = page.getByRole("navigation", { name: "Hauptnavigation" }).getByRole("group", { name: "Eigene Seiten" });
  await menu.getByRole("link", { name: EIGENE_SEITE.name }).click();
  await page.waitForURL(/\/seiten\/[0-9a-f-]{36}$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(EIGENE_SEITE.name);
  await expect(page.getByRole("link", { name: "In neuem Tab öffnen" })).toHaveAttribute("href", EIGENE_SEITE.url);
  const frame = page.locator(`iframe[title="${EIGENE_SEITE.name}"]`);
  // Die Seite darf Haben nicht wegnavigieren und bekommt nicht einmal die Adresse von Haben mit
  await expect(frame).toHaveAttribute("sandbox", /allow-scripts/);
  await expect(frame).not.toHaveAttribute("sandbox", /allow-top-navigation/);
  await expect(frame).toHaveAttribute("referrerpolicy", "no-referrer");
  await expect(page.frameLocator(`iframe[title="${EIGENE_SEITE.name}"]`).getByRole("heading", { name: "Offene Bestellungen" })).toBeVisible();

  // Eine zweite Seite anlegen, umbenennen und wieder entfernen
  await gehe(page, einstellungen);
  await form.getByLabel("Name im Menü").fill("Lager");
  await form.getByLabel("Adresse").fill("https://lager.example/");
  await form.getByRole("button", { name: "Seite hinzufügen" }).click();
  await expect(menu.getByRole("link", { name: "Lager" })).toBeVisible();
  await page.getByRole("button", { name: "Lager bearbeiten" }).click();
  const edit = page.getByRole("form", { name: "Lager bearbeiten" });
  await expect(edit.getByLabel("Adresse")).toHaveValue("https://lager.example/");
  await edit.getByLabel("Name im Menü").fill("Abholung");
  await edit.getByRole("button", { name: "Speichern" }).click();
  await expect(menu.getByRole("link", { name: "Abholung" })).toBeVisible();
  await expect(menu.getByRole("link", { name: "Lager" })).toHaveCount(0);
  await page.getByRole("button", { name: "Abholung entfernen" }).click();
  await bestaetigen(page, "Entfernen");
  await expect(page.getByText("Seite entfernt.")).toBeVisible();

  // #636: Eine Seite, die das Einbetten verbietet, erkennt Haben nach der Eingabe und öffnet sie auf Wunsch in einem neuen
  // Tab. Haben selbst unter 127.0.0.1 ist eine andere Herkunft und schickt frame-ancestors 'self'
  const verboten = new URL("/login", page.url());
  verboten.hostname = "127.0.0.1";
  await form.getByLabel("Name im Menü").fill("Paperless");
  await form.getByLabel("Adresse").fill(verboten.href);
  await expect(form.getByLabel("Öffnen")).toHaveText("In Haben, neben dem Menü");
  await expect(form.getByRole("status")).toContainText("Diese Seite verbietet das Einbetten (Content-Security-Policy: frame-ancestors)");
  await form.getByLabel("Öffnen").click();
  await page.getByRole("option", { name: "In neuem Tab" }).click();
  await expect(form.getByRole("status")).toHaveCount(0);
  await form.getByRole("button", { name: "Seite hinzufügen" }).click();
  const paperless = menu.getByRole("link", { name: /^Paperless/ });
  await expect(paperless).toHaveAttribute("href", verboten.href);
  await expect(paperless).toHaveAttribute("target", "_blank");
  const eintrag = page.locator(".history-row").getByRole("link", { name: /^Paperless/ });
  await expect(eintrag).toHaveAttribute("href", verboten.href);
  await expect(eintrag).toHaveAttribute("target", "_blank");
  await expect(eintrag).toHaveAttribute("rel", "noopener noreferrer");
  // Das Symbol zeigt, wohin der Eintrag führt: neuer Tab oder im Rahmen neben dem Menü
  await expect(paperless.locator("svg")).toHaveAttribute("data-icon", "external");
  await expect(menu.getByRole("link", { name: EIGENE_SEITE.name }).locator("svg")).toHaveAttribute("data-icon", "embed");
  // Danach ist das Formular wieder leer, mit der Vorgabe „In Haben“
  await expect(form.getByLabel("Adresse")).toHaveValue("");
  await expect(form.getByLabel("Öffnen")).toHaveText("In Haben, neben dem Menü");
  await expect(paperless).toHaveAccessibleName("Paperless (öffnet in neuem Tab)");
  // Der Hinweis in der Liste der Einstellungen; der Menülink trägt „ (öffnet in neuem Tab)“ nur für Screenreader (1 × 1 px,
  // für Playwright sichtbar), exact schließt ihn aus
  await expect(page.getByText("Öffnet in neuem Tab", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Paperless bearbeiten" }).click();
  await expect(page.getByRole("form", { name: "Paperless bearbeiten" }).getByLabel("Öffnen")).toHaveText("In neuem Tab");
  await page.getByRole("button", { name: "Paperless entfernen" }).click();
  await bestaetigen(page, "Entfernen");
  await expect(page.getByText("Seite entfernt.")).toBeVisible();
  // Bestellungen bleibt für seiten.spec.ts und barrierefreiheit.spec.ts
  await expect(menu.getByRole("link")).toHaveText([EIGENE_SEITE.name]);
  await imSelbenTab(page);
}

async function imSelbenTab(page: Page) {
  const name = "Kundenportal";
  const url = "https://portal.example/";
  await page.route(url, (route) => route.fulfill({ contentType: "text/html", body: "<h1>Kundenportal</h1>" }));
  const form = page.getByRole("form", { name: "Neue eigene Seite" });
  await form.getByLabel("Name im Menü").fill(name);
  await form.getByLabel("Position").click();
  await page.getByRole("option", { name: "Vor der Navigation" }).click();
  await form.getByLabel("Öffnen").click();
  await page.getByRole("option", { name: "Im selben Tab" }).click();
  await form.getByLabel("Adresse").fill(url);
  await form.getByRole("button", { name: "Seite hinzufügen" }).click();
  const nav = page.getByRole("navigation", { name: "Hauptnavigation" });
  const link = nav.getByRole("link", { name });
  const reihenfolge = nav.getByRole("link", { name: /^(Kundenportal|Übersicht)$/ });
  await expect(reihenfolge).toHaveText([name, "Übersicht"]);
  await expect(link.locator("svg")).toHaveAttribute("data-icon", "link");
  const eintrag = page.locator(".history-row").getByRole("link", { name });
  await expect(eintrag).toHaveAttribute("href", url);
  await expect(eintrag).not.toHaveAttribute("target", "_blank");
  await expect(eintrag).toHaveAttribute("rel", "noreferrer");
  await expect(form.getByLabel("Position")).toHaveText("Hinter der Navigation");
  await expect(form.getByLabel("Öffnen")).toHaveText("In Haben, neben dem Menü");

  await nav.getByRole("button", { name: "Seitenleiste einklappen" }).click();
  await nav.getByRole("button", { name: "Eigene Seiten vor der Navigation" }).click();
  await expect(link).toBeFocused();
  await page.keyboard.press("Escape");
  await nav.getByRole("button", { name: "Seitenleiste ausklappen" }).click();

  const desktop = page.viewportSize()!;
  await page.setViewportSize({ width: 375, height: 812 });
  await nav.getByRole("button", { name: "Menü" }).click();
  await expect(reihenfolge).toHaveText([name, "Übersicht"]);
  await link.click();
  await expect(page).toHaveURL(url);
  expect(await page.evaluate(() => document.referrer)).toBe("");
  await page.setViewportSize(desktop);
  await gehe(page, einstellungen);

  await nav.getByRole("button", { name: "Suche", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Befehlspalette" });
  await dialog.getByRole("combobox").fill(name);
  await dialog.getByRole("option", { name: /Kundenportal/ }).click();
  await expect(page).toHaveURL(url);
  expect(await page.evaluate(() => document.referrer)).toBe("");
  await gehe(page, einstellungen);

  await page.getByRole("button", { name: "Kundenportal bearbeiten" }).click();
  const edit = page.getByRole("form", { name: "Kundenportal bearbeiten" });
  await expect(edit.getByLabel("Position")).toHaveText("Vor der Navigation");
  await expect(edit.getByLabel("Öffnen")).toHaveText("Im selben Tab");
  await edit.getByLabel("Position").click();
  await page.getByRole("option", { name: "Hinter der Navigation" }).click();
  await edit.getByLabel("Öffnen").click();
  await page.getByRole("option", { name: "In Haben, neben dem Menü" }).click();
  await edit.getByRole("button", { name: "Speichern" }).click();
  await expect(reihenfolge).toHaveText(["Übersicht", name]);
  await expect(link.locator("svg")).toHaveAttribute("data-icon", "embed");
  await page.getByRole("button", { name: "Kundenportal entfernen" }).click();
  await bestaetigen(page, "Entfernen");
  await expect(link).toHaveCount(0);
}
