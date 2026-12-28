import { notFound } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { ratenzahlungAufheben, ratenzahlungSchema, ratenzahlungVereinbaren, ratenzahlungVorschlag, restFaelligStellen } from "../modules/rechnungen/index.ts";
import { authMiddleware } from "../middleware.ts";
import { today } from "../today.ts";
import { detailId } from "./schemas.ts";

/** Ratenzahlung zu einer offenen Rechnung (#4065); `id` ist immer die Rechnung */
export const getRatenzahlungVorschlag = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator(detailId)
  .handler(async ({ data }) => {
    const vorschlag = await ratenzahlungVorschlag(data, today());
    if (!vorschlag) throw notFound();
    return { ...vorschlag, today: today() };
  });

export const ratenzahlungVereinbarenFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(ratenzahlungSchema)
  .handler(({ data, context }) => ratenzahlungVereinbaren(context.user.id, data, today()));

export const restFaelligStellenFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(detailId)
  .handler(({ data, context }) => restFaelligStellen(context.user.id, data, today()));

export const ratenzahlungAufhebenFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(detailId)
  .handler(({ data, context }) => ratenzahlungAufheben(context.user.id, data, today()));
