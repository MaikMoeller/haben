import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import {
  createDirectDebitFile,
  createLohnTransfer,
  lohnTransferSchema,
  lohnZahlungen,
  createSepaTransfer,
  directDebitCandidates,
  directDebitFileSchema,
  listDirectDebitFiles,
  decideDocumentIban,
  ibanDecisionSchema,
  listAccounts,
  listSepaTransfers,
  saveDocumentIban,
  sepaTransferSchema,
  transferCandidates,
} from "../modules/bank/index.ts";
import { gesehenerKontaktSchema, neueBankverbindungSchema } from "../modules/stammdaten/index.ts";
import { authMiddleware } from "../middleware.ts";
import { today } from "../today.ts";

/** Auftraggeber kann nur ein Bankkonto mit IBAN sein, weder Zahlungsdienstleister noch Kreditkarte noch stillgelegt (#2899) */
async function auftraggeberKonten() {
  const accounts = await listAccounts();
  return accounts
    .filter((a) => a.iban !== null && a.purpose !== "zahlungsdienstleister" && a.purpose !== "kreditkarte" && !a.closedOn)
    .map((a) => ({ id: a.id, name: a.name, iban: a.iban!, purpose: a.purpose }));
}

export const getTransferPage = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async () => ({
    candidates: await transferCandidates(),
    accounts: await auftraggeberKonten(),
    transfers: await listSepaTransfers(),
    today: today(),
  }));

export const createSepaTransferFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(sepaTransferSchema)
  .handler(async ({ data, context }) => createSepaTransfer(context.user.id, data));

/** Lohnabrechnungen eines Monats zum Überweisen (#2889) */
export const getLohnTransfer = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator(z.object({ year: z.number().int().min(2000).max(2100), month: z.number().int().min(1).max(12) }))
  .handler(async ({ data }) => ({
    ...(await lohnZahlungen(data.year, data.month)),
    accounts: await auftraggeberKonten(),
    today: today(),
  }));

export const createLohnTransferFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(lohnTransferSchema)
  .handler(async ({ data, context }) => createLohnTransfer(context.user.id, data));

/** Welche IBAN für einen Beleg gilt, wenn die E-Rechnung eine andere nennt als der Kontakt (#410) */
export const decideDocumentIbanFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ documentId: z.uuid(), decision: ibanDecisionSchema }))
  .handler(async ({ data, context }) => {
    await decideDocumentIban(context.user.id, data.documentId, data.decision);
    return { ok: true };
  });

/** „Im Kontakt speichern“ am Beleg: die IBAN der E-Rechnung als Bankverbindung des Lieferanten (#915) */
export const saveDocumentIbanFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ documentId: z.uuid(), kontakt: gesehenerKontaktSchema, bankverbindung: neueBankverbindungSchema }))
  .handler(async ({ data, context }) => {
    await saveDocumentIban(context.user.id, data.documentId, data.kontakt, data.bankverbindung);
    return { ok: true };
  });

/** Lastschriften als pain.008 aus fälligen Rechnungen (#445) */
export const getDirectDebitPage = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async () => {
    const day = today();
    return {
      candidates: await directDebitCandidates(day),
      accounts: await auftraggeberKonten(),
      files: await listDirectDebitFiles(),
      today: day,
    };
  });

export const createDirectDebitFileFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(directDebitFileSchema)
  .handler(async ({ data, context }) => createDirectDebitFile(context.user.id, data));
