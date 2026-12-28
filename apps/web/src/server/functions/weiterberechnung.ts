import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "../middleware.ts";
import { activeUnitLabels, listContactChoices, listUnits } from "../modules/stammdaten/index.ts";
import {
  billRecharges,
  createRecharge,
  deleteRecharge,
  openRechargesOfContact,
  rechargeBillingSchema,
  rechargeSchema,
  updateRecharge,
} from "../modules/weiterberechnung/index.ts";
import { today } from "../today.ts";
import { detailId } from "./schemas.ts";

/** Weiterberechnungen (#1519): anlegen und abrechnen kann nur der Inhaber; am Beleg und an der Rechnung liest sie deren Detail mit */

/** Kunden und Einheiten für das Formular am Beleg */
export const getRechargeChoices = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async () => ({ customers: await listContactChoices("kunde"), units: activeUnitLabels(await listUnits()) }));

/** Offene Weiterberechnungen eines Kunden, für die Kontaktseite und zum Abrechnen */
export const getOpenRecharges = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator(detailId)
  .handler(({ data }) => openRechargesOfContact(data));

export const saveRecharge = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ documentId: z.uuid(), id: z.uuid().optional(), recharge: rechargeSchema }))
  .handler(async ({ data, context }) => {
    if (data.id) await updateRecharge(context.user.id, data.id, data.recharge);
    else await createRecharge(context.user.id, data.documentId, data.recharge);
    return { ok: true };
  });

export const removeRecharge = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ id: z.uuid() }))
  .handler(async ({ data, context }) => {
    await deleteRecharge(context.user.id, data.id);
    return { ok: true };
  });

/** Legt aus den gewählten offenen Weiterberechnungen einen Rechnungsentwurf an (Datum: heute, deutsche Zeit) */
export const billRechargesFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(rechargeBillingSchema)
  .handler(async ({ data, context }) => billRecharges(context.user.id, data, today()));
