import type { Cents } from "@haben/core";
import type { Company } from "../stammdaten/index.ts";
import { yearIssues } from "./erklaerung-hinweise.ts";
import type { EuerYear, Issue } from "./typen.ts";

/**
 * Was die Einkommensteuer aus den Büchern braucht: Einkunftsart, Tätigkeit und Gewinn für Anlage S bzw. G (#2739).
 * Die Erklärung selbst gibt man in Mein ELSTER ab; die Erweiterung trägt genau diese Werte ein (mein-elster.ts).
 */
export interface EstGewinn {
  einkunftsart: "gewerbe" | "selbstaendig" | null;
  taetigkeit: string;
  /** Steuerlicher Gewinn nach der Gewinnermittlung des jeweiligen Jahres. */
  gewinn: Cents;
  gewinnermittlung: "euer" | "bilanz";
  /** Im Gesamtgewinn enthalten, nur im Wechseljahr; keine automatische Verteilung (R 4.6 EStR). */
  uebergang: Cents;
  /** Mit eingeschalteten Betrieben der Gewinn je Betrieb; die Einkommensteuer trägt ihn je Betrieb ein (#484), das Kopieren des Gesamtgewinns entfällt */
  betriebe: { name: string; einkunftsart: "gewerbe" | "selbstaendig" | null; gewinn: Cents }[] | null;
  issues: Issue[];
}

/** Was fehlt, damit der Gewinn stimmt und Haben weiß, in welche Anlage er gehört */
export function estGewinnIssues(
  company: Company,
  euer: Pick<EuerYear, "offeneIabReste" | "offeneIabPruefungen" | "pendingAssets" | "pendingVehicles">,
  year: number,
  today: string,
  /** Mit eingeschalteten Betrieben steht die Einkunftsart am Betrieb (betriebIssues) */
  jeBetrieb = false,
): Issue[] {
  const issues: Issue[] = yearIssues(year, today);
  if (!company.einkunftsart && !jeBetrieb) {
    issues.push({
      tone: "fehler",
      text: "Einkunftsart fehlt; ohne sie weiß Haben nicht, ob der Gewinn in Anlage G oder S gehört.",
      link: "/einstellungen",
      bereich: "firma",
      feld: "einkunftsart",
    });
  }
  // Mein ELSTER schreibt Anlagen je Person mit Namen in die Überschrift; daran erkennt die Erweiterung die Anlage
  const a = company.taxpayer.a;
  if (!a?.vorname.trim() || !a.name.trim()) {
    issues.push({
      tone: "fehler",
      text: "Vor- und Nachname fehlen; die Erweiterung erkennt die Anlage in Mein ELSTER am Namen.",
      link: "/einstellungen",
      bereich: "persoenlich",
    });
  }
  if (euer.offeneIabReste > 0)
    issues.push({ tone: "fehler", text: "Offene Investitionsabzugsbeträge mit abgelaufener Frist sind im Abzugsjahr zu korrigieren.", link: "/anlagen" });
  if (euer.offeneIabPruefungen > 0) issues.push({ tone: "fehler", text: "Beim Investitionsabzugsbetrag fehlen Angaben zur Prüfung.", link: "/anlagen" });
  if (euer.pendingAssets + euer.pendingVehicles > 0) {
    issues.push({ tone: "fehler", text: "AfA bzw. Privatnutzung des Jahres ist noch nicht gebucht; der Gewinn wäre falsch.", link: "/anlagen" });
  }
  return issues;
}
