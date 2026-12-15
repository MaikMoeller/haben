import {
  type Allocation,
  flaecheMoeglich,
  flaechenSatz,
  flaechenTeile,
  flaecheZeileText,
  formatQuantity,
  type Millis,
  parseQuantity,
  prozentText,
} from "@haben/core";

/*
 * Fläche einer Position (#2721, #2812, docs/adr/positionen-allocation.md): Die Unterzeile trägt statt eines
 * Prozentsatzes zwei Flächen als Text, betrieblich und ganz. Den Satz daraus (flaechenSatz, betrieblich aufgerundet)
 * schreibt sie als Prozentsatz in die Unterzeile; die Entnahme rechnet dann wie jeder Prozentsatz (B2). Gespeichert
 * wird die Fläche an der Entnahme (`allocation`). Dieselben Helfer tragen die Zeile im Beleg und im Dauerbeleg.
 */

/** Die zwei Felder der Unterzeile „nach Fläche“: betriebliche und ganze Fläche in qm, wie eingegeben */
export interface FlaecheText {
  business: string;
  total: string;
}

export const LEERE_FLAECHE: FlaecheText = { business: "", total: "" };

/** Die Fläche in Tausendstel; null, solange ein Feld nicht lesbar ist */
export function flaecheLesen(f: FlaecheText): { business: Millis; total: Millis } | null {
  const business = parseQuantity(f.business);
  const total = parseQuantity(f.total);
  return business === null || total === null ? null : { business, total };
}

/** Fehler der Flächen; null, wenn sich daraus ein Privatanteil ergibt */
export function flaecheFehler(f: FlaecheText): string | null {
  const gelesen = flaecheLesen(f);
  if (!gelesen) return "Trag beide Flächen in qm ein, etwa 14,77 von 80,42.";
  if (gelesen.business <= 0) return "Ohne betriebliche Fläche ist alles privat. Wähle dann als Kategorie Privatentnahme.";
  if (gelesen.business >= gelesen.total) return "Die betriebliche Fläche muss kleiner sein als die ganze. Ist alles betrieblich, entferne die Zeile.";
  if (flaechenSatz(gelesen).privat <= 0) return "Aufgerundet ist die Fläche ganz betrieblich. Entferne dann den Privatanteil.";
  return null;
}

/** Fehler der Unterzeile nach Fläche an ihrer Position: erst die Kategorie, dann die Flächen */
export function flaecheZeileFehler(category: string, f: FlaecheText): string | null {
  if (!flaecheMoeglich(category)) return `${flaecheZeileText(category)}. Entferne die Zeile.`;
  return flaecheFehler(f);
}

/** Was eine Änderung der Flächen an der Unterzeile ändert: die Felder und der Prozentsatz daraus (leer, solange er fehlt) */
export function flaecheAendern(f: FlaecheText): { flaeche: FlaecheText; prozent: string } {
  const gelesen = flaecheFehler(f) ? null : flaecheLesen(f);
  return { flaeche: f, prozent: gelesen ? prozentText(flaechenSatz(gelesen).privat) : "" };
}

/** Fürs Speichern; null, solange die Flächen nicht gelten */
export function flaecheAlsAllocation(f: FlaecheText): Allocation | null {
  const gelesen = flaecheFehler(f) ? null : flaecheLesen(f);
  return gelesen ? { kind: "area", ...gelesen } : null;
}

/**
 * Die Zeilen einer Vorlage, wie `entnahmenAusFlaeche` sie braucht: der ganze Betrag der Ausgangsposition und ihr Satz.
 * Eine Unterzeile ohne Ausgangsposition bleibt ohne Betrag.
 */
export function flaechenzeilenDerVorlage(
  zeilen: readonly { parentKey?: string | null | undefined; zeilenKey?: string | undefined; taxRate: number; flaeche?: FlaecheText }[],
  betraege: readonly { net: number; tax: number }[],
): { betrag: { net: number; tax: number } | undefined; flaeche: FlaecheText; taxRate: number }[] {
  return zeilen.map((zeile) => {
    const ausgang = zeile.parentKey ? zeilen.findIndex((z) => z.zeilenKey === zeile.parentKey) : -1;
    return {
      betrag: ausgang < 0 ? undefined : betraege[ausgang],
      flaeche: zeile.flaeche ?? LEERE_FLAECHE,
      taxRate: ausgang < 0 ? zeile.taxRate : zeilen[ausgang]!.taxRate,
    };
  });
}

/**
 * Die Entnahme je Zeile einer Vorlage (#2812, #3035): Die Zeilen eines Steuersatzes mit gleichem Flächensatz sind
 * eine Rundungsgruppe, ihre Entnahmen teilen die Rundung also untereinander; eine andere Fläche rundet für sich.
 * `betrag` ist der ganze Betrag der Ausgangsposition, `null`, solange eine Fläche oder ein Betrag fehlt.
 */
export function entnahmenAusFlaeche(
  zeilen: readonly { betrag: { net: number; tax: number } | undefined; flaeche: FlaecheText; taxRate: number }[],
): ({ net: number; tax: number } | null)[] {
  const ergebnis = zeilen.map((): { net: number; tax: number } | null => null);
  const gruppen = new Map<number, number[]>();
  zeilen.forEach((zeile, i) => {
    const allocation = flaecheAlsAllocation(zeile.flaeche);
    if (!allocation || !zeile.betrag) return;
    gruppen.set(zeile.taxRate, [...(gruppen.get(zeile.taxRate) ?? []), i]);
  });
  for (const gruppe of gruppen.values()) {
    const teile = flaechenTeile(gruppe.map((i) => ({ betrag: zeilen[i]!.betrag!, allocation: flaecheAlsAllocation(zeilen[i]!.flaeche)! })));
    gruppe.forEach((i, k) => {
      ergebnis[i] = teile[k]!.private;
    });
  }
  return ergebnis;
}

/** Aus der gespeicherten Angabe; null bei einer anderen Art */
export function flaecheAusAllocation(a: Allocation | null | undefined): FlaecheText | null {
  if (a?.kind !== "area") return null;
  return { business: formatQuantity(a.business), total: formatQuantity(a.total) };
}
