import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { zeitraumFelder } from "../../lib/listen-zeitraum.ts";
import { authMiddleware } from "../middleware.ts";
import { ABRUF_ANBIETER, ABRUF_ERGEBNISSE, listAbrufLaeufe } from "../modules/abrufprotokoll/index.ts";

/** Abrufprotokoll (#2874) für Einstellungen › Bank; liest nur, gefiltert und seitenweise */
export const getAbrufprotokoll = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      anbieter: z.enum(ABRUF_ANBIETER).optional(),
      ergebnis: z.enum(ABRUF_ERGEBNISSE).optional(),
      ...zeitraumFelder,
      before: z.number().int().positive().optional(),
      limit: z.number().int().min(1).max(500).default(25),
    }),
  )
  .handler(async ({ data }) => listAbrufLaeufe(data));
