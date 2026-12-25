import { einzelBilanzgewinn } from "./bilanzgewinn.ts";
import { abgabeNichtErsetzt } from "./abgabe-stand.ts";
import { kleinunternehmerAbzuege } from "./euer-ku.ts";
import { isEinzelunternehmen, gewinnermittlungImJahr } from "@haben/core";
import { euerTotals, euerUstUmgliedern, type ElsterClient, type ElsterResult, type EuerFigures } from "@haben/elster";
import { and, desc, eq } from "drizzle-orm";
import type { Betrieb } from "../kostenstellen/index.ts";
import {
  afaBuchenStand,
  iabEuerWerte,
  jahrespauschaleBetrag,
  listAssets,
  pendingLeasedVehicles,
  afaPlanFehlerFeld,
  tagespauschaleAusschluss,
} from "../buchhaltung/index.ts";
import { kleinunternehmerForYear, missingAnnualFields, loadCompany, versteuerungForYear, type CompanyField } from "../stammdaten/index.ts";
import { db, schema } from "../../db/index.ts";
import {
  betriebeZumFesthalten,
  euerAbgegebeneJahre,
  euerForYear,
  euerJeBetrieb,
  lohnZahlungenUmJahreswechsel,
  umsatzsteuerVorjahreUmJahreswechsel,
  UST_ZAHLUNGEN_BETRIEBE,
  ustZahlungenZumEinfrieren,
  vorauszahlungVorjahrHinweis,
  zehnTageKennzeichen,
} from "../auswertungen/index.ts";
import { SPERRE, uebermitteln } from "../elster/index.ts";

import { AnnualError } from "./fehler.ts";
import { erklaerteZeilen } from "./zeilenwerte.ts";
import { abgabeImVerlauf, gesendeteEuerWerte, iabBerichtigungNoetig, jahreserklaerungAbgabe, submissions } from "./abgaben.ts";
import { abgabeBetrieb, euerAbgabeModus, imBetrieb } from "./euer-abgabe-betrieb.ts";
import { euerBetriebeStand } from "./euer-betriebe-stand.ts";
import { privateMovements } from "./entnahmen-einlagen.ts";
import { arbeitszimmerNebenPauschale, aveuerAnlagen, euerFigures } from "./euer-figuren.ts";
import { euerYearJeBetrieb } from "./euer-betriebe.ts";
import { abweichungHinweis, betriebIssues, companyDataIssues, einkunftsartIssues, taetigkeitIssues, yearIssues } from "./erklaerung-hinweise.ts";
import { annualXml, type Checked } from "./erklaerung-xml.ts";
import { estGewinnIssues, type EstGewinn } from "./est-gewinn.ts";
import { euerIssues } from "./euer-hinweise.ts";
import { sammelpostenHinweise, sammelpostenMischungImJahr } from "./sammelposten-mischung.ts";
import type { AnnualForm, AnnualSubmitOptions, EuerYear, Issue } from "./typen.ts";
import { ustIssues, ustYear, type UstYear } from "./ust-erklaerung.ts";

// ------------------------------------------------------------------ Anlage EÜR

/** Die Anlage EÜR des Jahres; mit `betrieb` (id, nur bei eingeschalteten Betrieben, #484) die dieses Betriebs, sonst die gemeinsame */
export async function euerYear(year: number, betrieb?: string): Promise<EuerYear> {
  if (betrieb !== undefined) return euerYearJeBetrieb(year, betrieb);
  const [euer, movements, assets, lohnUmJahreswechsel, ustUmJahreswechsel, vorauszahlungHinweis, zehnTage, iab, ausschluss] = await Promise.all([
    euerForYear(year),
    privateMovements(year),
    listAssets(year),
    lohnZahlungenUmJahreswechsel(year),
    umsatzsteuerVorjahreUmJahreswechsel(year),
    vorauszahlungVorjahrHinweis(year),
    zehnTageKennzeichen(year),
    iabEuerWerte(year),
    tagespauschaleAusschluss(year),
  ]);
  // Die EÜR trägt Belege UND Pauschale auf dem Arbeitszimmer; der Betrag der Pauschale trennt beide
  const pauschaleArbeitszimmer = await jahrespauschaleBetrag(year);
  // Negative Umsatzsteuer zwischen Zahlung und Erstattung umgliedern, damit Anzeige und Übermittlung gleich sind (#933)
  const roheFiguren: EuerFigures = { ...arbeitszimmerNebenPauschale(euerFigures(euer), pauschaleArbeitszimmer), ...movements, ...iab.figures };
  const kuAbzuege = await kleinunternehmerAbzuege(year, euer.importKuAbzuege);
  if (kuAbzuege !== undefined) roheFiguren.kleinunternehmerAbzuege = kuAbzuege;
  const { figures, umgliederungen: ustUmgliederung } = euerUstUmgliedern(roheFiguren, year);
  const anlagen = aveuerAnlagen(assets);

  const pendingAssets = assets.filter((a) => a.pending).length;
  const pendingVehicles = await pendingLeasedVehicles(year);
  return {
    year,
    figures,
    ...euerTotals(figures, ausschluss.betrag),
    tagespauschaleAusschluss: ausschluss,
    jahrespauschale: pauschaleArbeitszimmer,
    anlagen,
    pendingAssets,
    ...afaPlanFehlerFeld(assets),
    pendingVehicles,
    offeneIabPruefungen: iab.offeneIabPruefungen,
    offeneIabReste: iab.offeneIabReste,
    lohnUmJahreswechsel,
    ustUmJahreswechsel,
    vorauszahlungHinweis,
    importHinweise: euer.importHinweise ?? [],
    zehnTage,
    ustUmgliederung,
  };
}

// ------------------------------------------------------------------ Übersicht und Übermittlung

export async function annualOverview(year: number, today: string) {
  const company = await loadCompany();
  const [ust, history, mischungen] = await Promise.all([ustYear(year), submissions(year), sammelpostenMischungImJahr(year)]);
  // Mit eingeschalteten Betrieben geht die Anlage EÜR je Betrieb; ein Jahr mit gemeinsamer Abgabe bleibt gemeinsam (euer-abgabe-betrieb.ts)
  const modus = await euerAbgabeModus(year);
  const bilanz = gewinnermittlungImJahr(company, year) === "bilanz";
  const jeBetrieb = modus.gemeinsam || bilanz ? null : await euerJeBetrieb(year);
  // Ein Jahr, das je Betrieb abgegeben ist, bleibt je Betrieb; sind die Betriebe danach ausgeschaltet, gibt es keine Abgabe mehr dafür.
  // Ist es nach dem Stand der Abgaben vollständig abgegeben (euerAbgegebeneJahre), bleibt nichts zu tun, und die Karte gilt als abgegeben.
  const betriebeAus = !bilanz && modus.jeBetrieb && !jeBetrieb;
  const alleAbgegeben = betriebeAus && (await euerAbgegebeneJahre(db, year)).has(year);
  const betriebeAusIssues: Issue[] = !betriebeAus
    ? []
    : alleAbgegeben
      ? [{ tone: "hinweis", text: `Die Anlage EÜR ${year} ist je Betrieb abgegeben; die Anlagen der Betriebe stehen im Verlauf.` }]
      : [
          {
            tone: "fehler",
            text: `Die Anlage EÜR ${year} gibst du je Betrieb ab, für mindestens einen ist sie schon abgegeben. Schalte mehrere Betriebe wieder ein, um die übrigen abzugeben.`,
            link: "/einstellungen",
            bereich: "konten",
          },
        ];
  const euer = await euerYear(year);
  const steuergewinn = isEinzelunternehmen(company.rechtsform) && gewinnermittlungImJahr(company, year) === "bilanz" ? await einzelBilanzgewinn(year) : euer;
  // Eine Zeile für alles, was in den Firmendaten fehlt; die Anlage EÜR nennt dazu Einkunftsart und Art des Betriebs
  const base = (weitere: CompanyField[] = []) => [...yearIssues(year, today), ...companyDataIssues(company, weitere)];
  // Eine außerhalb von Haben abgegebene Erklärung zählt als erledigt und trägt ihren Betrag (Umsatzsteuer: Abschlusszahlung, EÜR: Gewinn)
  const { sent: ustAbgabe, submitted: ustVermerk } = abgabeImVerlauf(history, "ust", null);
  const { sent: euerAbgabe, submitted: euerVermerk } = abgabeImVerlauf(history, "euer", null);
  // Je Betrieb vollständig abgegeben, Betriebe ausgeschaltet: Der Stand der Karte ist der der letzten Abgabe (mit Habens Gewinn des Jahres statt des Betrags des Betriebs)
  const letzteAbgabe = alleAbgegeben ? history.find((h) => h.form === "euer" && h.betriebId && h.ok && (h.kind === "send" || h.kind === "vermerk")) : undefined;
  const letzte = letzteAbgabe && abgabeImVerlauf(history, "euer", letzteAbgabe.betriebId);
  const euerStand = letzte
    ? { sent: letzte.sent, submitted: letzte.submitted && { ...letzte.submitted, amount: euer.gewinn } }
    : { sent: euerAbgabe, submitted: euerVermerk };
  const iabBerichtigung = euerAbgabe ? iabBerichtigungNoetig(await gesendeteEuerWerte(euerAbgabe.id), euer.figures) : false;
  // Ein Vermerk „außerhalb von Haben abgegeben“ nimmt den Meldungen zu Habens leerem Jahr den Grund (#869)
  const [ustZeilen, euerZeilen] = await Promise.all([erklaerteZeilen(ustVermerk?.id ?? null), erklaerteZeilen(euerVermerk?.id ?? null)]);
  const kleinunternehmer = await kleinunternehmerForYear(year);
  /*
   * Die Summenzeilen der Seite zeigen nach einem Vermerk die erklärte Zahl (#1076): Habens eigene Rechnung kennt die
   * Veranlagung nicht, und in einem Jahr ohne Buchungen kehrt sie sogar das Vorzeichen um (0,00 - erklärtes Soll).
   * Die gerechneten Werte bleiben daneben stehen, weil vermerkPruefung und der Abweichungshinweis sie brauchen.
   */
  const ustAnzeige = {
    vorauszahlungen: ustZeilen.vorauszahlungen ?? ust.figures.vorauszahlungen,
    abschluss: ustZeilen.abschluss ?? ust.abschluss,
    ausVermerk: { vorauszahlungen: ustZeilen.vorauszahlungen !== undefined, abschluss: ustZeilen.abschluss !== undefined },
  };
  // Je Betrieb trägt die Gesamtzeile keine Abgabe: Übermittlung und Vermerk gehören zu den Betrieben
  const betriebe = jeBetrieb ? await euerBetriebeStand(year, today, jeBetrieb, history, base(), mischungen) : null;
  return {
    year,
    ust: {
      ...ust,
      issues: [...base(), ...ustIssues(kleinunternehmer, ust, year, { vermerkt: ustVermerk !== null }), ...abweichungHinweis("ust", ustZeilen, ustVermerk)],
      // Kleinunternehmer geben ab 2024 keine Umsatzsteuererklärung mehr ab (§ 18 Abs. 3 UStG), wie in den Fristen
      geschuldet: !kleinunternehmer || year < 2024,
      sent: ustAbgabe,
      submitted: ustVermerk,
      erklaert: ustZeilen,
      anzeige: ustAnzeige,
    },
    euer: {
      ...euer,
      issues: [
        ...base(betriebe ? [] : missingAnnualFields(company)),
        // Nur wenn die Firmendaten in eine Anlage EÜR gehen: nicht je Betrieb und nicht im Bilanzjahr
        ...(bilanz || modus.jeBetrieb ? [] : taetigkeitIssues(company)),
        ...betriebeAusIssues,
        ...euerIssues(euer, { vermerkt: euerVermerk !== null }),
        ...sammelpostenHinweise(mischungen, year),
        ...abweichungHinweis("euer", euerZeilen, euerVermerk),
      ],
      sent: euerStand.sent,
      // Für den Knopf am Fehler zur fehlenden AfA (#2884)
      afaBuchen: euer.pendingAssets + euer.pendingVehicles > 0 ? await afaBuchenStand(year, today) : null,
      iabBerichtigung,
      submitted: euerStand.submitted,
      erklaert: euerZeilen,
      betriebe,
    },
    // Nur im Einzelunternehmen: Der Gewinn einer GbR steht in der Feststellung, eine GmbH oder UG zahlt keine Einkommensteuer
    est: isEinzelunternehmen(company.rechtsform)
      ? ({
          einkunftsart: company.einkunftsart,
          taetigkeit: company.taetigkeit,
          gewinn: steuergewinn.gewinn,
          gewinnermittlung: gewinnermittlungImJahr(company, year),
          uebergang: "uebergang" in steuergewinn ? steuergewinn.uebergang : 0,
          betriebe: betriebe?.map((b) => ({ name: b.betrieb.name, einkunftsart: b.betrieb.einkunftsart, gewinn: b.gewinn })) ?? null,
          issues: [
            ...estGewinnIssues(company, steuergewinn, year, today, betriebe !== null),
            // Ohne Anlage EÜR steht der Hinweis hier
            ...(bilanz ? sammelpostenHinweise(mischungen, year) : []),
            ...(jeBetrieb?.zuordnung.betriebe.filter((b) => betriebe?.some((s) => s.betrieb.id === b.id)).flatMap(einkunftsartIssues) ?? []),
          ],
        } satisfies EstGewinn)
      : null,
    history,
    versteuerung: await versteuerungForYear(year),
    rechtsform: company.rechtsform,
    gewinnermittlung: gewinnermittlungImJahr(company, year),
  };
}

/**
 * Prüft oder übermittelt eine Jahreserklärung über das ELSTER-Gateway; jeder Versuch wird mit XML und Werten gespeichert.
 * Mit eingeschalteten Betrieben geht die Anlage EÜR je Betrieb (`options.betriebId`), unter einer Sperre je Formular und Jahr,
 * nicht je Betrieb: Sonst sähe eine gemeinsame Abgabe die laufende oder unklare eines Betriebs nicht.
 */
export function submitAnnual(actor: string, form: AnnualForm, year: number, client: ElsterClient, options: AnnualSubmitOptions): Promise<ElsterResult> {
  return uebermitteln(client, {
    actor,
    sperre: SPERRE.jahreserklaerung(form, year),
    vorgang: options.kind,
    herstellerId: options.herstellerId,
    pin: options.pin,
    vorbereiten: ({ test, herstellerId }) => prepare(form, year, options, test, herstellerId),
    abgabe: jahreserklaerungAbgabe,
  });
}

/** Unter der Sendesperre: Prüfungen, schon übermittelt?, XML und die gespeicherten Werte */
async function prepare(form: AnnualForm, year: number, options: AnnualSubmitOptions, test: boolean, herstellerId: string) {
  const betrieb = await abgabeBetrieb(form, year, options.betriebId);
  const betriebId = betrieb?.id ?? null;
  const s = schema.annualSubmissions;
  const dieseAbgabe = and(eq(s.form, form), eq(s.year, year), imBetrieb(betriebId));
  // Eine außerhalb von Haben abgegebene Erklärung ersetzt die Echtübermittlung; beides zugleich wäre eine doppelte Abgabe
  if (options.kind === "send") {
    const [vermerkt] = await db
      .select({ id: s.id })
      .from(s)
      .where(and(dieseAbgabe, eq(s.kind, "vermerk")));
    if (vermerkt) throw new AnnualError("Die Erklärung ist außerhalb von Haben abgegeben; eine Übermittlung aus Haben ist nicht mehr vorgesehen.");
  }
  const checked = await checkAnnual(form, year, options.today, betrieb);
  const [already] = await db
    .select({ id: s.id })
    .from(s)
    .where(and(dieseAbgabe, eq(s.kind, "send"), eq(s.ok, true), abgabeNichtErsetzt))
    .orderBy(desc(s.createdAt), desc(s.id))
    .limit(1);
  if (options.berichtigung) {
    if (form !== "euer" || !already) throw new AnnualError("Es gibt keine übermittelte Anlage EÜR für diese Berichtigung.");
    if (!iabBerichtigungNoetig(await gesendeteEuerWerte(already.id), (checked.data as EuerYear).figures)) {
      throw new AnnualError("Seit der letzten Übermittlung haben sich keine IAB-Werte geändert.");
    }
  } else if (already && options.kind === "send") {
    throw new AnnualError("Diese Erklärung ist schon übermittelt. Eine Berichtigung geht über das ELSTER-Portal.");
  }
  const { xml, daten } = await annualXml(form, year, checked, test, herstellerId);
  // Mit eingeschalteten Betrieben hält die Anlage EÜR fest, wie die Zahlungen ans Finanzamt verteilt sind (betriebe-ust-einfrieren.ts)
  // und, außer bei einer Berichtigung, welche Betriebe für das Jahr zählen (betriebe-des-jahres.ts)
  const betriebe = form === "euer" ? await ustZahlungenZumEinfrieren(year) : null;
  const stand = options.berichtigung ? {} : await betriebeZumFesthalten(db, year, betriebId);
  const figures = { ...daten, ...(betriebe && { [UST_ZAHLUNGEN_BETRIEBE]: betriebe }), ...stand };
  return { xml, daten: { form, year, betriebId, betriebName: betrieb?.name, figures, correctsId: options.berichtigung ? already!.id : null } };
}

/** Firmendaten und Werte des Jahres (mit `betrieb`: die Anlage EÜR dieses Betriebs); Fehler aus den Prüfungen brechen ab */
export async function checkAnnual(form: AnnualForm, year: number, today: string, betrieb: Betrieb | null = null): Promise<Checked> {
  const company = await loadCompany();
  if (form !== "ust" && company.rechtsform === "gbr") {
    throw new AnnualError("Für die GbR stehen die Anlage EÜR und der Gewinn je Gesellschafter unter Feststellung zur Übernahme nach Mein ELSTER bereit.");
  }
  // Eine Kapitalgesellschaft bilanziert und zahlt Körperschaftsteuer: keine Anlage EÜR
  if (form !== "ust" && gewinnermittlungImJahr(company, year) === "bilanz") {
    throw new AnnualError("Im Bilanzjahr gibt es keine Anlage EÜR.");
  }
  const data = form === "ust" ? await ustYear(year) : await euerYear(year, betrieb?.id);
  const formIssues = form === "ust" ? ustIssues(await kleinunternehmerForYear(year), data as UstYear, year) : euerIssues(data as EuerYear);
  // Einkunftsart und Art des Betriebs stehen mit Betrieben am Betrieb, nicht in den Firmendaten
  const ausFirmendaten = form === "euer" && !betrieb;
  const firma = [...companyDataIssues(company, ausFirmendaten ? missingAnnualFields(company) : []), ...(ausFirmendaten ? taetigkeitIssues(company) : [])];
  const issues = [...yearIssues(year, today), ...firma, ...(betrieb ? betriebIssues(betrieb) : []), ...formIssues].filter((i) => i.tone === "fehler");
  if (issues.length > 0) throw new AnnualError(issues.map((i) => i.text).join(" "));
  return { company, data, betrieb };
}
