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
  deliveryStatusByConfirmation,
  getOrderConfirmation,
  listDeliveryNotes,
  listOrderConfirmations,
  mailsForConfirmation,
  orderConfirmationCount,
  orderConfirmationInputSchema,
  undeliveredMailsOf,
} from "../modules/rechnungen/index.ts";
import { editorArticles, listCustomerChoicesWithReferences, listTextBlocks, listUnits, loadCompany, standardTexte } from "../modules/stammdaten/index.ts";
import { today } from "../today.ts";
import { detailId } from "./schemas.ts";

const PAGE_SIZE = 50;

export const getOrderConfirmations = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator(z.object({ search: z.string().trim().max(100).optional(), page: z.int().min(1).max(10_000_000).optional() }))
  .handler(async ({ data }) => {
    const [list, alle] = await Promise.all([
      listOrderConfirmations({ search: data.search, limit: PAGE_SIZE, offset: ((data.page ?? 1) - 1) * PAGE_SIZE }),
      data.search ? orderConfirmationCount() : null,
    ]);
    const ids = list.data.map((row) => row.id);
    const [states, mailed] = await Promise.all([deliveryStatusByConfirmation(ids), confirmationsSentByMail(ids)]);
    return { ...list, data: list.data.map((row) => ({ ...row, delivery: states.get(row.id)!, mailed: mailed.has(row.id) })), alle: alle ?? list.total };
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
