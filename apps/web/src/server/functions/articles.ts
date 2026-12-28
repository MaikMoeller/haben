import { ARTIKELBILD_BYTES } from "@haben/core";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import {
  articleInputSchema,
  createArticle,
  customerDiscountsSchema,
  discountsForContact,
  listCatalogArticles,
  listContactChoices,
  setArticleArchived,
  updateArticle,
} from "../modules/stammdaten/index.ts";
import { authMiddleware, verkaufMiddleware } from "../middleware.ts";
import { detailId } from "./schemas.ts";

export const getArticles = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(() => listCatalogArticles(true));

export const getArticleCustomers = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async () => (await listContactChoices("kunde")).filter((c) => c.isCustomer));

export const getArticleDiscounts = createServerFn({ method: "GET" })
  .middleware([verkaufMiddleware])
  .validator(detailId)
  .handler(({ data }) => discountsForContact(data));

export const saveArticle = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      id: z.uuid().nullable(),
      article: articleInputSchema,
      discounts: customerDiscountsSchema.optional(),
      /** Neues Bild als Base64 (#3342); null löscht es, fehlt = bleibt */
      image: z
        .string()
        .max(Math.ceil((ARTIKELBILD_BYTES * 4) / 3) + 16)
        .nullable()
        .optional(),
    }),
  )
  .handler(async ({ data, context }) => {
    const image = typeof data.image === "string" ? new Uint8Array(Buffer.from(data.image, "base64")) : data.image;
    const row = data.id
      ? await updateArticle(context.user.id, data.id, data.article, data.discounts, image)
      : await createArticle(context.user.id, data.article, data.discounts, image ?? undefined);
    return { id: row.id, imageSha256: row.imageSha256 };
  });

export const archiveArticle = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ id: z.uuid(), archived: z.boolean() }))
  .handler(async ({ data, context }) => {
    await setArticleArchived(context.user.id, data.id, data.archived);
    return { ok: true };
  });
