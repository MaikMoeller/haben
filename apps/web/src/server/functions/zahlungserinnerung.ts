import { ERINNERUNG_TAGE_VORGABE, inCents } from "@haben/core";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { FREIGEBEN_JE_AUFRUF } from "../../lib/freigabe.ts";
import { authMiddleware } from "../middleware.ts";
import { mahnBankstand } from "../modules/bank/index.ts";
import { loadMailSettings } from "../modules/mail/index.ts";
import { gibErinnerungenFrei, zahlungserinnerungen } from "../modules/rechnungen/index.ts";
import { loadCompany } from "../modules/stammdaten/index.ts";
import { today } from "../today.ts";

/* Vorbereitete Zahlungserinnerungen (#4064), nur für den Inhaber; der Browser schickt die Auswahl in kleinen Paketen */

/** Vorbereitete, angehaltene und nicht gesendete Erinnerungen für die Seite zur Freigabe */
export const getErinnerungen = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async () => {
    const [listen, mail, { dunning }] = await Promise.all([zahlungserinnerungen(today(), mahnBankstand), loadMailSettings(), loadCompany()]);
    return { ...listen, mailBereit: mail !== null, frist: dunning.deadlineDays, tage: dunning.reminderAfterDays ?? ERINNERUNG_TAGE_VORGABE };
  });

/** Wie viele warten, nicht hinausgingen und angehalten sind, für „Zu erledigen“ und das Mahnwesen */
export const getErinnerungenAnzahl = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async () => {
    const { bereit, nichtGesendet, angehalten } = await zahlungserinnerungen(today(), mahnBankstand);
    return { bereit: bereit.length, nichtGesendet: nichtGesendet.length, angehalten: angehalten.length };
  });

/** Erstellt und sendet die gewählten; was sich seit dem Öffnen der Seite geändert hat, geht nicht hinaus */
export const runErinnerungen = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      auswahl: z
        .array(z.object({ id: z.uuid(), open: inCents(z.number().int().positive()), empfaenger: z.string().max(1000) }))
        .min(1)
        .max(FREIGEBEN_JE_AUFRUF),
    }),
  )
  .handler(({ data, context }) => gibErinnerungenFrei(context.user.id, data.auswahl, today(), mahnBankstand));
