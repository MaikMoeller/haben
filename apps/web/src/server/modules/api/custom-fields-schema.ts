import { LINE_DETAIL_MAX } from "@haben/core";
import { z } from "zod";
import { mitPflichtwerten, PFLICHTFELD_WERT_MAX, PFLICHTFELDER_MAX, pflichtfeldNameFehler } from "../../../lib/pflichtfelder.ts";

/** Werte zu den Pflichtfeldern des Artikels (#1142) als Name → Wert; mitCustomFields setzt sie in die Beschreibung */
export const customFieldsSchema = z.preprocess(
  // Die Anzahl zuerst: Sonst bekäme bei Tausenden Feldern jedes seine eigene Meldung
  (felder, ctx) => {
    if (typeof felder !== "object" || felder === null || Object.keys(felder).length <= PFLICHTFELDER_MAX) return felder;
    ctx.addIssue({ code: "custom", message: `Höchstens ${PFLICHTFELDER_MAX} Felder` });
    return z.NEVER;
  },
  z
    .record(
      z.string(),
      z
        .string()
        .trim()
        .max(PFLICHTFELD_WERT_MAX)
        .regex(/^[^\p{Cc}\p{Zl}\p{Zp}]*$/u, "Der Wert muss in einer Zeile stehen."),
    )
    .superRefine((felder, ctx) => {
      for (const [i, name] of Object.keys(felder).entries()) {
        const message = pflichtfeldNameFehler(name, Object.keys(felder).slice(0, i));
        if (message) ctx.addIssue({ code: "custom", path: [name], message });
      }
    }),
);

/** Positionen mit den Werten aus customFields in der Beschreibung; der Entwurf kennt sie nur dort (lib/pflichtfelder.ts) */
export function mitCustomFields<Line extends { customFields?: z.output<typeof customFieldsSchema>; detail: string }>(
  lines: Line[],
  ctx: z.RefinementCtx,
): Omit<Line, "customFields">[] {
  return lines.map(({ customFields = {}, ...line }, i) => {
    const detail = mitPflichtwerten(line.detail, Object.keys(customFields), Object.values(customFields));
    if (detail.length > LINE_DETAIL_MAX) {
      ctx.addIssue({ code: "custom", message: `Beschreibung mit den Feldern höchstens ${LINE_DETAIL_MAX} Zeichen`, path: [i, "customFields"] });
    }
    return { ...line, detail };
  });
}
