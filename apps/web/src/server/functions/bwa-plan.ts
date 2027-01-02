import { inCents, PLAN_KOSTENARTEN } from "@haben/core";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { darf } from "../../lib/rollen.ts";
import { authMiddleware, readMiddleware } from "../middleware.ts";
import {
  planAendern,
  planAnlegen,
  planLaden,
  planLoeschen,
  planMonatAendern,
  planNeuVorbelegung,
  planNeuVorbelegungSpeichern,
  planReglerAendern,
  planReglerSchema,
  planSchema,
  planSeite,
} from "../modules/auswertungen/index.ts";

const jahr = z.number().int().min(1).max(9999);
const stand = { id: z.uuid(), version: z.number().int().min(1) };
const kostenart = z.enum(PLAN_KOSTENARTEN);
const cents = inCents(z.number().int());

/** Plan eines Wirtschaftsjahres (#1611); null, wenn es keinen gibt */
export const getBwaPlan = createServerFn({ method: "GET" })
  .middleware([readMiddleware])
  .validator(z.object({ jahr }))
  .handler(({ data }) => planLaden(data.jahr));

/** Die Planungsseite: der Plan oder, solange es keinen gibt, für den Inhaber der Vorschlag mit diesen Vorgaben */
export const getBwaPlanSeite = createServerFn({ method: "GET" })
  .middleware([readMiddleware])
  .validator(z.object({ jahr: jahr.optional(), vorgaben: planSchema.pick({ verteilung: true, regler: true, reglerJeKostenart: true }) }))
  .handler(({ data, context }) => planSeite(data.jahr, data.vorgaben, darf(context.user.role, "inhaber")));

export const createBwaPlan = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ jahr, plan: planSchema }))
  .handler(({ data, context }) => planAnlegen(context.user.id, data.jahr, data.plan));

export const updateBwaPlan = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ ...stand, plan: planSchema }))
  .handler(({ data, context }) => planAendern(context.user.id, data.id, data.version, data.plan));

export const updateBwaPlanMonat = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ ...stand, jahr, kostenart, monat: z.iso.date(), betrag: cents.nullable() }))
  .handler(({ data, context }) => planMonatAendern(context.user.id, data.id, data.jahr, data.version, data.kostenart, data.monat, data.betrag));

export const updateBwaPlanRegler = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ ...stand, jahr, kostenart, regler: planReglerSchema }))
  .handler(({ data, context }) => planReglerAendern(context.user.id, data.id, data.jahr, data.version, data.kostenart, data.regler));

/** Entwurfsdaten und Live-Vergleich bleiben wie jede schreibende Planfunktion ausdrücklich beim Inhaber. */
export const previewBwaPlanNeuVorbelegung = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ ...stand, jahr }))
  .handler(({ data }) => planNeuVorbelegung(data.id, data.jahr, data.version));

export const saveBwaPlanNeuVorbelegung = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ ...stand, jahr, vorschau: planSchema }))
  .handler(({ data, context }) => planNeuVorbelegungSpeichern(context.user.id, data.id, data.jahr, data.version, data.vorschau));

export const deleteBwaPlan = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object(stand))
  .handler(({ data, context }) => planLoeschen(context.user.id, data.id, data.version));
