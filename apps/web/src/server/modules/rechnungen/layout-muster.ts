import type { LayoutRef } from "@haben/core";
import {
  dunningPdfData,
  kenntPflichtangabenFelder,
  musterMahnung,
  musterRechnung,
  pdfData,
  type RenderClient,
  type RenderedSheet,
  renderJob,
  templateInputs,
} from "@haben/dokumente";
import { eq } from "drizzle-orm";
import { db, schema } from "../../db/index.ts";
import {
  backgroundInfo,
  backgroundPreview,
  customLayoutJob,
  dataForVersion,
  fontsForRender,
  LayoutError,
  LayoutRenderError,
  layoutRenderer,
  loadCompany,
  loadDesign,
  loadLetterhead,
  logoInfo,
  rendererFor,
  typstMeldung,
} from "../stammdaten/index.ts";
import { draftSeller } from "./invoice-document.ts";

/*
 * Musteransicht der Layouts (#2057): Von jedem Layout ein Blatt mit einer Beispielrechnung, bevor man es wählt. Der
 * Briefkopf kommt von der Gestaltung des Nutzers, alles andere sind Beispieldaten (musterRechnung, musterMahnung in
 * @haben/dokumente); es gibt nichts zu speichern. Nicht blockierend: Das Blatt entsteht beim ersten Ansehen und bleibt
 * zwischengespeichert, bis die Gestaltung, das Logo, das Briefpapier, die Firma oder die Schriften sich ändern.
 */

/** Ein gesetztes Muster: dasselbe Blatt wie in der Belegvorschau, ohne Text für die Suche */
export type LayoutMuster = RenderedSheet;

/** Höchste Zahl gemerkter Muster; genug für alle eingebauten und eigenen Layouts je Optionen-Stand */
const MAXIMUM = 24;

const zwischenspeicher = new Map<string, LayoutMuster>();

function merken(schluessel: string, muster: LayoutMuster) {
  zwischenspeicher.delete(schluessel);
  zwischenspeicher.set(schluessel, muster);
  for (const [alt] of zwischenspeicher) {
    if (zwischenspeicher.size <= MAXIMUM) break;
    zwischenspeicher.delete(alt);
  }
}

/** Wann ein Muster neu zu setzen ist: Layout und Optionen, dazu alles, was auf dem Blatt steht */
async function schluessel(ref: LayoutRef, optionen: Record<string, string> | undefined, profil: string | null): Promise<string> {
  const [design, logo, background, verkaeufer, schriften, eigenStand] = await Promise.all([
    loadDesign(db, profil),
    logoInfo(profil),
    backgroundInfo(profil),
    // Mit den Angaben des Zahlungskontos: Sie ändern sich, ohne dass sich Firma oder Profil ändern
    musterVerkaeufer(profil),
    fontsForRender(),
    ref.kind === "eigen" ? db.select({ sha256: schema.belegLayouts.sha256 }).from(schema.belegLayouts).where(eq(schema.belegLayouts.id, ref.id)) : [],
  ]);
  return JSON.stringify([
    ref,
    optionen ?? null,
    design,
    logo?.sha256 ?? null,
    background?.sha256 ?? null,
    verkaeufer,
    schriften.map((schrift) => schrift.sha256),
    eigenStand[0]?.sha256 ?? null,
  ]);
}

export async function layoutMuster(
  ref: LayoutRef,
  /** Ungespeicherte Optionen des eingebauten Layouts aus der Auswahl */
  optionen: Record<string, string> | undefined,
  /** Gesetzt wird über den üblichen Render-Prozess; der Test reicht einen eigenen Renderer durch */
  renderer?: Pick<RenderClient, "render">,
  /** Markenprofil der Einstellungen (#245); fehlt = Standardprofil */
  profil: string | null = null,
): Promise<LayoutMuster> {
  const kennung = await schluessel(ref, optionen, profil);
  const bekannt = zwischenspeicher.get(kennung);
  if (bekannt) return bekannt;
  const muster = await setzen(ref, optionen, renderer, profil);
  merken(kennung, muster);
  return muster;
}

async function setzen(
  ref: LayoutRef,
  optionen: Record<string, string> | undefined,
  renderer: Pick<RenderClient, "render"> | undefined,
  profil: string | null,
): Promise<LayoutMuster> {
  // LayoutRef ist kein Verein mit eigener Art; hier getrennt übergeben
  if (ref.kind === "eigen") return eigen({ kind: "eigen", id: ref.id }, renderer, profil);
  return eingebaut({ kind: "eingebaut", id: ref.id }, optionen, renderer, profil);
}

/** Verkäufer der Muster wie auf den Belegen des Profils: Firmendaten mit dessen Kontaktangaben und Zahlungskonto */
async function musterVerkaeufer(profil: string | null) {
  return draftSeller(db, await loadCompany(), { bankverbindungId: null, letterheadProfileId: profil });
}

/** Eingebautes Layout mit den Optionen der Auswahl; sonst wie die Vorschau der Editoren */
async function eingebaut(
  ref: LayoutRef & { kind: "eingebaut" },
  optionen: Record<string, string> | undefined,
  renderer: Pick<RenderClient, "render"> | undefined,
  profil: string | null,
): Promise<LayoutMuster> {
  const letterhead = await loadLetterhead(db, profil);
  const briefkopf = {
    ...letterhead,
    ...(letterhead.backgroundPdf ? { background: await backgroundPreview(profil) } : {}),
    layout: { id: ref.id, optionen: optionen ?? {} },
  };
  const job = renderJob("beleg", pdfData(musterRechnung(briefkopf, await musterVerkaeufer(profil))), briefkopf);
  try {
    // Fehlende Schriften zählen nur bei eigenen Layouts (#1376); die eingebauten bringen ihre Schriften mit
    return { ...(await (renderer ?? layoutRenderer).render(job)), missingFonts: [] };
  } catch (error) {
    throw new LayoutRenderError(
      `Die Musteransicht ließ sich nicht erzeugen. ${error instanceof Error && error.message.includes("Zeitlimit") ? error.message : "Das PDF ist davon nicht betroffen."}`,
    );
  }
}

/** Eigenes Layout aus der Datenbank; Mahnungen mit ihrem Beispiel, alles andere mit der Beispielrechnung */
async function eigen(ref: LayoutRef & { kind: "eigen" }, renderer: Pick<RenderClient, "render"> | undefined, profil: string | null): Promise<LayoutMuster> {
  const [layout] = await db.select().from(schema.belegLayouts).where(eq(schema.belegLayouts.id, ref.id));
  if (!layout) throw new LayoutError("Das Layout gibt es nicht mehr. Bitte ein anderes wählen.");
  // Kennt das Layout die Stelle der Pflichtangaben nicht, bekommt es sie nur über legal (#1651)
  const letterhead = await loadLetterhead(db, profil);
  const briefkopf = {
    ...letterhead,
    ...(letterhead.backgroundPdf ? { background: await backgroundPreview(profil) } : {}),
    legalFieldOnly: !kenntPflichtangabenFelder(layout.source),
  };
  const verkaeufer = await musterVerkaeufer(profil);
  const data = layout.art === "mahnung" ? dunningPdfData(musterMahnung(briefkopf, verkaeufer)) : pdfData(musterRechnung(briefkopf, verkaeufer));
  const job = await customLayoutJob(layout, dataForVersion(layout.schemaVersion, templateInputs(data, briefkopf)), briefkopf, await fontsForRender());
  try {
    // Eigenes Layout: Pakete und Schriften gehören zum eigenen Renderer; der Test reicht stattdessen seinen eigenen durch
    return await (renderer ?? (await rendererFor(layout))).render(job);
  } catch (error) {
    throw new LayoutRenderError(`Das Layout „${layout.name}“ ließ sich nicht setzen: ${typstMeldung(error)}`);
  }
}
