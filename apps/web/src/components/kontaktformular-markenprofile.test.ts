import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/*
 * „Standard“ im Feld „Bevorzugtes Zahlungskonto“ nennt das Konto des Markenprofils (#245, standardIbanFuer). Dafür braucht
 * das Kontaktformular die Profile mit ihrem Konto: Bekommt es Zahlungskonten, aber keine Profile, zeigt „Standard“ die IBAN
 * aus den Firmendaten, obwohl die Rechnungen an den Kunden das Konto seines Profils nehmen (draftSeller).
 */

const src = fileURLToPath(new URL("..", import.meta.url));

function tsxDateien(ordner: string): string[] {
  return readdirSync(ordner, { withFileTypes: true }).flatMap((eintrag) => {
    const pfad = join(ordner, eintrag.name);
    if (eintrag.isDirectory()) return tsxDateien(pfad);
    return eintrag.name.endsWith(".tsx") ? [pfad] : [];
  });
}

/** Je `<ContactForm … />` mit Zahlungskonten: Datei und ob es die Markenprofile bekommt */
function formulareMitKonten(): { datei: string; markenprofile: boolean }[] {
  return tsxDateien(src).flatMap((datei) =>
    [...readFileSync(datei, "utf8").matchAll(/<ContactForm\b[\s\S]*?\/>/g)]
      .map(([element]) => element)
      .filter((element) => /\bbankverbindungen=/.test(element))
      .map((element) => ({ datei: relative(src, datei), markenprofile: /\bmarkenprofile[=\s}]/.test(element) })),
  );
}

describe("Kontaktformular mit Zahlungskonten (#245)", () => {
  it("bekommt überall auch die Markenprofile, damit „Standard“ das Konto des Profils nennt", () => {
    const formulare = formulareMitKonten();
    expect(formulare.length).toBeGreaterThanOrEqual(3);
    expect(formulare.filter((f) => !f.markenprofile).map((f) => f.datei)).toEqual([]);
  });
});
