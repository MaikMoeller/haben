import { fehlendeJahre } from "../jahressperre.ts";
import { formatEuro } from "../money.ts";
import { minijob } from "./minijob.ts";
import { KEINE, mitSummen, type NichtUnterstuetzteMerkmale, type SvBeitraege, type SvEingabe, type SvErgebnis } from "./typen.ts";
import { SV_2025, SV_2026, type SvJahr, type SvJahreswerte } from "./werte.ts";

export type {
  Anteile as SvAnteile,
  GesellschafterGeschaeftsfuehrer as SvGesellschafterGeschaeftsfuehrer,
  Minijob as SvMinijob,
  SvBeitraege,
  SvEingabe,
  SvErgebnis,
} from "./typen.ts";
export type { SvJahreswerte } from "./werte.ts";

/**
 * Beiträge zur Sozialversicherung für einen Monat, mit Jahressperre wie bei der Lohnsteuer: Für ein Jahr ohne
 * hinterlegte Rechengrößen und Sätze rechnet Haben nicht, auch nicht mit denen des Vorjahres. Falsche Beiträge
 * schuldet der Arbeitgeber nach (§ 28e SGB IV).
 */
const SV_JAHRE: Readonly<Record<number, SvJahr>> = { 2025: SV_2025, 2026: SV_2026 };

/** Jahre mit hinterlegten Werten */
export const SOZIALVERSICHERUNG_JAHRE: readonly number[] = Object.keys(SV_JAHRE).map(Number);

/** Werte und Quellen eines Jahres, oder null, wenn es nicht hinterlegt ist */
export const sozialversicherungJahr = (jahr: number): SvJahr | null => SV_JAHRE[jahr] ?? null;

type Fehler = Extract<SvErgebnis, { ok: false }>;
const fehler = (grund: Fehler["grund"], meldung: string): Fehler => ({ ok: false, grund, meldung });

const ganzNichtNegativ = (n: number) => Number.isSafeInteger(n) && n >= 0;

/** Wertebereich der Eingaben; gibt die erste Beanstandung zurück */
function pruefe(e: SvEingabe): string | null {
  const pruefungen: [boolean, string][] = [
    [ganzNichtNegativ(e.entgelt), "Das Entgelt muss ein ganzer, nicht negativer Betrag in Cent sein"],
    [e.einmalzahlung === undefined || ganzNichtNegativ(e.einmalzahlung), "Die Einmalzahlung muss ein ganzer, nicht negativer Betrag in Cent sein"],
    [e.svTage === undefined || (Number.isInteger(e.svTage) && e.svTage >= 1 && e.svTage <= 30), "Die SV-Tage müssen eine ganze Zahl von 1 bis 30 sein"],
  ];
  return pruefungen.find(([gilt]) => !gilt)?.[1] ?? null;
}

const NICHT_UNTERSTUETZT: Record<keyof NichtUnterstuetzteMerkmale, string> = {
  mehrfachbeschaeftigung: "Mehrfachbeschäftigung",
  kurzfristig: "kurzfristige Beschäftigung",
  auszubildend: "Auszubildende",
  privathaushalt: "Minijob im Privathaushalt",
  einmalzahlung: "Einmalzahlung",
  svTage: "Teilmonat",
};

/** Gesetzte Merkmale, die Haben nicht rechnet; 0, false und 30 SV-Tage zählen nicht */
function nichtUnterstuetzt(e: SvEingabe): string[] {
  const gesetzt = (Object.keys(NICHT_UNTERSTUETZT) as (keyof NichtUnterstuetzteMerkmale)[]).filter((name) => {
    const wert = e[name];
    if (name === "svTage") return wert !== undefined && wert !== 30;
    return wert !== undefined && wert !== false && wert !== 0;
  });
  return gesetzt.map((name) => NICHT_UNTERSTUETZT[name]);
}

/** Entgelt passt nicht zur Personengruppe */
function grenzeVerletzt(e: SvEingabe, w: SvJahreswerte): string | null {
  const grenze = formatEuro(w.geringfuegigkeitsgrenze);
  if (e.personengruppe === "minijob" && e.entgelt > w.geringfuegigkeitsgrenze) return `Ein Minijob endet bei ${grenze} im Monat`;
  return null;
}

/** Gesellschafter-Geschäftsführer ohne SV-Pflicht: keine Beiträge, keine Umlagen (siehe `GesellschafterGeschaeftsfuehrer`) */
const ohneSv = (): SvBeitraege =>
  mitSummen({
    personengruppe: "ggf",
    bemessung: { kvPv: 0, rvAv: 0, arbeitnehmer: null },
    kv: KEINE,
    kvZusatz: KEINE,
    pv: KEINE,
    rv: KEINE,
    av: KEINE,
    umlagen: { u1: 0, u2: 0, insolvenzgeld: 0 },
    pauschsteuer: 0,
  });

/**
 * Arbeitnehmer- und Arbeitgeberanteile zur Sozialversicherung, Umlagen und Minijob-Pauschsteuer für einen
 * Lohnzahlungszeitraum (Monat) des Jahres. Fehler kommen als Wert zurück: ein Jahr ohne Werte, ein Fall, den
 * Haben nicht rechnet, oder eine Eingabe außerhalb des Wertebereichs.
 */
export function sozialversicherung(jahr: number, eingabe: SvEingabe): SvErgebnis {
  if (eingabe.personengruppe === "beschaeftigt") return fehler("nicht-unterstuetzt", "Bitte extern abrechnen.");
  const sv = SV_JAHRE[jahr];
  if (!sv) return fehler("nicht-hinterlegt", `Die Sozialversicherungswerte ${jahr} sind noch nicht hinterlegt.`);
  const ungueltig = pruefe(eingabe) ?? grenzeVerletzt(eingabe, sv.werte);
  if (ungueltig) return fehler("ungueltig", `${ungueltig}.`);
  const offen = nichtUnterstuetzt(eingabe);
  if (offen.length > 0) return fehler("nicht-unterstuetzt", `Sozialversicherung mit ${offen.join(", ")} ist nicht unterstützt.`);
  return { ok: true, ...(eingabe.personengruppe === "ggf" ? ohneSv() : minijob(eingabe, sv.werte)) };
}

/** Jahre, deren Werte am Tag `heute` fehlen: das laufende Jahr (siehe `fehlendeJahre`) */
export function fehlendeSozialversicherungJahre(heute: Date): number[] {
  return fehlendeJahre(heute, SOZIALVERSICHERUNG_JAHRE);
}
