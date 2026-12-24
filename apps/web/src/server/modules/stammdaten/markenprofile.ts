import { designWithDefaults } from "@haben/core";
import { and, asc, desc, eq, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { withActor } from "../../db/actor.ts";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import { bankverbindungProblem } from "./bankverbindungen.ts";
import type { Belegtexte } from "./belegtexte.ts";
import type { MarkenVersand } from "./markenprofil-versand.ts";
import { MarkenprofilError, profilBedingung, profilZumSchreiben } from "./markenprofil-zeile.ts";

/*
 * Markenprofile (#245): Ein Unternehmen mit mehreren Marken hat je Marke Gestaltung, Logo, Briefpapier, Kontaktangaben
 * und Zahlungskonto, dazu Absender und Vorlagen der E-Mails (markenprofil-versand.ts), Belegtexte (belegtexte.ts) und
 * Standard-Textbausteine (text-blocks.ts). Name, Anschrift, Steuerdaten und Nummernkreise bleiben in den Firmendaten. Die Auswahl an Beleg,
 * Kontakt und Serienrechnung erscheint erst ab dem zweiten Profil.
 */

export { MarkenprofilError };

const profiles = schema.letterheadProfiles;

/** Markenprofil aus ?profil= der Adresse, etwa für Logo und Briefpapier in den Einstellungen; ungültig oder fehlt = Standardprofil */
export function markenprofilAusAdresse(request: Request): string | null {
  const profil = new URL(request.url).searchParams.get("profil");
  return z.uuid().safeParse(profil).success ? profil : null;
}

/** Mehr Marken hat kaum ein Unternehmen; die Grenze hält auch die Einstellungsdatei mit Logo und Briefpapier je Profil klein */
export const MAX_MARKENPROFILE = 10;

/** Wie viele Profile es gibt, das Standardprofil mitgezählt */
export async function anzahlMarkenprofile(q: Db | Tx): Promise<number> {
  const [{ anzahl } = { anzahl: 0 }] = await q.select({ anzahl: sql<number>`count(*)::int` }).from(profiles);
  return anzahl;
}

export const markenprofilSchema = z.object({
  name: z.string().trim().min(1, "Bitte einen Namen eingeben.").max(60),
  brand: z.string().trim().max(120),
  email: z.union([z.literal(""), z.string().trim().pipe(z.email("Keine gültige E-Mail-Adresse").max(320))]),
  phone: z.string().trim().max(40),
  website: z.string().trim().max(200),
  bankverbindungId: z.uuid().nullable(),
});
export type MarkenprofilInput = z.infer<typeof markenprofilSchema>;

/** Ein Profil für Auswahl und Einstellungen; logo und background sind die Prüfsummen der Dateien */
export interface Markenprofil extends MarkenprofilInput, MarkenVersand {
  id: string;
  belegtexte: Belegtexte;
  isDefault: boolean;
  logo: string | null;
  background: string | null;
  accent: string;
}

/** Alle Profile, das Standardprofil zuerst */
export async function listMarkenprofile(q: Db | Tx = db): Promise<Markenprofil[]> {
  const rows = await q
    .select({
      id: profiles.id,
      name: profiles.name,
      isDefault: profiles.isDefault,
      settings: profiles.settings,
      brand: profiles.brand,
      email: profiles.email,
      phone: profiles.phone,
      website: profiles.website,
      bankverbindungId: profiles.bankverbindungId,
      mailFromAddress: profiles.mailFromAddress,
      mailFromName: profiles.mailFromName,
      mailReplyTo: profiles.mailReplyTo,
      mailTemplates: profiles.mailTemplates,
      belegtexte: profiles.belegtexte,
      logo: profiles.logoSha256,
      background: profiles.backgroundSha256,
    })
    .from(profiles)
    .orderBy(desc(profiles.isDefault), asc(profiles.name));
  return rows.map(({ settings, ...row }) => ({ ...row, accent: designWithDefaults(settings).accent }));
}

/** Profile für den Editor von Rechnung und Angebot: Auswahl, Gestaltung des Panels und Logo; das Standardprofil zuerst */
export async function markenprofileFuerEditor(q: Db | Tx = db) {
  const rows = await q
    .select({
      id: profiles.id,
      name: profiles.name,
      isDefault: profiles.isDefault,
      settings: profiles.settings,
      logo: profiles.logoSha256,
      bankverbindungId: profiles.bankverbindungId,
    })
    .from(profiles)
    .orderBy(desc(profiles.isDefault), asc(profiles.name));
  return rows.map(({ settings, ...row }) => ({ ...row, design: designWithDefaults(settings) }));
}

/** Was ein Beleg aus dem Profil übernimmt; null, solange es kein Profil gibt (dann gelten die Firmendaten) */
export type ProfilFuerBeleg = Pick<Markenprofil, "id" | "name" | "brand" | "email" | "phone" | "website" | "bankverbindungId">;

/** Profil eines Belegs: das genannte, ohne Angabe oder wenn es das nicht mehr gibt das Standardprofil (profilBedingung) */
export async function markenprofilFuerBeleg(q: Db | Tx, profil: string | null | undefined): Promise<ProfilFuerBeleg | null> {
  const [row] = await q
    .select({
      id: profiles.id,
      name: profiles.name,
      brand: profiles.brand,
      email: profiles.email,
      phone: profiles.phone,
      website: profiles.website,
      bankverbindungId: profiles.bankverbindungId,
    })
    .from(profiles)
    .where(profilBedingung(profil));
  return row ?? null;
}

/** Fehlertext, wenn das gewählte Profil fehlt; null = wählbar (auch null für das Standardprofil) */
export async function markenprofilProblem(q: Db | Tx, profil: string | null | undefined): Promise<string | null> {
  if (!profil) return null;
  const [row] = await q.select({ id: profiles.id }).from(profiles).where(eq(profiles.id, profil));
  return row ? null : "Das gewählte Markenprofil gibt es nicht mehr.";
}

/** markenprofilProblem als Fehler am Feld, für das Kontaktformular */
export async function assertMarkenprofilWaehlbar(tx: Tx, profil: string | null | undefined): Promise<void> {
  const problem = await markenprofilProblem(tx, profil);
  if (problem) throw new MarkenprofilError(problem, { felder: ["letterheadProfileId"] });
}

/** Bevorzugtes Profil eines Kontakts; null = Standardprofil */
export async function kontaktMarkenprofil(q: Db | Tx, contactId: string | null | undefined): Promise<string | null> {
  if (!contactId) return null;
  const [row] = await q.select({ id: schema.contacts.letterheadProfileId }).from(schema.contacts).where(eq(schema.contacts.id, contactId));
  return row?.id ?? null;
}

async function pruefen(tx: Tx, input: unknown, id: string | null): Promise<MarkenprofilInput> {
  const parsed = markenprofilSchema.safeParse(input);
  if (!parsed.success) throw new MarkenprofilError(parsed.error.issues[0]?.message ?? "Die Angaben sind ungültig.");
  const daten = parsed.data;
  const konto = await bankverbindungProblem(tx, daten.bankverbindungId);
  if (konto) throw new MarkenprofilError(konto, { felder: ["bankverbindungId"] });
  const gleich = await tx
    .select({ id: profiles.id })
    .from(profiles)
    .where(and(sql`lower(${profiles.name}) = lower(${daten.name})`, id ? ne(profiles.id, id) : undefined));
  if (gleich.length > 0) throw new MarkenprofilError(`Ein Markenprofil „${daten.name}“ gibt es schon.`, { felder: ["name"] });
  return daten;
}

/**
 * Legt ein Profil an. Die Gestaltung kommt vom Standardprofil, damit die neue Marke mit denselben Layouts und derselben
 * Fußzeile beginnt; Logo und Briefpapier lädt man für sie selbst hoch.
 */
export async function markenprofilAnlegen(actor: string, input: unknown): Promise<string> {
  return withActor(actor, async (tx) => {
    // Erst das Standardprofil, damit auch ein erstes Profil namens „Standard“ als doppelter Name auffällt
    const standard = await profilZumSchreiben(tx);
    const daten = await pruefen(tx, input, null);
    if ((await anzahlMarkenprofile(tx)) >= MAX_MARKENPROFILE) throw new MarkenprofilError(`Mehr als ${MAX_MARKENPROFILE} Markenprofile gehen nicht.`);
    const [vorlage] = await tx.select({ settings: profiles.settings }).from(profiles).where(eq(profiles.id, standard));
    const [row] = await tx
      .insert(profiles)
      .values({ ...daten, isDefault: false, settings: vorlage?.settings ?? designWithDefaults(null) })
      .returning({ id: profiles.id });
    return row!.id;
  });
}

export async function markenprofilAendern(actor: string, id: string, input: unknown): Promise<void> {
  await withActor(actor, async (tx) => {
    await profilZumSchreiben(tx, id);
    const daten = await pruefen(tx, input, id);
    await tx
      .update(profiles)
      .set({ ...daten, updatedAt: new Date() })
      .where(eq(profiles.id, id));
  });
}

/** Macht ein Profil zum Standard: Es gilt für Belege, Kontakte und Serienrechnungen ohne eigene Wahl, für Lohn und Navigation */
export async function markenprofilAlsStandard(actor: string, id: string): Promise<void> {
  await withActor(actor, async (tx) => {
    await profilZumSchreiben(tx, id);
    // Erst den bisherigen Standard lösen: Der eindeutige Index erlaubt nur ein Standardprofil
    await tx
      .update(profiles)
      .set({ isDefault: false, updatedAt: new Date() })
      .where(and(eq(profiles.isDefault, true), ne(profiles.id, id)));
    await tx.update(profiles).set({ isDefault: true, updatedAt: new Date() }).where(eq(profiles.id, id));
  });
}

/**
 * Löscht ein Profil, nie das Standardprofil. Entwürfe, Kontakte und Serienrechnungen, die es nannten, nutzen danach das
 * Standardprofil (ON DELETE SET NULL); festgeschriebene Belege behalten ihr PDF und ihre Angaben im Verkäufer. Seine
 * Standard-Textbausteine bleiben zum Einfügen, sind aber kein Standard mehr; sonst gälten sie auf einmal für alle Marken.
 */
export async function markenprofilLoeschen(actor: string, id: string): Promise<void> {
  await withActor(actor, async (tx) => {
    const [row] = await tx.select({ isDefault: profiles.isDefault }).from(profiles).where(eq(profiles.id, id));
    if (!row) return;
    if (row.isDefault) throw new MarkenprofilError("Das Standardprofil lässt sich nicht löschen. Wähle zuerst ein anderes als Standard.");
    await tx
      .update(schema.textBlocks)
      .set({ standardFuer: null, letterheadProfileId: null, updatedAt: new Date() })
      .where(eq(schema.textBlocks.letterheadProfileId, id));
    await tx.delete(profiles).where(eq(profiles.id, id));
  });
}
