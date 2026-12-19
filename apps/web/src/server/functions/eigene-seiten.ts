import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { checkCustomPageEmbedding, createCustomPage, customPageInputSchema, deleteCustomPage, updateCustomPage } from "../modules/eigene-seiten/index.ts";
import { authMiddleware } from "../middleware.ts";

export const saveCustomPage = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ id: z.uuid().nullable(), page: customPageInputSchema }))
  .handler(async ({ data, context }) => {
    const row = data.id ? await updateCustomPage(context.user.id, data.id, data.page) : await createCustomPage(context.user.id, data.page);
    return { id: row.id };
  });

/** Hinweis im Formular: verbietet die Seite das Einbetten? Haben ruft die Adresse dafür einmal auf (#636) */
export const checkCustomPageEmbeddingFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ url: z.string().trim().min(1).max(2000) }))
  .handler(({ data }) => checkCustomPageEmbedding(data.url));

export const deleteCustomPageFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ id: z.uuid() }))
  .handler(async ({ data, context }) => {
    await deleteCustomPage(context.user.id, data.id);
    return { ok: true };
  });
