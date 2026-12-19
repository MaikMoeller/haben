import { test } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { SESSION } from "./daten.ts";
import { grundbestandAnlegen } from "./grundbestand/index.ts";

/**
 * Legt den Grundbestand für „mit-daten“ an (e2e/grundbestand) und speichert die Sitzung des Inhabers in SESSION. Die
 * Vorschau der Belegeditoren steht darin angeheftet, wie in jedem Durchlauf mit Browser (vorschauAnheften in daten.ts).
 */
test("Grundbestand anlegen", async ({ playwright, browser, baseURL }) => {
  test.setTimeout(120_000);
  const request = await playwright.request.newContext({ baseURL });
  try {
    await grundbestandAnlegen(request, browser);
    const sitzung = await request.storageState();
    const origins = [{ origin: new URL(baseURL!).origin, localStorage: [{ name: "haben-vorschau", value: "angeheftet" }] }];
    mkdirSync(dirname(SESSION), { recursive: true });
    writeFileSync(SESSION, JSON.stringify({ ...sitzung, origins }, null, 2));
  } finally {
    await request.dispose();
  }
});
