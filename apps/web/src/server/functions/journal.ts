import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { loadOwnAccountParents, refreshOwnAccountNames } from "../modules/eigene-konten/index.ts";
import {
  bucheUmlage,
  createManualEntry,
  karteAufAbrechnung,
  kontenZurAuswahl,
  loadJournal,
  manualEntrySchema,
  reverseManualEntry,
  umlageSchema,
} from "../modules/buchhaltung/index.ts";
import { bookDatevEroeffnung, datevEroeffnung, datevEroeffnungSchema, eroeffnungAusSevdesk } from "../modules/archiv/index.ts";
import { checkCashReversal } from "../modules/bank/index.ts";
import { listGbrPartners, loadCompany } from "../modules/stammdaten/index.ts";
import { authMiddleware, readMiddleware } from "../middleware.ts";
import { today } from "../today.ts";
import { yearSchema } from "./schemas.ts";

/** Buchungen eines Monats mit ihren Zeilen, nur lesend */
export const getJournal = createServerFn({ method: "GET" })
  .middleware([readMiddleware])
  .validator(z.object({ year: yearSchema, month: z.number().int().min(1).max(12) }))
  .handler(({ data }) => loadJournal(data.year, data.month));

/**
 * Was das Formular für eine manuelle Buchung braucht: Rechtsform, Kontenrahmen und Stand als Kleinunternehmer
 * (freie Buchungen), die bekannten Kontonamen und, wenn es einen archivierten DATEV-Stapel gibt, den Vorschlag für die
 * Eröffnung aus seiner Schlussbilanz
 */
export const getManualEntryForm = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async () => {
    const company = await loadCompany();
    await refreshOwnAccountNames();
    return {
      today: today(),
      kontenrahmen: company.kontenrahmen,
      rechtsform: company.rechtsform,
      bilanzAbJahr: company.bilanzAbJahr,
      bilanzEinstieg: company.bilanzEinstieg,
      wirtschaftsjahrBeginn: company.wirtschaftsjahrBeginn,
      kleinunternehmer: company.kleinunternehmer,
      karteAufAbrechnung: await karteAufAbrechnung(),
      eigene: await loadOwnAccountParents(company.kontenrahmen),
      // GbR: Gesellschafter einer Buchung auf ein Privatkonto (#2540)
      gbrPartners: company.rechtsform === "gbr" ? await listGbrPartners() : null,
      accounts: await kontenZurAuswahl(company.kontenrahmen),
      datevEroeffnung: await datevEroeffnung(today()),
      sevdeskEroeffnung: await eroeffnungAusSevdesk(),
    };
  });

/** Manuelle Buchung (auch mit Steuerschlüssel); die Prüfung macht das Modul */
export const createManualEntryFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(manualEntrySchema)
  .handler(async ({ data, context }) => ({ id: await createManualEntry(context.user.id, data, today()) }));

export const reverseManualEntryFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.uuid())
  .handler(async ({ data, context }) => ({ id: await reverseManualEntry(context.user.id, data, checkCashReversal) }));

/** Eröffnung aus der Schlussbilanz des DATEV-Stapels buchen, so wie der Nutzer den Vorschlag gesehen hat */
export const bookDatevEroeffnungFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(datevEroeffnungSchema)
  .handler(async ({ data, context }) => ({ id: await bookDatevEroeffnung(context.user.id, data, today()) }));

export const bucheUmlageFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(umlageSchema)
  .handler(({ data, context }) => bucheUmlage(context.user.id, data, today()));
