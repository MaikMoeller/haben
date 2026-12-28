import { laufzeitFehler, type Vertragslaufzeit } from "@haben/core";
import { z } from "zod";

/*
 * Laufzeit und Kündigung (#4050) beim Speichern, gemeinsam für Dauerbelege und wiederkehrende Rechnungen. Beide Vorlagen tragen
 * dieselben Spalten (`vertragslaufzeitSpalten` in db/schema.ts).
 */

/** Alle drei Angaben auf einmal; in der Vorlage optional: `undefined` heißt unverändert */
export const vertragslaufzeitSchema = z
  .object({
    minTermEnd: z.iso.date().nullable(),
    renewalMonths: z.number().nullable(),
    noticePeriod: z.string().nullable(),
  })
  .superRefine((laufzeit, ctx) => {
    for (const [feld, message] of Object.entries(laufzeitFehler(laufzeit))) if (message) ctx.addIssue({ code: "custom", path: [feld], message });
  });

/** Die Spalten zur Eingabe; ohne Laufzeit gibt es auch nichts Abgehaktes mehr */
export const laufzeitSpalten = (laufzeit: Vertragslaufzeit | undefined): Partial<Vertragslaufzeit & { noticeDoneFor: null }> =>
  laufzeit === undefined ? {} : { ...laufzeit, ...(laufzeit.minTermEnd === null ? { noticeDoneFor: null } : {}) };

/** Was die Seite einer Vorlage abhakt: das Vertragsende, das sie zeigt, und ob es als Ende der Vorlage gelten soll */
export const kuendigungAbhakenSchema = z.object({ id: z.uuid(), vertragsende: z.iso.date(), endeEintragen: z.boolean() });

export type KuendigungAbhaken = z.output<typeof kuendigungAbhakenSchema>;

/** Der angezeigte Termin gilt nicht mehr: anders gespeichert, oder der Kündigungstag ist seitdem vorbei */
export const TERMIN_VERALTET = "Der Kündigungstermin hat sich inzwischen geändert. Lade die Seite neu.";
