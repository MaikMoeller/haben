import { z } from "zod";

// Bausteine des Feldvertrags (layout-schema.ts): beschriebene Felder, Text mit Auszeichnungen und der Absender

export const text = (beschreibung: string) => z.string().describe(beschreibung);
export const flag = (beschreibung: string) => z.boolean().describe(beschreibung);

export const row = z.strictObject({ label: text("Bezeichnung, links"), value: text("Wert, rechts") }).describe("Zeile aus Bezeichnung und Wert");

export const runs = z
  .array(
    z.strictObject({
      text: text("Text des Abschnitts"),
      bold: flag("fett"),
      italic: flag("kursiv"),
      underline: flag("unterstrichen"),
    }),
  )
  .describe("Text mit Auszeichnungen in Abschnitten, wie im Feld eingegeben (*fett*, _kursiv_, __unterstrichen__)");

/** Derselbe Text in Absätzen und Listen (#1977, parseTextBlocks); die Felder hängen an kind */
export const blocks = z
  .array(
    z.strictObject({
      kind: z.enum(["paragraph", "list"]).describe("„paragraph“ für einen Absatz, „list“ für eine Liste"),
      runs: runs.optional().describe("Absatz: Text mit Auszeichnungen, Zeilenumbrüche und Leerzeilen wie eingegeben; fehlt bei einer Liste"),
      ordered: flag("Liste: nummeriert; false bei einer Aufzählung; fehlt beim Absatz").optional(),
      items: z
        .array(
          z.strictObject({
            marker: text("Zeichen vor dem Punkt, fertig gesetzt: „•“ oder die eingegebene Nummer mit Punkt, z. B. „10.“"),
            runs: runs.describe("Text des Punkts mit Auszeichnungen"),
          }),
        )
        .optional()
        .describe("Liste: die Punkte; fehlt beim Absatz"),
    }),
  )
  .describe(
    "Text mit Auszeichnungen in Absätzen und Listen (- , * oder 1. am Zeilenanfang). Zwischen zwei Blöcken steht ein Zeilenumbruch; ein Punkt, der umbricht, gehört mit hängendem Einzug gesetzt",
  );

/** Absender eines Belegs mit den Angaben seines Markenprofils (#245) */
export const absender = z
  .strictObject({
    name: text("Firmenname aus den Firmendaten, wie in author"),
    brand: text("Marke des Markenprofils, z. B. für einen Schriftzug im Briefkopf; null ohne").nullable(),
    email: text("E-Mail-Adresse, die des Markenprofils oder aus den Firmendaten"),
    phone: text("Telefonnummer, die des Markenprofils oder aus den Firmendaten; null ohne").nullable(),
    website: text("Website des Markenprofils; null ohne").nullable(),
  })
  .describe("Absender mit den Angaben des Markenprofils, das der Beleg nutzt (Einstellungen › Beleggestaltung › Markenprofile)");
