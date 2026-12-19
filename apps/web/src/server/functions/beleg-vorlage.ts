import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "../middleware.ts";
import { ablegenDocument, ablegenZuruecknehmen } from "../modules/belege/index.ts";

/** „Ablegen — kein Buchungsbeleg“ (#3298): Grund fester Wert plus optionaler Freitext */
export const ablegenDocumentFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ id: z.uuid(), grund: z.string().max(200).optional() }))
  .handler(async ({ data, context }) => {
    await ablegenDocument(context.user.id, data.id, data.grund ?? null);
    return { ok: true };
  });

/** „Ablegen rückgängig“ (#3298) */
export const ablegenZuruecknehmenFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.uuid())
  .handler(async ({ data, context }) => {
    await ablegenZuruecknehmen(context.user.id, data);
    return { ok: true };
  });
