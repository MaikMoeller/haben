import { inCents } from "@haben/core";
import { MOVEMENT_COMPONENTS } from "@haben/import";
import { z } from "zod";
import { schema } from "../../db/index.ts";
import { umsaetzeMitStand, umsatzMitStand, type UmsatzMitStand } from "../bank/index.ts";
import { isRealDate } from "../leistungen/index.ts";
import { notFound, ok, validate, type ApiRequest, type ApiResult } from "./http.ts";
import type { ApiRoute } from "./routes.ts";
import { CENTS, isoDate, page, pageQuery, responseSchemas } from "./schemas.ts";

/*
 * Bankumsätze mit ihrem Zuordnungsstand lesen (#2857), mit dem eigenen Recht bank:lesen, das nichts zuordnet und nichts
 * bucht. Die Vorschläge des Bankabgleichs fehlen mit Absicht: Sie nennen offene Rechnungen und Belege mit Kunde oder
 * Lieferant. Geliefert werden Umsätze in bankimporte.ts mit bank:importieren, das keine liest.
 */

const cents = inCents(z.number().int());

const allocationSchema = z.object({
  kind: z
    .enum(schema.allocationKindEnum.enumValues)
    .describe(
      "Art der Zuordnung: invoice (Rechnung), document (Beleg), kategorie (direkt auf eine Kategorie gebucht) oder eine Buchung ohne Beleg wie privat, geldtransit, gebuehren, steuer. Weitere Arten können dazukommen.",
    ),
  amount: cents.describe(
    `Zugeordneter Betrag mit dem Vorzeichen des Umsatzes; ein Teil einer Aufteilung kann das umgekehrte haben, etwa eine einbehaltene Gebühr. ${CENTS}`,
  ),
  invoiceId: z.uuid().nullable().describe("Bei invoice: die Rechnung, siehe GET /rechnungen/{id}"),
  documentId: z.uuid().nullable().describe("Bei document: der Beleg, siehe GET /belege/{id}"),
  vatReturnId: z.uuid().nullable().describe("Bei ustVorauszahlung: die Voranmeldung, wenn die Zahlung ihr zugeordnet ist"),
  category: z.string().nullable().describe("Bei kategorie und aufladung: die gebuchte Kategorie, z. B. software"),
});

export const bankTransactionSchema = z
  .object({
    id: z.uuid(),
    accountId: z.uuid().describe("Konto in Haben, für den Filter accountId"),
    accountName: z.string().describe("Name des Kontos in Haben"),
    bookingDate: isoDate.describe("Buchungstag"),
    amount: cents.describe(`Eingang positiv, Ausgang negativ. ${CENTS}`),
    counterpartyName: z.string().describe("Gegenpartei; leer, wenn die Bank keine nennt"),
    purpose: z.string().describe("Verwendungszweck"),
    open: cents.describe(
      "Noch nicht zugeordneter Teil in Cent mit dem Vorzeichen des Umsatzes. 0 ohne allocations: in Haben als Dublette bestätigt oder mit einem gegenläufigen Umsatz verrechnet.",
    ),
    privateMarked: z.boolean().describe("Auf einem privaten Konto als „privat, kein Betriebsvorgang“ gekennzeichnet; zählt dann nicht als offen"),
    allocations: z.array(allocationSchema).describe("Geltende Zuordnungen, die älteste zuerst; eine aufgehobene fehlt"),
    provider: z.string().nullable().describe("Nur bei einem Umsatz aus POST /bankimporte: Anbieter der Quelle, sonst null wie die drei folgenden Felder"),
    externalAccountId: z.string().nullable().describe("Kennung des Kontos beim Anbieter"),
    sourceEventId: z.string().nullable().describe("Kennung der Bewegung beim Anbieter; Betrag und Gebühr derselben Bewegung tragen dieselbe"),
    component: z.enum(MOVEMENT_COMPONENTS).nullable().describe("main: Betrag der Bewegung; fee: ihre Gebühr"),
  })
  .register(responseSchemas, { id: "BankTransaction" });

export const bankTransactionListSchema = page(bankTransactionSchema).register(responseSchemas, { id: "BankTransactionList" });

const bankTransactionQuerySchema = z
  .object({
    accountId: z.uuid().optional().describe("Nur Umsätze dieses Kontos"),
    status: z
      .enum(["offen", "zugeordnet", "alle"])
      .default("alle")
      .describe("Wie im Bankabgleich: offen = nicht ganz zugeordnet und nicht als privat gekennzeichnet; zugeordnet = open ist 0"),
    from: isoDate.refine(isRealDate, "Datum ungültig").optional().describe("Buchungstag ab einschließlich"),
    to: isoDate.refine(isRealDate, "Datum ungültig").optional().describe("Buchungstag bis einschließlich"),
    ...pageQuery,
  })
  .strict();

function transactionOut({ zuordnungen, herkunft, ...umsatz }: UmsatzMitStand): z.input<typeof bankTransactionSchema> {
  return {
    ...umsatz,
    allocations: zuordnungen.map(({ transactionId: _, ...zuordnung }) => zuordnung),
    ...(herkunft ?? { provider: null, externalAccountId: null, sourceEventId: null, component: null }),
  };
}

async function listBankTransactionsHandler(request: ApiRequest): Promise<ApiResult> {
  const query = validate(bankTransactionQuerySchema, request.query);
  if ("failure" in query) return query.failure;
  const { limit, offset, ...filter } = query.data;
  const { rows, total } = await umsaetzeMitStand(filter, { limit, offset });
  return ok({ data: rows.map(transactionOut), total, limit, offset });
}

async function getBankTransactionHandler(request: ApiRequest): Promise<ApiResult> {
  const umsatz = await umsatzMitStand(request.params.id!);
  return umsatz ? ok(transactionOut(umsatz)) : notFound("Bankumsatz nicht gefunden.");
}

export const BANK_TRANSACTION_ROUTES: ApiRoute[] = [
  {
    method: "GET",
    path: "/bankumsaetze",
    scope: "bank:lesen",
    tag: "Bank",
    summary: "Bankumsätze auflisten",
    description:
      "Umsätze aller Konten der Firma mit ihrem Zuordnungsstand, der neueste zuerst: was offen ist und welche Rechnung, welcher Beleg oder welche " +
      "Direktbuchung zugeordnet ist. Ausgeschlossene Konten fehlen wie im Bankabgleich, Vorschläge für offene Umsätze stehen nicht darin.",
    query: bankTransactionQuerySchema,
    responses: { 200: { schema: "BankTransactionList", description: "Eine Seite Bankumsätze" } },
    handler: listBankTransactionsHandler,
  },
  {
    method: "GET",
    path: "/bankumsaetze/{id}",
    scope: "bank:lesen",
    tag: "Bank",
    summary: "Bankumsatz lesen",
    description: "Dieselben Felder wie in der Liste.",
    responses: { 200: { schema: "BankTransaction", description: "Der Bankumsatz" } },
    handler: getBankTransactionHandler,
  },
];
