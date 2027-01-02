import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { referenzWerte } from "../../lib/referenzen.ts";
import { authMiddleware } from "../middleware.ts";
import { notFound } from "@tanstack/react-router";
import {
  cancelConfirmationSchema,
  cancelOrderConfirmation,
  confirmationDeliveryState,
  confirmationQuotePreview,
  confirmationToInvoice,
  confirmationsSentByMail,
  quoteBilledProblem,
  createOrderConfirmation,
  getOrderConfirmation,
  listConfirmationsWithDelivery,
  listDeliveryNotes,
  mailsForConfirmation,
  orderConfirmationCount,
  orderConfirmationInputSchema,
  undeliveredMailsOf,
} from "../modules/rechnungen/index.ts";
import {
  editorArticles,
  listCustomerChoicesWithReferences,
  listTextBlocks,
  listUnits,
  loadCompany,
  loadEinrichtung,
  standardTexte,
} from "../modules/stammdaten/index.ts";
import { today } from "../today.ts";
import { ausblendungLesen } from "../../lib/bereiche.ts";
import { BESTAETIGUNGSFILTER } from "../../lib/verkaufslisten.ts";
import { detailId, verkaufslisteSchema } from "./schemas.ts";

const PAGE_SIZE = 50;

export const getOrderConfirmations = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator(verkaufslisteSchema.extend({ status: z.enum(BESTAETIGUNGSFILTER).optional() }))
  .handler(async ({ data: { page, ...filter } }) => {
    // Ohne Lieferscheine (Einstellungen › Bereiche) ist zu berechnen, was bestätigt ist, sonst nur Geliefertes
    const einrichtung = filter.status === "berechnen" ? await loadEinrichtung() : null;
    const nurGeliefertes = !ausblendungLesen(einrichtung?.ausgeblendeteBereiche ?? []).includes("/lieferscheine");
    const [list, alle] = await Promise.all([
      listConfirmationsWithDelivery({ ...filter, nurGeliefertes, limit: PAGE_SIZE, offset: ((page ?? 1) - 1) * PAGE_SIZE }),
      orderConfirmationCount(),
    ]);
    const mailed = await confirmationsSentByMail(list.data.map((row) => row.id));
    return { ...list, data: list.data.map((row) => ({ ...row, mailed: mailed.has(row.id) })), alle };
  });

export const getNewOrderConfirmation = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator(z.uuid().nullable())
  .handler(async ({ data }) => {
    const base = { issueDate: today() };
    if (data) return { ...base, quote: await confirmationQuotePreview(data), direct: null };
    const [contacts, units, { kleinunternehmer }, texts, textBlocks, articles] = await Promise.all([
      listCustomerChoicesWithReferences(),
      listUnits(),
      loadCompany(),
      // Ohne Angebot gilt das Standardprofil (#245), wie beim Festschreiben
      standardTexte("auftragsbestaetigung", null),
      listTextBlocks(),
      editorArticles(),
    ]);
    return {
      ...base,
      quote: null,
      direct: { contacts, articles, units: units.filter((u) => !u.archivedAt).map((u) => u.label), kleinunternehmer, texts, textBlocks },
    };
  });

export const finalizeOrderConfirmation = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ requestId: z.uuid(), input: orderConfirmationInputSchema, selection: z.array(z.int().min(1).max(200)).max(200).optional() }))
  .handler(async ({ data, context }) => {
    const { confirmation } = await createOrderConfirmation(context.user.id, data.input, today(), { id: data.requestId, selection: data.selection });
    return { id: confirmation.id, number: confirmation.number };
  });

/** Eine Bestätigung mit ihren Lieferscheinen (#2479), Rechnungen (#2828) und E-Mails (#4386) */
export const getOrderConfirmationDetail = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator(detailId)
  .handler(async ({ data }) => {
    const [confirmation, deliveryNotes, state, mails, undelivered] = await Promise.all([
      getOrderConfirmation(data),
      listDeliveryNotes({ confirmationId: data }),
      confirmationDeliveryState(data),
      mailsForConfirmation(data),
      undeliveredMailsOf({ kind: "auftragsbestaetigung", id: data }),
    ]);
    if (!confirmation || !state) throw notFound();
    // Wird das Angebot schon am Angebot oder über eine andere Bestätigung abgerechnet, steht der Grund statt des Knopfs (#2828)
    const blocked = await quoteBilledProblem(confirmation.quoteId, undefined, confirmation.id);
    return {
      confirmation,
      references: referenzWerte(state.texts),
      deliveryNotes,
      lines: state.lines,
      cancelled: state.cancelled,
      invoices: state.invoices,
      blocked,
      mails,
      undelivered,
    };
  });

/** Rechnungsentwurf zur Bestätigung (#2828): alles noch nicht Berechnete oder nur das Gelieferte */
export const invoiceFromConfirmation = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ id: z.uuid(), scope: z.enum(["offen", "geliefert"]) }))
  .handler(async ({ data, context }) => {
    const invoice = await confirmationToInvoice(context.user.id, data.id, today(), { scope: data.scope, dateOnFinalize: true });
    return { id: invoice.id };
  });

/** Storno einer festgeschriebenen Auftragsbestätigung (#4707): was noch nicht geliefert ist, kommt nicht mehr */
export const cancelOrderConfirmationFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(cancelConfirmationSchema)
  .handler(({ data, context }) => cancelOrderConfirmation(context.user.id, data, today()));
