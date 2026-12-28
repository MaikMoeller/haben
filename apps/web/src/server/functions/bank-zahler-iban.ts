import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "../middleware.ts";
import { saveZahlerIban } from "../modules/bank/index.ts";
import { gesehenerKontaktSchema, neueBankverbindungSchema } from "../modules/stammdaten/index.ts";

/** „Im Kontakt speichern“ an einem zugeordneten Zahlungseingang (#915) */
export const saveZahlerIbanFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ transactionId: z.uuid(), kontakt: gesehenerKontaktSchema, bankverbindung: neueBankverbindungSchema }))
  .handler(async ({ data, context }) => {
    await saveZahlerIban(context.user.id, data.transactionId, data.kontakt, data.bankverbindung);
    return { ok: true };
  });
