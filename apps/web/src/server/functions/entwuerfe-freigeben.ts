import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { FREIGEBEN_JE_AUFRUF, PRUEFEN_JE_AUFRUF } from "../../lib/freigabe.ts";
import { authMiddleware } from "../middleware.ts";
import { deliverSoon } from "../modules/ablage/index.ts";
import { kleinunternehmerStand } from "../modules/auswertungen/index.ts";
import { loadMailSettings } from "../modules/mail/index.ts";
import { freigabeLaeufe, freigabeLauf, gibEntwuerfeFrei, pruefeFreigabe, sendeFreigegebene } from "../modules/rechnungen/index.ts";
import { letterIssues, loadCompany } from "../modules/stammdaten/index.ts";
import { draftVersionSchema } from "./schemas.ts";

/*
 * Entwürfe einer Quelle gemeinsam freigeben (#2638), nur für den Inhaber. Der Browser schickt einen Lauf in kleinen
 * Paketen: So bleibt kein Aufruf lange offen, der Fortschritt ist sichtbar, und Anhalten wirkt nach dem laufenden Paket.
 */

const laufSchema = z.object({ quelle: z.string().min(1).max(100), datum: z.iso.date() });

/** Alle Läufe zur Auswahl und der gewählte; ohne Wahl der jüngste */
export const getFreigabe = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator(laufSchema.partial())
  .handler(async ({ data: { quelle, datum } }) => {
    const [laeufe, mail, company] = await Promise.all([freigabeLaeufe(), loadMailSettings(), loadCompany()]);
    const gewaehlt = quelle && datum ? { quelle, datum } : laeufe[0] && { quelle: laeufe[0].quelle, datum: laeufe[0].datum };
    const lauf = gewaehlt ? { ...gewaehlt, ...(await freigabeLauf(gewaehlt)) } : null;
    return { laeufe, lauf, mailBereit: mail !== null, letterIssues: letterIssues(company) };
  });

/** Hinweise und Rückfragen je Entwurf; schreibt nichts */
export const checkFreigabe = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(laufSchema.extend({ ids: z.array(z.uuid()).min(1).max(PRUEFEN_JE_AUFRUF) }))
  .handler(({ data: { ids, ...lauf } }) => pruefeFreigabe(ids, lauf, kleinunternehmerStand));

/** Schreibt die geprüften Stände fest und versendet sie auf Wunsch */
export const runFreigabe = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    laufSchema.extend({
      entwuerfe: z
        .array(z.object({ id: z.uuid(), version: draftVersionSchema }))
        .min(1)
        .max(FREIGEBEN_JE_AUFRUF),
      senden: z.boolean(),
    }),
  )
  .handler(async ({ data: { entwuerfe, ...optionen }, context }) => {
    const ergebnis = await gibEntwuerfeFrei(context.user.id, entwuerfe, { ...optionen, umsatzStand: kleinunternehmerStand });
    if (ergebnis.some((e) => e.nummer !== null)) deliverSoon();
    return ergebnis;
  });

/** Holt gescheiterte oder ausgelassene E-Mails festgeschriebener Rechnungen des Laufs nach */
export const resendFreigabe = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(laufSchema.extend({ ids: z.array(z.uuid()).min(1).max(FREIGEBEN_JE_AUFRUF) }))
  .handler(({ data: { ids, ...lauf }, context }) => sendeFreigegebene(context.user.id, ids, lauf));
