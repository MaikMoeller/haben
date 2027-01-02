import { sql, type SQL } from "drizzle-orm";
import type { documents } from "./schema.ts";

/*
 * Vorlagegrundlagen (#3298): Schreiben mit dem Hinweis „angekündigter Abschlag“ oder „Kein Beleg?“ (Vertrag), die an
 * einem Dauerbeleg mit derselben Datei hängen, sind „In Vorlage übernommen“; als kein Buchungsbeleg abgelegte Originale
 * sind „Abgelegt“. Beide bleiben gespeichert `status = 'neu'`. Die Regeln stehen hier als SQL-Text, damit Query-Builder
 * und rohe Abfragen dieselbe Bedingung nutzen; der gemeinsame Fixture-Test prüft sie gegen `belegEinordnung`.
 */

const aliasMuster = /^[a-z_][a-z0-9_]*$/;
const alias = (t: string) => {
  if (!aliasMuster.test(t)) throw new Error(`Ungültiger Tabellen-Alias: ${t}`);
  return t;
};

/** Trennung weg wie `nurZeichen` in beleg-einordnung.ts */
const nurZeichenText = (ausdruck: string) => `regexp_replace(${ausdruck}, '[[:space:]./·-]', '', 'g')`;

/**
 * KI-Auslesung ohne erkannte eigene Ausgangsrechnung, wie `keinBelegSql`: fertig oder — mit `auchLaufend` — wartend,
 * laufend bzw. fehlgeschlagen. Während einer Neuauslesung bleibt die bisherige Auslesung gespeichert, auch wenn die
 * Neuauslesung scheitert (`failExtraction` lässt `extraction` stehen, extraction-queue.ts); der Beleg ist
 * dann schon Vorlagegrundlage oder offenes Original mit Hinweis und darf nicht unbemerkt überschrieben werden (#3386).
 */
const kiAuslesung = (t: string, auchLaufend: boolean) =>
  `${t}.extracted_by = 'ki' and ${auchLaufend ? `${t}.extraction_status in ('fertig', 'wartet', 'laeuft', 'fehler')` : `${t}.extraction_status = 'fertig'`} and (${t}.extraction -> 'eigeneRechnung') is null`;

/**
 * Die Regel aus `belegEinordnung` als SQL: `angekuendigterAbschlag = !keinBeleg && !hatAbrechnung && (kuenftigeForderung || abschlagszahlung)`,
 * `keinBeleg = keinBeleg === true || (kuenftigeForderung && (rechnungsnummer === "" || rechnungsnummer ∈ vertragsnummern))`.
 * Verglichen wird über `nurZeichen` (Leerzeichen, Punkt, Schräge, Mittelpunkt, Bindestrich weg), die Nummer getrimmt und
 * auf 100 Zeichen gekürzt. Gilt nur für eine fertige KI-Auslesung ohne erkannte eigene Ausgangsrechnung, wie `keinBelegSql`.
 */
function einordnungsbedingungen(t: string): { keinBeleg: string; angekuendigterAbschlag: string } {
  const roh = `${t}.extraction`;
  const rn = `left(btrim(coalesce(${roh} ->> 'rechnungsnummer', '')), 100)`;
  const rnSauber = nurZeichenText(rn);
  const kuenftig = `coalesce((${roh} ->> 'kuenftigeForderung')::boolean, false)`;
  const abschlag = `coalesce((${roh} ->> 'abschlagszahlung')::boolean, false)`;
  const flagKeinBeleg = `coalesce((${roh} ->> 'keinBeleg')::boolean, false)`;
  // Abrechnung über einen Zeitraum (#3767): JSON-Objekt mit mindestens einem nicht-null-Wert (nicht-leere Liste),
  // wie `hatAbrechnung` in beleg-einordnung.ts; fehlendes Feld, JSON-null und ein alles-null-Objekt zählen nicht.
  const rohAbrechnung = `${roh} -> 'abrechnung'`;
  const hatAbrechnung = `exists (
    select 1 from jsonb_each(case when jsonb_typeof(${rohAbrechnung}) = 'object' then ${rohAbrechnung} else '{}'::jsonb end) as ab(k, v)
    where jsonb_typeof(v) <> 'null' and (jsonb_typeof(v) <> 'array' or jsonb_array_length(v) > 0))`;
  // Ältere Antworten tragen eine einzelne Nummer als Zeichenkette, seit #3011 eine Liste
  const vertragsliste = `(case jsonb_typeof(${roh} -> 'vertragsnummer')
    when 'string' then jsonb_build_array(${roh} -> 'vertragsnummer')
    when 'array' then ${roh} -> 'vertragsnummer'
    else '[]'::jsonb end)`;
  const nurVertragsnummer = `(${rn} <> '' and ${rnSauber} <> '' and exists (
    select 1 from jsonb_array_elements_text(${vertragsliste}) vnr
    where ${nurZeichenText("vnr")} <> '' and ${nurZeichenText("vnr")} = ${rnSauber}))`;
  const ankuendigung = `(${kuenftig} and (${rn} = '' or ${nurVertragsnummer}))`;
  const keinBeleg = `(${flagKeinBeleg} or ${ankuendigung})`;
  return {
    keinBeleg,
    angekuendigterAbschlag: `(not ${keinBeleg} and not ${hatAbrechnung} and (${kuenftig} or ${abschlag}))`,
  };
}

/** Hinweis „angekündigter Abschlag“ als SQL, dieselbe Entscheidung wie `belegEinordnung`; `auchLaufend` schließt wartende, laufende und fehlgeschlagene Auslesungen ein */
export function angekuendigterAbschlagText(tabelle = "documents", auchLaufend = false): string {
  const t = alias(tabelle);
  return `coalesce((${kiAuslesung(t, auchLaufend)} and ${einordnungsbedingungen(t).angekuendigterAbschlag}), false)`;
}

/** „Kein Beleg?“ (auch Vertrag) als SQL, dieselbe Entscheidung wie `belegEinordnung`; `auchLaufend` schließt wartende, laufende und fehlgeschlagene Auslesungen ein */
export function keinBelegText(tabelle = "documents", auchLaufend = false): string {
  const t = alias(tabelle);
  return `coalesce((${kiAuslesung(t, auchLaufend)} and ${einordnungsbedingungen(t).keinBeleg}), false)`;
}

/**
 * „In Vorlage übernommen“: ungebuchtes Original mit Abschlags- oder Kein-Beleg-Hinweis und Dauerbeleg mit derselben
 * Datei. Wartende, laufende und fehlgeschlagene Auslesungen zählen mit: Die bisherige Auslesung steht noch am Beleg,
 * auch wenn eine Neuauslesung scheitert; er ist also schon gesperrt (#3386).
 */
export function inVorlageText(tabelle = "documents"): string {
  const t = alias(tabelle);
  return `(${t}.status = 'neu' and ${t}.recurring_document_id is null
    and (${angekuendigterAbschlagText(t, true)} or ${keinBelegText(t, true)})
    and exists (select 1 from recurring_documents vorlage where vorlage.sha256 = ${t}.sha256))`;
}

/**
 * Laut Auslesung keine Rechnung eines Lieferanten (#4479): angekündigter Abschlag, „Kein Beleg?“, eigene Ausgangsrechnung oder
 * erhaltene Gutschrift. Auch hier zählt die bisherige Auslesung, solange eine neue wartet, läuft oder gescheitert ist.
 */
function keineRechnungText(tabelle = "documents"): string {
  const t = alias(tabelle);
  const erkannt = `(${t}.extraction -> 'eigeneRechnung') is not null or (${t}.extraction -> 'gutschrift') is not null`;
  return `(${angekuendigterAbschlagText(t, true)} or ${keinBelegText(t, true)} or coalesce(${erkannt}, false))`;
}

/** Vorlagegrundlage: abgelegt oder in Vorlage übernommen (#3298) */
export function vorlagegrundlageText(tabelle = "documents"): string {
  const t = alias(tabelle);
  return `(${t}.abgelegt_am is not null or ${inVorlageText(t)})`;
}

/** Für den Query-Builder: dieselbe Regel mit dem Tabellennamen `documents` */
export const angekuendigterAbschlagSql = (_d: typeof documents, auchLaufend = false): SQL<boolean> =>
  sql<boolean>`${sql.raw(angekuendigterAbschlagText("documents", auchLaufend))}`;
export const keinBelegSql = (_d: typeof documents, auchLaufend = false): SQL<boolean> => sql<boolean>`${sql.raw(keinBelegText("documents", auchLaufend))}`;
export const keineRechnungSql = (_d: typeof documents): SQL<boolean> => sql<boolean>`${sql.raw(keineRechnungText("documents"))}`;
export const inVorlageSql = (_d: typeof documents): SQL<boolean> => sql<boolean>`${sql.raw(inVorlageText("documents"))}`;
export const vorlagegrundlageSql = (_d: typeof documents): SQL<boolean> => sql<boolean>`${sql.raw(vorlagegrundlageText("documents"))}`;

/** Bedingung als roher Ausdruck mit Tabellen-Alias, für `db.execute` und Unterabfragen */
export const inVorlageRaw = (tabelle: string): SQL => sql.raw(inVorlageText(tabelle));
