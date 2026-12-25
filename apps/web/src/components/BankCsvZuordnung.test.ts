import type { BankCsvMapping } from "@haben/import/bank-zuordnung";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { VorzeichenFeld } from "./BankCsvVorzeichen.tsx";
import { kontoNachladen, mitSpalte, richtungenText, spalteWaehlen, vorzeichenZaehlt, zuordnungNachladen } from "./bank-csv-zuordnung-start.ts";

const RECORDS = [
  { line: 1, cells: ["Buchungstag", "Gegenpartei", "Text", "Betrag"] },
  { line: 2, cells: ["2026-10-01", "Hafen Immobilien", "Miete Oktober", "-1190,00"] },
];

const STORED: BankCsvMapping = {
  header: ["Buchungstag", "Gegenpartei", "Text", "Betrag"],
  columns: {
    bookingDate: 0,
    amount: 3,
    counterpartyName: 1,
    purpose: 2,
  },
  amountFormat: "de",
};

describe("zuordnungNachladen", () => {
  it("übernimmt eine nachträglich geladene Zuordnung am Konto, solange im Dialog nichts geändert wurde", () => {
    const anfang = zuordnungNachladen(null, RECORDS, null, false);
    expect(anfang.saved).toBe(false);

    const nachgeladen = zuordnungNachladen(anfang, RECORDS, STORED, false);
    expect(nachgeladen.saved).toBe(true);
    expect(nachgeladen.mapping.columns.purpose).toBe(2);
  });

  it("überschreibt Änderungen des Nutzers nicht mehr", () => {
    const anfang = zuordnungNachladen(null, RECORDS, null, false);
    const geaendert = { ...anfang, mapping: { ...anfang.mapping, columns: { ...anfang.mapping.columns, purpose: null } }, saved: false };

    const danach = zuordnungNachladen(geaendert, RECORDS, STORED, true);
    expect(danach).toBe(geaendert);
  });

  it("behält den bisherigen Stand, wenn die nachgeladene Zuordnung nicht zur Kopfzeile passt", () => {
    const anfang = zuordnungNachladen(null, RECORDS, null, false);
    const fremd: BankCsvMapping = { ...STORED, header: ["Datum", "Wert"] };

    const danach = zuordnungNachladen(anfang, RECORDS, fremd, false);
    expect(danach).toBe(anfang);
  });

  it("übernimmt eine aktualisierte gespeicherte Zuordnung, wenn der Dialog vor router.invalidate() noch den alten Stand sah", () => {
    const alt = zuordnungNachladen(null, RECORDS, STORED, false);
    expect(alt.saved).toBe(true);
    expect(alt.mapping.columns.purpose).toBe(2);

    const aktualisiert: BankCsvMapping = {
      ...STORED,
      columns: { ...STORED.columns, purpose: null },
    };
    const danach = zuordnungNachladen(alt, RECORDS, aktualisiert, false);
    expect(danach.saved).toBe(true);
    expect(danach.mapping.columns.purpose).toBeNull();
  });
});

describe("Vorzeichen umkehren im Dialog (#521)", () => {
  const umgekehrt: BankCsvMapping = { ...STORED, invertSign: true };

  it("steht nur zur Wahl, solange weder Richtung noch Soll oder Haben zugeordnet sind", () => {
    expect(vorzeichenZaehlt(STORED)).toBe(true);
    for (const key of ["direction", "debit", "credit"] as const) {
      expect(vorzeichenZaehlt({ ...STORED, columns: { ...STORED.columns, [key]: 2 } })).toBe(false);
    }
  });

  it("fällt weg, sobald eine Spalte dazukommt, mit der es sich ausschließt, und kommt nicht unbemerkt zurück", () => {
    for (const key of ["direction", "debit", "credit"] as const) {
      const mitSpalteDazu = mitSpalte(umgekehrt, key, 2);
      expect(mitSpalteDazu).toMatchObject({ columns: { [key]: 2 }, invertSign: false });
      expect(mitSpalte(mitSpalteDazu, key, null).invertSign).toBe(false);
    }
  });

  it("bleibt bei jeder anderen Änderung stehen, auch wenn der Betrag kurz ohne Spalte ist", () => {
    expect(mitSpalte(umgekehrt, "purpose", null)).toEqual({ ...umgekehrt, columns: { ...umgekehrt.columns, purpose: null } });
    expect(mitSpalte(mitSpalte(umgekehrt, "amount", null), "amount", 3)).toEqual(umgekehrt);
  });
});

describe("Ansagen zum Vorzeichen im Dialog (#521)", () => {
  const start = { headerRow: 0, mapping: { ...STORED, invertSign: true }, saved: true };

  it("merkt sich, dass ein gesetzter Haken mit der neuen Spalte entfällt, bis das Vorzeichen wieder zählt", () => {
    const mitRichtung = spalteWaehlen(start, "direction", 2);
    expect(mitRichtung).toMatchObject({ saved: false, umkehrenEntfallen: true, mapping: { invertSign: false, columns: { direction: 2 } } });
    // Weitere Änderungen lassen den Hinweis stehen
    expect(spalteWaehlen(mitRichtung, "purpose", null).umkehrenEntfallen).toBe(true);
    expect(spalteWaehlen(mitRichtung, "direction", null).umkehrenEntfallen).toBe(false);
  });

  it("sagt nichts, wenn kein Haken gesetzt war oder er bleibt", () => {
    expect(spalteWaehlen({ ...start, mapping: STORED }, "direction", 2).umkehrenEntfallen).toBe(false);
    expect(spalteWaehlen(start, "purpose", null)).toMatchObject({ umkehrenEntfallen: false, mapping: { invertSign: true } });
  });

  it("nennt Ausgänge und Eingänge, damit ein umgekehrtes Vorzeichen auch ohne Blick auf die Beträge auffällt", () => {
    expect(richtungenText([-100, 200, -300])).toBe("2 Ausgänge, 1 Eingang");
    expect(richtungenText([100, -200, 300])).toBe("1 Ausgang, 2 Eingänge");
    expect(richtungenText([100])).toBe("0 Ausgänge, 1 Eingang");
  });
});

describe("Hinweise unter „Vorzeichen umkehren“ (#521)", () => {
  const html = (props: { geaendert?: boolean; entfallen?: boolean; mapping?: BankCsvMapping }) =>
    renderToStaticMarkup(createElement(VorzeichenFeld, { mapping: STORED, geaendert: false, entfallen: false, onInvertSign: () => {}, ...props }));

  it("hält die Live-Region leer bereit, damit der Screenreader einen neuen Hinweis ansagt", () => {
    expect(html({})).toContain('aria-live="polite"></div>');
    expect(html({})).toContain("Vorzeichen umkehren");
  });

  it("zeigt den Haken so, wie er in der Zuordnung steht", () => {
    expect(html({})).not.toMatch(/<input[^>]* checked/);
    expect(html({ mapping: { ...STORED, invertSign: true } })).toMatch(/<input[^>]* checked/);
  });

  it("warnt im Warnton, ohne den früheren Import falsch zu nennen, und führt zur Doku", () => {
    const warnung = html({ geaendert: true });
    expect(warnung).toMatch(/aria-live="polite"><div class="banner">/);
    expect(warnung).toContain("Schon importierte Umsätze ändert Haben nicht");
    expect(warnung).toContain("stell die Einstellung wieder zurück");
    expect(warnung).toContain('href="https://haben.app/bank-spaltenzuordnung.html#mit-falschem-vorzeichen-importiert"');
  });

  it("sagt mit Richtung, dass der Haken entfällt, und zeigt ihn nicht mehr", () => {
    const mitRichtung = html({ entfallen: true, mapping: { ...STORED, columns: { ...STORED.columns, direction: 2 } } });
    expect(mitRichtung).not.toContain("checkbox");
    expect(mitRichtung).toContain("„Vorzeichen umkehren“ entfällt");
  });
});

describe("kontoNachladen", () => {
  it("wählt das Konto nach, sobald die verzögert geladene Kontenliste es enthält", () => {
    const anfang = kontoNachladen("", "konto-1", [], false);
    expect(anfang).toBe("");
    expect(kontoNachladen(anfang, "konto-1", [{ id: "konto-1" }], false)).toBe("konto-1");
  });

  it("überschreibt keine manuell gewählte Kontenauswahl, wenn die Liste eintrifft", () => {
    expect(kontoNachladen("konto-2", "konto-1", [{ id: "konto-1" }, { id: "konto-2" }], true)).toBe("konto-2");
  });

  it("wartet weiter, wenn das gewählte Konto noch nicht in der Liste ist", () => {
    expect(kontoNachladen("", "konto-1", [{ id: "konto-2" }], false)).toBe("");
  });
});
