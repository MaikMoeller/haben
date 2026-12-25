import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import {
  listMarkenprofile,
  markenAbsenderSchema,
  markenAbsenderSpeichern,
  markenprofilAendern,
  markenprofilAlsStandard,
  markenprofilAnlegen,
  markenprofilLoeschen,
  markenprofilSchema,
} from "../modules/stammdaten/index.ts";
import { authMiddleware, verkaufLesenMiddleware } from "../middleware.ts";

/* Markenprofile (#245) für die Einstellungen › Beleggestaltung, ihr Absender unter Einstellungen › E-Mail */

export const getMarkenprofile = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(() => listMarkenprofile());

/** Auswahl am Kontakt und in der Serienrechnung: Name und Standard, das Standardprofil zuerst */
export const getMarkenprofilAuswahl = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async () => (await listMarkenprofile()).map(({ id, name, isDefault, bankverbindungId }) => ({ id, name, isDefault, bankverbindungId })));

/** Filter der Rechnungsliste, die auch die Steuerberatung und „vertrieb“ lesen */
export const getMarkenprofilNamen = createServerFn({ method: "GET" })
  .middleware([verkaufLesenMiddleware])
  .handler(async () => (await listMarkenprofile()).map(({ id, name, isDefault }) => ({ id, name, isDefault })));

export const createMarkenprofil = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(markenprofilSchema)
  .handler(async ({ data, context }) => ({ id: await markenprofilAnlegen(context.user.id, data) }));

export const updateMarkenprofil = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ id: z.uuid(), profil: markenprofilSchema }))
  .handler(async ({ data, context }) => {
    await markenprofilAendern(context.user.id, data.id, data.profil);
    return { ok: true };
  });

export const saveMarkenAbsender = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ id: z.uuid(), absender: markenAbsenderSchema }))
  .handler(async ({ data, context }) => {
    await markenAbsenderSpeichern(context.user.id, data.id, data.absender);
    return { ok: true };
  });

export const setStandardMarkenprofil = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.uuid())
  .handler(async ({ data, context }) => {
    await markenprofilAlsStandard(context.user.id, data);
    return { ok: true };
  });

export const deleteMarkenprofil = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.uuid())
  .handler(async ({ data, context }) => {
    await markenprofilLoeschen(context.user.id, data);
    return { ok: true };
  });
