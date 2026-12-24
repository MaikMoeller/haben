import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "../middleware.ts";
import { klaerungSchema } from "../modules/elster/index.ts";
import { klaereAbgabe } from "../modules/finanzamt/index.ts";

/** Klärt eine Übermittlung, deren Ausgang nach einem Neustart unbekannt ist: angekommen oder nicht, mit Nachweis */
export const klaereElsterUebermittlung = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(klaerungSchema)
  .handler(async ({ data, context }) => ({ hinweis: await klaereAbgabe(context.user.id, data) }));
