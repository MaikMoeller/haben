import type { BwaZeileBetraege } from "./bwa-ansicht.ts";
import { sichtbareZeilen } from "./bwa-ansicht.ts";
import type { BwaForm, BwaKennzahl } from "./bwa-kennzahlen.ts";
import type { BwaNachweisZeile } from "./bwa-nachweis.ts";
import { BWA_PLAN_FORM43, type PlanHerkunftBestandteil } from "./bwa-plan-vergleich.ts";
import { bwaKumuliertText, bwaZeitraumText, type Vergleich, type Zeitraum } from "./bwa-zeitraum.ts";
import type { KleinunternehmerImZeitraum } from "./kleinunternehmer-stand.ts";
import type { Kontenrahmen, Versteuerung } from "./kontenplan.ts";
import { toCsv, type BasisPoints, type Cents } from "./money.ts";

/*
 * Export der BWA als CSV und PDF (#1635): genau die Ansicht der Seite (Zeitraum, Vergleich, leere Zeilen), dazu ein Kopf mit
 * Firma, Gewinnermittlung, Kontenrahmen, Versteuerung, Zeitraum, Vergleich und Stand, die Hinweise der Seite und der
 * Kontennachweis (bwa-nachweis.ts). Texte für Kopf und Hinweise stehen hier einmal, für CSV, PDF und Seite.
 */

/** Eine Zeile der BWA mit den Werten der Seite (BwaZeileWerte im Server) */
export interface BwaExportZeile extends BwaZeileBetraege {
  key: string;
  label: string;
  abweichung: { betrag: Cents; prozent: BasisPoints | null } | null;
  anteil: BasisPoints | null;
}

export interface BwaExport {
  form: BwaForm;
  firma: string;
  kontenrahmen: Kontenrahmen;
  versteuerung: Versteuerung;
  kleinunternehmer: KleinunternehmerImZeitraum;
  zeitraum: Zeitraum;
  kumuliert: Zeitraum;
  vergleichArt: Vergleich;
  vergleich: Zeitraum | null;
  vergleichKumuliert: Zeitraum | null;
  /** Tag, an dem die Zahlen gelten */
  stand: string;
  zeilen: readonly BwaExportZeile[];
  /** Wie „Leere Zeilen anzeigen“: auch Zeilen, die in allen Spalten 0 sind */
  leer: boolean;
  kennzahlen: { zeitraum: readonly BwaKennzahl[]; vergleich: readonly BwaKennzahl[] | null };
  /** Warum der Vergleich entfällt oder was dabei zu beachten ist */
  vergleichHinweise: readonly string[];
  /** Woraus die Planbeträge je BWA-Zeile bestehen; nur beim aktiven Planvergleich */
  planHerkunft?: Readonly<Record<string, readonly PlanHerkunftBestandteil[]>>;
  /** Sätze zu Unvollständigem im Zeitraum (unvollstaendigText) */
  unvollstaendig: readonly string[];
  afaAnteilig: boolean;
  nachweis: readonly BwaNachweisZeile[];
}

export const BWA_TITEL: Record<BwaForm, string> = { form43: "Einnahmen-Ausgaben-BWA", form01: "Kurzfristige Erfolgsrechnung" };

/** Ein Satz, was die BWA ist und woraus sie rechnet; auf der Seite über der Tabelle */
export const BWA_ERKLAERUNG: Record<BwaForm, string> = {
  form43:
    "Eigene Auswertung von Haben nach dem Aufbau der DATEV-Form 43, keine Auswertung von DATEV. Nach Zahlungsdatum wie die EÜR (§ 4 Abs. 3, § 11 EStG), Einnahmen mit Umsatzsteuer, Ausgaben mit Vorsteuer.",
  form01:
    "Eigene Auswertung von Haben nach dem Aufbau der DATEV-Form 01, keine Auswertung von DATEV. Periodengerecht nach Buchungsdatum wie die GuV, aus den Salden der Konten; Abschlussbuchungen, die noch fehlen, fehlen auch hier.",
};

/** Worauf sich die Spalte „Anteil“ bezieht */
export const BWA_ANTEIL: Record<BwaForm, string> = {
  form43: "Erlöse in % der Summe der Erlöse, Kosten in % der Summe der Kosten",
  form01: "Leistung und Material in % der Gesamtleistung, Kostenarten in % der Gesamtkosten",
};

export const BWA_AFA_ANTEILIG = "Abschreibungen anteilig aus dem Anlagenverzeichnis; gebucht wird zum Jahresende.";

const GEWINNERMITTLUNG: Record<BwaForm, string> = {
  form43: "Einnahmen-Überschuss-Rechnung (§ 4 Abs. 3 EStG)",
  form01: "Bilanzierung (§ 242 HGB)",
};

const KLEINUNTERNEHMER = "Kleinunternehmer (§ 19 UStG)";

const datumText = (iso: string) => iso.split("-").reverse().join(".");

const VERGLEICH: Record<Vergleich, string> = { vorjahr: "Vorjahreszeitraum", vorperiode: "Vorperiode", plan: "Plan", keiner: "Kein Vergleich" };

/** Ein Zeitraum ausgeschrieben mit seinen Tagen, „März 2026 (01.03.2026–31.03.2026)“; von–bis nur einmal */
function mitTagen(z: Zeitraum): string {
  const text = bwaZeitraumText(z);
  const tage = `${datumText(z.von)}–${datumText(z.bis)}`;
  return text === tage ? tage : `${text} (${tage})`;
}

/** Bei Kleinunternehmern steht der Status statt Ist oder Soll. Beim Wechsel im Zeitraum ohne Ist oder Soll: `versteuerung` gilt nur für das letzte Jahr */
function versteuerungText({ versteuerung, kleinunternehmer }: Pick<BwaExport, "versteuerung" | "kleinunternehmer">): string {
  if (kleinunternehmer === "ganz") return KLEINUNTERNEHMER;
  if (kleinunternehmer === "teils") return `zeitweise ${KLEINUNTERNEHMER}, sonst Regelbesteuerung`;
  return versteuerung === "soll" ? "Soll (vereinbarte Entgelte)" : "Ist (vereinnahmte Entgelte)";
}

/** Vergleich im Kopf; entfällt der gewählte, sagen die Hinweise, warum */
function vergleichText({ vergleichArt, vergleich }: BwaExport): string {
  if (vergleich) return `${VERGLEICH[vergleichArt]}: ${mitTagen(vergleich)}`;
  return vergleichArt === "keiner" ? VERGLEICH.keiner : `${VERGLEICH[vergleichArt]} entfällt, siehe Hinweise`;
}

/** Kopf der Datei: je Angabe Bezeichnung und Wert */
export function bwaKopf(e: BwaExport): { label: string; wert: string }[] {
  return [
    { label: "Firma", wert: e.firma || "–" },
    { label: "Gewinnermittlung", wert: GEWINNERMITTLUNG[e.form] },
    { label: "Kontenrahmen", wert: e.kontenrahmen },
    { label: "Versteuerung", wert: versteuerungText(e) },
    { label: "Zeitraum", wert: mitTagen(e.zeitraum) },
    { label: "Kumuliert", wert: mitTagen(e.kumuliert) },
    { label: "Vergleich", wert: vergleichText(e) },
    { label: "Stand", wert: `${datumText(e.stand)}, vorläufig: spätere Buchungen ändern die Zahlen` },
  ];
}

/** Hinweise am Ende: zum Vergleich, Unvollständiges im Zeitraum, dann die anteilige AfA */
export const bwaHinweise = (e: BwaExport): string[] => [...e.vergleichHinweise, ...e.unvollstaendig, ...(e.afaAnteilig ? [BWA_AFA_ANTEILIG] : [])];

/** Die Erläuterung der Form, mit Plan bei Form 43 dazu, was mit ihm vergleichbar ist */
export const bwaErklaerung = (form: BwaForm, mitPlan: boolean): string =>
  mitPlan && form === "form43" ? `${BWA_ERKLAERUNG.form43} ${BWA_PLAN_FORM43}` : BWA_ERKLAERUNG[form];

/** Ob die Auswertung mit dem Plan vergleicht; entfällt der Vergleich, nicht */
export const mitPlanvergleich = (e: Pick<BwaExport, "vergleichArt" | "vergleich">): boolean => e.vergleichArt === "plan" && e.vergleich !== null;

/** Kopf der Vergleichsspalte, „Mär 2025“ oder „Plan Mär 2026“; null ohne Vergleich */
export function bwaVergleichText(e: Pick<BwaExport, "vergleichArt" | "vergleich">): string | null {
  if (!e.vergleich) return null;
  return `${mitPlanvergleich(e) ? "Plan " : ""}${bwaZeitraumText(e.vergleich, true)}`;
}

export interface BwaSpalten {
  zeitraum: string;
  vergleich: string | null;
  /** Über oder unter Plan */
  richtung: string | null;
  kumuliert: string;
  vergleichKumuliert: string | null;
  offen: string | null;
}

/** Die Spalten für Seite und Export: Zeitraum mit Anteil, Vergleich mit Abweichung, kumuliert (beim Vorjahr und Plan auch dort) */
export function bwaSpalten(e: Pick<BwaExport, "zeitraum" | "kumuliert" | "vergleichArt" | "vergleich" | "vergleichKumuliert">): BwaSpalten {
  const mitPlan = mitPlanvergleich(e);
  const vergleichKumuliert = e.vergleichKumuliert && bwaKumuliertText(e.vergleichKumuliert);
  return {
    zeitraum: bwaZeitraumText(e.zeitraum, true),
    vergleich: bwaVergleichText(e),
    richtung: mitPlan ? "Zum Plan" : null,
    kumuliert: bwaKumuliertText(e.kumuliert),
    vergleichKumuliert: mitPlan && vergleichKumuliert ? `Plan ${vergleichKumuliert.replace("Kumuliert", "kumuliert")}` : vergleichKumuliert,
    offen: mitPlan ? "Noch offen im Jahr" : null,
  };
}

/** Die Zeilen, die die Seite mit derselben Wahl zeigt */
export const bwaExportZeilen = (e: BwaExport): BwaExportZeile[] => sichtbareZeilen(e.zeilen, e.leer);

export interface BwaPlanHerkunftZeile {
  zeile: string;
  herkunft: string;
  bezeichnung: string;
  betrag: Cents;
}

/** Alle Planbestandteile in der Reihenfolge der exportierten BWA-Zeilen; innerhalb einer Zeile bleibt ihre Reihenfolge erhalten */
export function bwaPlanHerkunft(e: BwaExport): BwaPlanHerkunftZeile[] {
  if (!mitPlanvergleich(e)) return [];
  return bwaExportZeilen(e).flatMap((z) =>
    (e.planHerkunft?.[z.key] ?? []).map((teil) => ({
      zeile: z.label,
      herkunft: teil.herkunft,
      bezeichnung: teil.bezeichnung || "–",
      betrag: teil.betrag,
    })),
  );
}

/**
 * Zeitraum in Dateinamen nach dem Schema aus #2535, für BWA, Kassenbuch, Saldenliste und Kontenblatt: „2026“, „2026-03“ oder
 * „2026-Q1“, wenn er genau ein Kalenderjahr, ein Monat oder ein Quartal ist, sonst beide Tage: „2026-01-15-bis-2026-02-10“
 */
export function zeitraumImDateinamen(z: Zeitraum): string {
  const [vj, vm, vt] = z.von.split("-").map(Number) as [number, number, number];
  const [bj, bm, bt] = z.bis.split("-").map(Number) as [number, number, number];
  const ganzeMonate = vt === 1 && bt === new Date(Date.UTC(bj, bm, 0)).getUTCDate() && vj === bj;
  if (ganzeMonate && vm === 1 && bm === 12) return String(vj);
  if (ganzeMonate && vm === bm) return z.von.slice(0, 7);
  if (ganzeMonate && (vm - 1) % 3 === 0 && bm === vm + 2) return `${vj}-Q${(vm + 2) / 3}`;
  return `${z.von}-bis-${z.bis}`;
}

const leer = "";

/** Bezeichnung einer Zeile ohne führendes „+ “ der Überleitung: sonst setzte der Formelschutz von toCsv ein Hochkomma davor */
const csvLabel = (label: string) => label.replace(/^\+ /, "");

/**
 * Die BWA als eine CSV-Datei (wie euerToCsv: Semikolon, Dezimalkomma ohne Tausenderpunkt, UTF-8 mit BOM): oben der Kopf,
 * dann die Tabelle der Seite, die Kennzahlen, der Kontennachweis und am Ende die Hinweise, je Teil mit eigener Kopfzeile und
 * durch eine Leerzeile getrennt; im Kontennachweis nennt die Spalte „Zeile“ die Zeile der BWA. Prozente in Hundertsteln wie Beträge („12,50“ für 12,5 %), ohne Wert leer.
 */
export function bwaToCsv(e: BwaExport): string {
  const rows: (string | Cents | BasisPoints)[][] = [[`BWA ${bwaZeitraumText(e.zeitraum)}`, BWA_TITEL[e.form]]];
  for (const k of bwaKopf(e)) rows.push([k.label, k.wert]);

  const s = bwaSpalten(e);
  const wert = (v: number | null | undefined) => v ?? leer;
  rows.push(
    [],
    [
      "Position",
      `${s.zeitraum} (EUR)`,
      "Anteil (%)",
      ...(s.vergleich ? [`${s.vergleich} (EUR)`, "Abweichung (EUR)", "Abweichung (%)"] : []),
      ...(s.richtung ? [s.richtung] : []),
      `${s.kumuliert} (EUR)`,
      ...(s.vergleichKumuliert ? [`${s.vergleichKumuliert} (EUR)`] : []),
      ...(s.offen ? [`${s.offen} (EUR)`] : []),
    ],
  );
  for (const z of bwaExportZeilen(e))
    rows.push([
      csvLabel(z.label),
      z.betrag,
      wert(z.anteil),
      ...(s.vergleich ? [wert(z.vergleich), wert(z.abweichung?.betrag), wert(z.abweichung?.prozent)] : []),
      ...(s.richtung ? [z.plan?.richtung?.text ?? leer] : []),
      z.kumuliert,
      ...(s.vergleichKumuliert ? [wert(z.vergleichKumuliert)] : []),
      ...(s.offen ? [wert(z.plan?.offen)] : []),
    ]);

  const herkunft = bwaPlanHerkunft(e);
  if (herkunft.length > 0) {
    rows.push([], ["Planherkunft"], ["Zeile", "Herkunft", "Bezeichnung", "Plan (EUR)"]);
    for (const teil of herkunft) rows.push([csvLabel(teil.zeile), teil.herkunft, teil.bezeichnung, teil.betrag]);
  }

  rows.push([], ["Kennzahl", `${s.zeitraum} (%)`, ...(s.vergleich ? [`${s.vergleich} (%)`] : []), "Berechnung"]);
  for (const k of e.kennzahlen.zeitraum) {
    const vgl = e.kennzahlen.vergleich?.find((v) => v.key === k.key);
    rows.push([k.label, wert(k.wert), ...(s.vergleich ? [wert(vgl?.wert)] : []), k.erklaerung]);
  }

  rows.push([], ["Zeile", "Konto", "Bezeichnung", `${s.zeitraum} (EUR)`, "Vermerk"]);
  for (const z of e.nachweis) {
    const label = csvLabel(z.label);
    for (const p of z.posten) rows.push([label, p.konto ?? leer, p.bezeichnung, p.betrag, p.vermerk ?? leer]);
    for (const p of z.davon) rows.push([label, leer, `davon ${p.bezeichnung}`, p.betrag, p.vermerk ?? leer]);
  }

  rows.push(
    [],
    ["Hinweise"],
    ["Erläuterung", bwaErklaerung(e.form, mitPlanvergleich(e))],
    ["Anteil", `${BWA_ANTEIL[e.form]}.`],
    ...bwaHinweise(e).map((h) => ["Hinweis", h]),
  );
  return toCsv(rows);
}
