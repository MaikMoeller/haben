import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { readMiddleware } from "../middleware.ts";
import { monatsVorpruefung } from "../modules/auswertungen/index.ts";

/** Vorprüfung eines Monats für „Auswertungen › Vorprüfung“ */
export const getMonatsVorpruefung = createServerFn({ method: "GET" })
  .middleware([readMiddleware])
  .validator(z.object({ year: z.number().int().min(2000).max(2100), month: z.number().int().min(1).max(12) }))
  .handler(({ data }) => monatsVorpruefung(data));
