import {
  activeFooterColumns,
  bekannteLayoutOptionen,
  designWithDefaults,
  isKapitalgesellschaft,
  legalAsColumn,
  legalFooterIssues,
  letterheadDesignInputSchema,
  type LetterheadDesign,
  type LetterheadDesignInput,
  raenderFehler,
} from "@haben/core";
import type { Letterhead } from "@haben/dokumente";
import { eq, sql } from "drizzle-orm";
import { withActor } from "../../db/actor.ts";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import { UserError } from "../../errors.ts";
import { profilBedingung, profilZumSchreiben } from "./markenprofil-zeile.ts";

/** Briefkopf von Rechnungen, Angeboten und Mahnungen: Gestaltung, Logo und Briefpapier aus dem Markenprofil (#245) */

const profiles = schema.letterheadProfiles;

export class AccentColorError extends UserError {}

export class FooterError extends UserError {}

export class BriefpapierRandError extends UserError {}

async function footerIssues(tx: Db | Tx, design: LetterheadDesign): Promise<string[]> {
  const columns = activeFooterColumns(design);
  if (!columns) return [];
  const [company] = await tx.select({ rechtsform: schema.company.rechtsform }).from(schema.company);
  return legalFooterIssues(columns, {
    kapitalgesellschaft: isKapitalgesellschaft(company?.rechtsform ?? "einzelunternehmen"),
    soleTrader: company?.rechtsform === "ek",
    legalAsColumn: legalAsColumn(design),
  });
}

/**
 * Wer die Fußzeile prüft und danach schreibt, nimmt zuerst diese Sperre: Sonst lesen zwei gleichzeitige Änderungen denselben
 * Stand, jede geht für sich, und zusammengeführt stünden 5 Spalten auf dem Blatt
 */
export async function lockFooter(tx: Tx): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('haben.fusszeile'))`);
}

/**
 * Ein Wechsel des Layouts oder der Fassung, der die Pflichtangaben erst zur eigenen Spalte macht, prüft die Fußzeile
 * wie ein Speichern; sonst stünden neben 4 eigenen Spalten 5 auf dem Blatt (#1651)
 */
export async function checkLayoutSwitch(tx: Db | Tx, current: LetterheadDesign, next: LetterheadDesign): Promise<void> {
  if (!legalAsColumn(next) || legalAsColumn(current)) return;
  const issues = await footerIssues(tx, next);
  if (issues.length > 0) throw new FooterError(issues.join(" "));
}

/**
 * Pflichtangaben einer GmbH oder UG in der Fußzeile (#1651): alle Platzhalter oder keiner, als Spalte höchstens 4 Spalten.
 * Nur, wenn die Eingabe die Fußzeile, die Stelle oder das Layout ändert; eine ältere Fußzeile gilt weiter, bis sie gespeichert wird.
 */
async function checkFooter(tx: Tx, changes: LetterheadDesignInput, profil: string | null): Promise<void> {
  const current = await loadDesign(tx, profil);
  // Optionen je Layout zusammengeführt wie beim Speichern
  const next = designWithDefaults({ ...current, ...changes, layoutOptions: { ...current.layoutOptions, ...changes.layoutOptions } });
  if ("footerColumns" in changes || changes.footerCustom === true || "legalPosition" in changes) {
    const issues = await footerIssues(tx, next);
    if (issues.length > 0) throw new FooterError(issues.join(" "));
  } else if (changes.layoutOptions) await checkLayoutSwitch(tx, current, next);
}

/** Ränder neben dem Briefpapier (#665): Beide zusammen müssen dem Inhalt genug Breite lassen, auch wenn die Eingabe nur einen nennt */
async function checkRaender(tx: Tx, changes: LetterheadDesignInput, profil: string | null): Promise<void> {
  if (!("backgroundMarginLeft" in changes) && !("backgroundMarginRight" in changes)) return;
  raenderPruefen({ ...(await loadDesign(tx, profil)), ...changes });
}

/** Wirft mit der Meldung je Seite, wenn sich die Ränder nicht verwenden lassen; auch für die Übernahme aus einer Datei */
export function raenderPruefen(design: LetterheadDesignInput): void {
  const { links, rechts } = raenderFehler(design);
  const fehler = [links && `Rand links: ${links}`, rechts && `Rand rechts: ${rechts}`].filter(Boolean);
  if (fehler.length > 0) throw new BriefpapierRandError(fehler.join(" "));
}

/** Ohne gespeichertes Profil gelten die Vorgaben; Einstellungen, die eine ältere Zeile nicht kennt, ebenso */
export async function loadDesign(q: Db | Tx = db, profil?: string | null): Promise<LetterheadDesign> {
  const [row] = await q.select({ settings: profiles.settings }).from(profiles).where(profilBedingung(profil));
  return designWithDefaults(row?.settings);
}

/**
 * Heutige Gestaltung des Markenprofils (#245) für jedes neu erzeugte PDF, auch für Mahnung und Lieferschein zu älteren
 * Belegen; ohne Angabe das Standardprofil. Schon festgeschriebene PDFs bleiben. profil im Ergebnis nennt die Zeile, aus
 * der alles kommt; withCustomLayout wählt danach das Layout.
 */
export async function loadLetterhead(q: Db | Tx = db, profil?: string | null): Promise<Letterhead> {
  const [row] = await q
    .select({
      id: profiles.id,
      settings: profiles.settings,
      logo: profiles.logo,
      logoFormat: profiles.logoFormat,
      background: profiles.background,
      backgroundFormat: profiles.backgroundFormat,
    })
    .from(profiles)
    .where(profilBedingung(profil));
  const { accent, layouts: _layouts, layoutOptions: _layoutOptions, ...options } = designWithDefaults(row?.settings);
  const logo = row?.logo && row.logoFormat ? { data: new Uint8Array(row.logo), format: row.logoFormat } : undefined;
  const background = row?.background && row.backgroundFormat ? { data: new Uint8Array(row.background), format: row.backgroundFormat } : undefined;
  const image = background && background.format !== "pdf" ? { data: background.data, format: background.format } : undefined;
  const backgroundPdf = background?.format === "pdf" ? background.data : undefined;
  return {
    accent,
    options,
    ...(row ? { profil: row.id } : {}),
    ...(logo ? { logo } : {}),
    ...(image ? { background: image } : {}),
    ...(backgroundPdf ? { backgroundPdf } : {}),
  };
}

/** Ändert ein Markenprofil, ohne Angabe das Standardprofil; was die Eingabe nicht nennt, bleibt. Farben werden groß geschrieben gespeichert */
export async function saveDesign(actor: string, input: LetterheadDesignInput, profil?: string | null): Promise<LetterheadDesign> {
  const parsed = letterheadDesignInputSchema.safeParse(input);
  if (!parsed.success) throw new AccentColorError("Die Gestaltung ist ungültig. Die Akzentfarbe hat die Form #RRGGBB, z. B. #1F6F5C.");
  return withActor(actor, async (tx) => {
    const { layoutOptions, ...input } = parsed.data;
    // Spalten speichern heißt eigene Fußzeile an, null heißt aus; so bleibt die Eingabe von vor #1651 gültig
    const rest: LetterheadDesignInput =
      "footerColumns" in input && !("footerCustom" in input) ? { ...input, footerCustom: input.footerColumns !== null } : input;
    // Eine eigene Farbe gilt ab jetzt statt der des Layouts; „Wie im Layout“ schaltet sie erst ausdrücklich wieder ab
    const changes: LetterheadDesignInput = rest.accent ? { accentFromLayout: false, ...rest, accent: rest.accent.toUpperCase() } : rest;
    const optionen = layoutOptions ? bekannteLayoutOptionen(layoutOptions) : undefined;
    if (optionen) changes.layoutOptions = optionen;
    await lockFooter(tx);
    const id = profil ? await profilZumSchreiben(tx, profil) : null;
    await checkFooter(tx, changes, id);
    await checkRaender(tx, changes, id);
    // In der Datenbank zusammenführen: Lesen und danach Schreiben ließe zwei gleichzeitige Änderungen sich überschreiben.
    // Optionen je Layout zusammenführen: Die Wahl für Atelier überschreibt nicht die für Elegant
    const settings = optionen
      ? sql`letterhead_profiles.settings || ${JSON.stringify(changes)}::jsonb || jsonb_build_object('layoutOptions', coalesce(letterhead_profiles.settings -> 'layoutOptions', '{}'::jsonb) || ${JSON.stringify(optionen)}::jsonb)`
      : sql`letterhead_profiles.settings || ${JSON.stringify(changes)}::jsonb`;
    const [row] = id
      ? await tx.update(profiles).set({ settings, updatedAt: new Date() }).where(eq(profiles.id, id)).returning({ settings: profiles.settings })
      : // Das Standardprofil entsteht beim ersten Speichern mit den Vorgaben von heute
        await tx
          .insert(profiles)
          .values({ name: "Standard", isDefault: true, settings: designWithDefaults(changes) })
          .onConflictDoUpdate({ target: profiles.isDefault, targetWhere: sql`${profiles.isDefault}`, set: { settings, updatedAt: new Date() } })
          .returning({ settings: profiles.settings });
    return designWithDefaults(row?.settings);
  });
}

export async function saveAccentColor(actor: string, color: string, profil?: string | null): Promise<void> {
  await saveDesign(actor, { accent: color }, profil);
}
