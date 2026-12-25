import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import {
  closeAccount,
  closeAccountSchema,
  closeState,
  defaultAccountSchema,
  excludeAccount,
  excludeBlocker,
  includeAccount,
  listAccounts,
  listClosedAccounts,
  listExcludedAccounts,
  reopenAccount,
  setDefaultAccount,
} from "../modules/bank/index.ts";
import { authMiddleware } from "../middleware.ts";
import { today } from "../today.ts";
import { abrufUndKarten, kontenAngaben } from "./bank-karten.ts";

/**
 * Seite Verbindungen (#1951): alle Konten mit Weg, Stand, Saldo und Status, dazu der Abruf (Enable Banking, FinTS,
 * Zahlungsdienstleister), was „Name und Zweck“ und „Konto hinzufügen“ brauchen, und warum ein Konto nicht ausgeschlossen
 * oder stillgelegt werden kann. Stillgelegte Konten (#2899) stehen nicht unter den laufenden, sondern in ihrer eigenen Liste.
 */
export const getBankVerbindungen = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async () => {
    const alleKonten = await listAccounts();
    const accounts = alleKonten.filter((a) => !a.closedOn);
    const blocker = await Promise.all(accounts.map(async (a) => [a.id, a.purpose === "zahlungsdienstleister" ? null : await excludeBlocker(a.id)] as const));
    return {
      accounts,
      excludeBlockedBy: Object.fromEntries(blocker) as Record<string, string | null>,
      excludedAccounts: (await listExcludedAccounts()).map((a) => ({ ...a, excludedAt: a.excludedAt?.toISOString() ?? null })),
      closeStates: Object.fromEntries(await Promise.all(accounts.map(async (a) => [a.id, await closeState(a.id)] as const))),
      closedAccounts: await listClosedAccounts(),
      heute: today(),
      ...(await kontenAngaben(accounts)),
      ...(await abrufUndKarten(accounts, alleKonten)),
    };
  });

export const excludeBankAccount = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ id: z.uuid() }))
  .handler(async ({ data, context }) => {
    await excludeAccount(context.user.id, data.id);
    return { ok: true };
  });

export const includeBankAccount = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ id: z.uuid() }))
  .handler(async ({ data, context }) => {
    await includeAccount(context.user.id, data.id);
    return { ok: true };
  });

export const closeBankAccount = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(closeAccountSchema)
  .handler(async ({ data, context }) => {
    await closeAccount(context.user.id, data);
    return { ok: true };
  });

export const reopenBankAccount = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ id: z.uuid() }))
  .handler(async ({ data, context }) => {
    await reopenAccount(context.user.id, data.id);
    return { ok: true };
  });

export const setDefaultBankAccount = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(defaultAccountSchema)
  .handler(async ({ data, context }) => {
    await setDefaultAccount(context.user.id, data);
    return { ok: true };
  });
