import { ART_DES_BETRIEBS_MAX, formatEuro, kalenderjahr } from "@haben/core";
import { ERSTES_ERKLAERUNGSJAHR } from "@haben/elster";
import type { Betrieb } from "../kostenstellen/index.ts";
import { companyIssuesWithField, type Company, type CompanyField } from "../stammdaten/index.ts";
import type { Issue } from "./typen.ts";

/**
 * Was in den Firmendaten fehlt, als ein Hinweis mit Link in die Firmendaten statt einer Zeile je Feld. `weitere`: Felder,
 * die nur diese Erklärung braucht (missingAnnualFields).
 */
export function companyDataIssues(company: Company, weitere: CompanyField[] = []): Issue[] {
  return companyIssuesWithField(company, weitere).map(({ text, feld }) => ({ tone: "fehler", text, link: "/einstellungen", bereich: "firma", feld }));
}

/** Warnung zu einem Betrieb, mit Link in die Betriebe der Einstellungen; `betrieb` führt dort zum Betrieb (#484) */
const betriebFehler = (betrieb: Betrieb, text: string): Issue => ({ tone: "fehler", text, link: "/einstellungen", bereich: "konten", betrieb: betrieb.id });

/** Fehlt dem Betrieb die Einkunftsart? Sie braucht die Anlage EÜR ebenso wie die Einkommensteuer (Anlage S, G oder L) */
export const einkunftsartIssues = (betrieb: Betrieb): Issue[] =>
  betrieb.einkunftsart ? [] : [betriebFehler(betrieb, `Die Einkunftsart von „${betrieb.name}“ fehlt; die Anlage EÜR braucht sie.`)];

/** Was an einem Betrieb für die Anlage EÜR fehlt oder nicht passt: Einkunftsart und die Länge des Namens, mit Link zum Betrieb in den Einstellungen (#484) */
export function betriebIssues(betrieb: Betrieb): Issue[] {
  // Der Name ist in der Anlage EÜR die Art des Betriebs (E6000017)
  const laenge = [...betrieb.name.trim()].length;
  return [
    ...einkunftsartIssues(betrieb),
    ...(laenge > ART_DES_BETRIEBS_MAX
      ? [
          betriebFehler(
            betrieb,
            `Der Name von „${betrieb.name}“ ist für die Anlage EÜR zu lang (${laenge} von ${ART_DES_BETRIEBS_MAX} Zeichen), er steht dort als Art des Betriebs; kürze ihn.`,
          ),
        ]
      : []),
  ];
}

export function yearIssues(year: number, today: string): Issue[] {
  if (year < ERSTES_ERKLAERUNGSJAHR) return [{ tone: "fehler", text: `Jahreserklärungen sendet Haben ab ${ERSTES_ERKLAERUNGSJAHR}.` }];
  // Erst nach dem Veranlagungszeitraum, dem Kalenderjahr, auch bei abweichendem Wirtschaftsjahr (#2880)
  if (year >= kalenderjahr(today)) return [{ tone: "fehler", text: "Die Erklärung lässt sich erst nach Ablauf des Jahres übermitteln.", laufend: true }];
  return [];
}

/**
 * Weicht die erklärte Schlusszeile vom Betrag des Vermerks ab, sagt die Seite das als Hinweis (#997). Gesperrt
 * wird nichts: Was beim Finanzamt liegt, steht im Übermittlungsprotokoll.
 */
export function abweichungHinweis(form: "ust" | "euer", zeilen: Record<string, number>, vermerk: { amount: number | null } | null): Issue[] {
  const erklaert = zeilen[form === "ust" ? "abschluss" : "gewinn"];
  if (erklaert === undefined || !vermerk || vermerk.amount === null || erklaert === vermerk.amount) return [];
  const zeile = form === "ust" ? "Abschlusszahlung" : "Gewinn";
  return [
    {
      tone: "hinweis",
      text: `Im Übermittlungsprotokoll steht eine ${zeile} von ${formatEuro(erklaert)}, der Vermerk nennt ${formatEuro(vermerk.amount)}.`,
    },
  ];
}
