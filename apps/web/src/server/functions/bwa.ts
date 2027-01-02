import { FORM01_ZEILEN, FORM43_ZEILEN } from "@haben/core";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { bwaBericht, bwaForm01Details, bwaWarum, bwaZeileDetails } from "../modules/auswertungen/index.ts";
import { readMiddleware } from "../middleware.ts";
import { zeitraumSchema } from "./schemas.ts";

/** BWA für die Seite „Auswertungen › BWA“ */
export const getBwa = createServerFn({ method: "GET" })
  .middleware([readMiddleware])
  .validator(z.object({ zeitraum: zeitraumSchema, vergleich: z.enum(["vorjahr", "vorperiode", "plan", "keiner"]) }))
  .handler(({ data }) => bwaBericht(data.zeitraum, data.vergleich));

/** Was in einer Zeile der BWA steht, bis zur Rechnung bzw. zum Beleg */
export const getBwaZeile = createServerFn({ method: "GET" })
  .middleware([readMiddleware])
  .validator(z.object({ zeitraum: zeitraumSchema, zeile: z.enum(FORM43_ZEILEN) }))
  .handler(({ data }) => bwaZeileDetails(data.zeitraum, data.zeile));

/** Warum eine Zeile der BWA vom Vergleich abweicht, nach Kontakt */
export const getBwaWarum = createServerFn({ method: "GET" })
  .middleware([readMiddleware])
  .validator(z.object({ zeitraum: zeitraumSchema, vergleich: z.enum(["vorjahr", "vorperiode"]), zeile: z.enum(FORM43_ZEILEN) }))
  .handler(({ data }) => bwaWarum(data.zeitraum, data.vergleich, data.zeile));

/** Die Konten einer Zeile der Kurzfristigen Erfolgsrechnung (Form 01, GmbH und UG) im Zeitraum, dazu die Anlagen darin (#1635) */
export const getBwaKonten = createServerFn({ method: "GET" })
  .middleware([readMiddleware])
  .validator(z.object({ zeitraum: zeitraumSchema, zeile: z.enum(FORM01_ZEILEN) }))
  .handler(({ data }) => bwaForm01Details(data.zeitraum, data.zeile));
