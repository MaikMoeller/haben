import { describe, expect, it } from "vitest";
import { amountError, formatCurrency, formatDeduction, formatEuro, formatEuroKurz, formatHundredths, parseEuro, prozentText, taxOf, toCsv } from "./money.ts";

it("kürzt in Hinweisen nur volle Eurobeträge, ein Cent über der Grenze bleibt sichtbar", () => {
  expect(formatEuroKurz(900_000)).toBe("9.000\u00a0€");
  expect(formatEuroKurz(900_001)).toBe("9.000,01\u00a0€");
});

describe("Hundertstel ohne Einheit", () => {
  it("schreibt Prozent wie Euro mit zwei Nachkommastellen", () => {
    expect(formatHundredths(1950)).toBe("19,50");
    expect(formatHundredths(-0)).toBe("0,00");
  });
});

describe("parseEuro", () => {
  it.each([
    ["1.234,56", 123456],
    ["1234,5", 123450],
    ["0", 0],
    ["12 €", 1200],
    ["-3.000,00", -300000],
    ["−45,90", -4590],
    // Währung vorn oder hinten, auch „EUR“ und mit dem geschützten Leerzeichen aus formatEuro (#1242)
    [" 12,50 € ", 1250],
    ["€ 12,50", 1250],
    ["€12,50", 1250],
    ["12,50 EUR", 1250],
    ["EUR 12,50", 1250],
    [formatEuro(123456), 123456],
    // Ein Punkt mit einer oder zwei Ziffern dahinter ist Dezimaltrenner, mit drei Ziffern Tausenderpunkt
    ["12.50", 1250],
    ["12.5", 1250],
    ["12.34", 1234],
    ["1.500", 150000],
    ["1.234.567", 123456700],
    // Leerzeichen als Tausendertrenner ist eindeutig, wenn danach je drei Ziffern folgen
    ["1 234,56", 123456],
    ["1 234 567 €", 123456700],
    // Auch mit schmalem Leerzeichen (U+2009), etwa aus einem PDF kopiert; bisher schon gelesen
    ["1 234,56", 123456],
    ["12,50 €", 1250],
    // Vorzeichen vorn, auch vor der Währung
    ["+12,50", 1250],
    ["- 12,50 €", -1250],
    ["-€ 12,50", -1250],
    ["€ -12,50", -1250],
    ["–12,50", -1250],
  ])("%j → %i", (input, cents) => {
    expect(parseEuro(input)).toBe(cents);
  });

  it("lehnt lange Eingaben ohne Betrag in kurzer Zeit ab: Die Schnellsuche liest jede Suche damit", () => {
    const start = performance.now();
    for (const input of [`-${" ".repeat(150)}x`, `€${" ".repeat(150)}-x`, `${"1 ".repeat(150)}x`, `12${" ".repeat(150)}x`]) {
      expect(parseEuro(input)).toBeNull();
    }
    expect(performance.now() - start).toBeLessThan(100);
  });

  it("liest „-0,00“ als 0, nicht als −0", () => {
    expect(Object.is(parseEuro("-0,00"), 0)).toBe(true);
  });

  it.each(["", "abc", "1,234", "1.23,00", "€", "12 %", ",50", "12.", "12,", "12,505", "1.234.56", "1,234.56", "99999999999999999999"])(
    "lehnt %j ab",
    (input) => {
      expect(parseEuro(input)).toBeNull();
    },
  );

  it.each(["12€50", "1€2", "12EUR50", "1 2,50", "12 34", "1.234 567", "€ 12,50 €", "--12", "-€-12", "12,50-"])(
    "lehnt %j ab: Währung nur am Rand, Leerzeichen sonst nur zwischen Dreiergruppen, Vorzeichen nur vorn (#1242)",
    (input) => {
      expect(parseEuro(input)).toBeNull();
    },
  );
});

describe("amountError", () => {
  it("meldet einen ungültigen Betrag in einer Form, mit Beispiel aus Cent", () => {
    expect(amountError()).toBe("Trag den Betrag ein, etwa 1.234,56.");
    expect(amountError("den Preis", 12050)).toBe("Trag den Preis ein, etwa 120,50.");
    expect(amountError("einen Betrag über 0", 4990)).toBe("Trag einen Betrag über 0 ein, etwa 49,90.");
    expect(amountError("den Betrag", -12050)).toBe("Trag den Betrag ein, etwa -120,50.");
  });

  it("nennt bei einem Feld, das leer bleiben darf, auch das", () => {
    expect(amountError("die Mahngebühr", 500, { optional: true })).toBe("Trag die Mahngebühr ein, etwa 5,00, oder lass das Feld leer.");
  });
});

describe("formatEuro", () => {
  it("formatiert deutsch", () => {
    expect(formatEuro(2341872).replace(/\s/g, " ")).toBe("23.418,72 €");
  });
});

describe("formatDeduction", () => {
  // Abzugszeilen der Jahresübersicht: Vorsteuer, Einfuhrumsatzsteuer und Vorauszahlungssoll.
  // Der Abzug erscheint negativ, eine Gutschrift in derselben Zeile positiv - sonst rechnet
  // der Leser die Spalte falsch zusammen (#869).
  it("zeigt einen positiven Abzug mit Minus", () => {
    expect(formatDeduction(80000).replace(/\s/g, " ")).toBe("-800,00 €");
  });

  it("zeigt eine negative Vorsteuer ohne Minus", () => {
    expect(formatDeduction(-24552).replace(/\s/g, " ")).toBe("245,52 €");
  });

  it("trägt das Vorzeichen der Abschlusszeile unverändert", () => {
    expect(formatEuro(-5448).replace(/\s/g, " ")).toBe("-54,48 €");
    expect(formatEuro(20000).replace(/\s/g, " ")).toBe("200,00 €");
  });
});

describe("taxOf", () => {
  it("rundet kaufmännisch", () => {
    expect(taxOf(290000, 1900)).toBe(55100);
    expect(taxOf(1, 1900)).toBe(0);
    expect(taxOf(3, 1900)).toBe(1);
    expect(taxOf(-3, 1900)).toBe(-1);
  });
});

describe("prozentText (#2623)", () => {
  it("zeigt ganze Prozente ohne Nachkommastellen", () => {
    expect(prozentText(40)).toBe("40");
    expect(prozentText(100)).toBe("100");
    expect(prozentText(0)).toBe("0");
  });

  it("zeigt Nachkommastellen mit Komma und zwei Stellen", () => {
    expect(prozentText(81.63)).toBe("81,63");
    expect(prozentText(39.98)).toBe("39,98");
    expect(prozentText(0.5)).toBe("0,50");
  });
});

describe("formatCurrency", () => {
  it("schreibt Euro wie formatEuro, eine Fremdwährung mit ihrem Code, beides mit geschütztem Leerzeichen", () => {
    expect(formatCurrency(123456, "EUR")).toBe(formatEuro(123456));
    expect(formatCurrency(123456, "CHF")).toBe("1.234,56\u00a0CHF");
    expect(formatCurrency(-50, "USD")).toBe("-0,50\u00a0USD");
  });
});

describe("toCsv: Formelschutz in Textfeldern", () => {
  it("entschärft einen Zelltext mit führendem Zeilenumbruch wie die übrigen Präfixe", () => {
    // Wie bei den bereits geschützten Zeichen Tab und CR steht das Hochkomma am Anfang des Zelltextes, also vor
    // dem Zeilenumbruch; das Feld wird nach RFC 4180 gequotet, weil es einen Zeilenumbruch enthält.
    expect(toCsv([["\n=2+3"]])).toBe('\ufeff"\'\n=2+3"\r\n');
    expect(toCsv([["\n\n=2+3"]])).toBe('\ufeff"\'\n\n=2+3"\r\n');
  });

  it("lässt bestehende Präfixe, Zahlen, Quoting, BOM und CRLF unverändert", () => {
    expect(toCsv([["=2+3"]])).toBe("\ufeff'=2+3\r\n");
    expect(toCsv([["+cmd"]])).toBe("\ufeff'+cmd\r\n");
    expect(toCsv([["-2+3"]])).toBe("\ufeff'-2+3\r\n");
    expect(toCsv([["@SUM(A1)"]])).toBe("\ufeff'@SUM(A1)\r\n");
    expect(toCsv([["\t=2+3"]])).toBe("\ufeff'\t=2+3\r\n");
    expect(toCsv([["\r=2+3"]])).toBe('\ufeff"\'\r=2+3"\r\n');
    expect(toCsv([["\r\n=2+3"]])).toBe('\ufeff"\'\r\n=2+3"\r\n');
    expect(toCsv([[-500, 12345, "Hallo"]])).toBe("\ufeff-5,00;123,45;Hallo\r\n");
    expect(toCsv([["Rechnung; RE-1"]])).toBe('\ufeff"Rechnung; RE-1"\r\n');
  });
});
