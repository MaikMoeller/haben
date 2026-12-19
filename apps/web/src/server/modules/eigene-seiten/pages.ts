import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import { withActor } from "../../db/actor.ts";
import { db, schema, type Tx } from "../../db/index.ts";
import { env } from "../../env.ts";
import { UserError } from "../../errors.ts";
import { checkEmbedding, type EmbeddingResult } from "./embedding.ts";
import { checkPageUrl, seitenFelder } from "../../../lib/seiten-url.ts";

export type CustomPage = typeof schema.customPages.$inferSelect;

export class CustomPageError extends UserError {}

export const customPageInputSchema = z.object({
  ...seitenFelder,
  position: z.enum(schema.customPagePosition.enumValues).default("after"),
  openMode: z.enum(schema.customPageOpenMode.enumValues).default("frame"),
});

export type CustomPageInput = z.input<typeof customPageInputSchema>;

/** Innerhalb jeder Position nach Name */
export async function listCustomPages(): Promise<CustomPage[]> {
  return db.select().from(schema.customPages).orderBy(asc(schema.customPages.position), asc(schema.customPages.name), asc(schema.customPages.createdAt));
}

function validate(input: CustomPageInput) {
  const { url, ...page } = customPageInputSchema.parse(input);
  const checked = checkPageUrl(url, env().BETTER_AUTH_URL);
  if (!checked.ok) throw new CustomPageError(checked.message);
  return { ...page, url: checked.url };
}

export async function createCustomPage(actor: string, input: CustomPageInput): Promise<CustomPage> {
  return withActor(actor, (tx) => insertCustomPage(tx, input));
}

/** createCustomPage in der Transaktion des Aufrufers */
export async function insertCustomPage(tx: Tx, input: CustomPageInput): Promise<CustomPage> {
  const [row] = await tx.insert(schema.customPages).values(validate(input)).returning();
  return row!;
}

export async function updateCustomPage(actor: string, id: string, input: CustomPageInput): Promise<CustomPage> {
  const values = validate(input);
  const [row] = await withActor(actor, (tx) =>
    tx
      .update(schema.customPages)
      .set({ ...values, updatedAt: new Date() })
      .where(eq(schema.customPages.id, id))
      .returning(),
  );
  if (!row) throw new CustomPageError("Seite nicht gefunden.");
  return row;
}

/** Prüft vor dem Speichern, ob die Seite das Einbetten erlaubt (#636); dieselbe Adressprüfung wie beim Speichern */
export async function checkCustomPageEmbedding(url: string): Promise<EmbeddingResult> {
  const checked = checkPageUrl(url, env().BETTER_AUTH_URL);
  if (!checked.ok) throw new CustomPageError(checked.message);
  return checkEmbedding(checked.url, env().BETTER_AUTH_URL);
}

/** Löschen statt archivieren: Eine eigene Seite ist eine Einstellung, kein Beleg; das Änderungsprotokoll behält sie */
export async function deleteCustomPage(actor: string, id: string): Promise<void> {
  const [row] = await withActor(actor, (tx) => tx.delete(schema.customPages).where(eq(schema.customPages.id, id)).returning({ id: schema.customPages.id }));
  if (!row) throw new CustomPageError("Seite nicht gefunden.");
}
