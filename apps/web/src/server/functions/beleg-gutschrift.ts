import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "../middleware.ts";
import { einliefernGutschrift } from "../modules/belege/index.ts";

/** Erhaltene Gutschrift aus einem Beleg als wartende Ausgangsrechnung einliefern (#2584) */
export const alsGutschriftUebernehmenFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ id: z.uuid() }))
  .handler(({ data, context }) => einliefernGutschrift(context.user.id, data.id));
