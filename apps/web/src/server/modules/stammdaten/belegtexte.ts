import { ANGEBOT_PLATZHALTER, eigenerSatz, MAX_SATZ, RECHNUNG_PLATZHALTER } from "@haben/core";
import { BELEGTEXT_VORLAGEN, belegtextProblem, type BelegtextSlug, type BelegtextSprache } from "@haben/dokumente";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { withActor } from "../../db/actor.ts";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import { UserError } from "../../errors.ts";
import { profilBedingung, profilZumSchreiben } from "./markenprofil-zeile.ts";

const slugSchema = z.enum(BELEGTEXT_VORLAGEN.map(({ slug }) => slug));
const alteZahlungssatzPlatzhalter = {
  "rechnung.zahlung.ueberweisung": new Set(Object.keys(RECHNUNG_PLATZHALTER)),
  "angebot.schlusssatz": new Set(Object.keys(ANGEBOT_PLATZHALTER)),
};

function alterZahlungssatzProblem(text: string, slug: keyof typeof alteZahlungssatzPlatzhalter): string | null {
  const benutzt = [...text.matchAll(/\{(\w+)\}/g)].map(([, name]) => name!);
  const unbekannt = benutzt.find((name) => !alteZahlungssatzPlatzhalter[slug].has(name));
  if (unbekannt) return `Unbekannter Platzhalter: {${unbekannt}}`;
  if (/[{}]/.test(text.replace(/\{\w+\}/g, ""))) return "Ungültiger Platzhalter.";
  return null;
}

/** Eigener Satz unter der Summe (#1211) in den Firmendaten; die Vorgabe selbst wird leer, fehlt = unverändert */
export const satzSchema = (art: Parameters<typeof eigenerSatz>[1]) =>
  z
    .string()
    .transform((text) => eigenerSatz(text, art))
    .pipe(z.string().max(MAX_SATZ, `Höchstens ${MAX_SATZ} Zeichen`))
    .optional();

export const belegtextSchema = z.object({
  slug: slugSchema,
  sprache: z.enum(["de", "en"]),
  text: z.string().trim().min(1, "Text darf nicht leer sein.").max(300),
});

export type Belegtexte = Record<string, Partial<Record<BelegtextSprache, string>>>;

export const belegtexteSchema = z
  .partialRecord(slugSchema, z.partialRecord(z.enum(["de", "en"]), z.string().trim().min(1, "Text darf nicht leer sein.").max(300)))
  .superRefine((texte, ctx) => {
    for (const [slug, sprachen] of Object.entries(texte)) {
      for (const [sprache, text] of Object.entries(sprachen)) {
        // Vor #3630 durften die #1211-Sätze alle alten Platzhalter und auch keinen {faellig} enthalten.
        const alterZahlungssatz = slug === "rechnung.zahlung.ueberweisung" || slug === "angebot.schlusssatz";
        const problem = alterZahlungssatz ? alterZahlungssatzProblem(text, slug) : belegtextProblem(text, slug as BelegtextSlug);
        if (problem) ctx.addIssue({ code: "custom", message: problem, path: [slug, sprache] });
      }
    }
  });

export async function loadBelegtexte(): Promise<Belegtexte> {
  const [firma] = await db.select({ belegtexte: schema.company.belegtexte }).from(schema.company).where(eq(schema.company.id, 1));
  return firma?.belegtexte ?? {};
}

/**
 * Firmendaten mit den Belegtexten eines Markenprofils (#245, ohne Angabe das Standardprofil): je Text und Sprache der des
 * Profils, sonst der aus den Firmendaten
 */
export async function mitMarkenBelegtexten<C extends { belegtexte: Belegtexte }>(q: Db | Tx, company: C, profil: string | null | undefined): Promise<C> {
  const profiles = schema.letterheadProfiles;
  const [marke] = await q.select({ belegtexte: profiles.belegtexte }).from(profiles).where(profilBedingung(profil));
  const eigene = Object.entries(marke?.belegtexte ?? {});
  if (eigene.length === 0) return company;
  const belegtexte = { ...company.belegtexte };
  for (const [slug, sprachen] of eigene) belegtexte[slug] = { ...belegtexte[slug], ...sprachen };
  return { ...company, belegtexte };
}

/** Ändert die Belegtexte der Firmendaten oder, mit `profil`, die des Markenprofils (#245) */
async function belegtexteAendern(actor: string, profil: string | null, aendern: (texte: Belegtexte) => Belegtexte): Promise<void> {
  await withActor(actor, async (tx) => {
    const updatedAt = new Date();
    if (profil) {
      const profiles = schema.letterheadProfiles;
      const id = await profilZumSchreiben(tx, profil);
      const [marke] = await tx.select({ belegtexte: profiles.belegtexte }).from(profiles).where(eq(profiles.id, id)).for("update");
      await tx
        .update(profiles)
        .set({ belegtexte: aendern(marke?.belegtexte ?? {}), updatedAt })
        .where(eq(profiles.id, id));
      return;
    }
    const [firma] = await tx.select({ belegtexte: schema.company.belegtexte }).from(schema.company).where(eq(schema.company.id, 1));
    const belegtexte = aendern(firma?.belegtexte ?? {});
    await tx.insert(schema.company).values({ id: 1, belegtexte, updatedAt }).onConflictDoUpdate({ target: schema.company.id, set: { belegtexte, updatedAt } });
  });
}

export async function saveBelegtext(actor: string, input: z.infer<typeof belegtextSchema>, profil: string | null = null): Promise<void> {
  const { text, slug, sprache } = belegtextSchema.parse(input);
  const problem = belegtextProblem(text, slug);
  if (problem) throw new UserError(problem);
  await belegtexteAendern(actor, profil, (texte) => ({ ...texte, [slug]: { ...texte[slug], [sprache]: text } }));
}

export async function resetBelegtext(actor: string, slug: BelegtextSlug, sprache: BelegtextSprache, profil: string | null = null): Promise<void> {
  await belegtexteAendern(actor, profil, (texte) => {
    const { [slug]: bisher, ...uebrige } = texte;
    const { [sprache]: _entfernt, ...sprachen } = bisher ?? {};
    return Object.keys(sprachen).length > 0 ? { ...uebrige, [slug]: sprachen } : uebrige;
  });
}
