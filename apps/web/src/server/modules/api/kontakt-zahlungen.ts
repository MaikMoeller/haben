import { z } from "zod";
import { kontaktZahlungen } from "../rechnungen/index.ts";
import { ok, validate, type ApiRequest } from "./http.ts";
import type { ApiRoute } from "./routes.ts";
import { page, pageQuery, responseSchemas } from "./schemas.ts";
import { paymentsSchema } from "./zahlungen-schema.ts";

const querySchema = z.strictObject(pageQuery);
export const contactPaymentsSchema = page(
  paymentsSchema.element.extend({ invoiceId: z.uuid().describe("Rechnung, der die Zahlung ursprünglich zugeordnet wurde") }),
).register(responseSchemas, { id: "ContactPaymentList" });

async function listContactPayments(request: ApiRequest) {
  const query = validate(querySchema, request.query);
  if ("failure" in query) return query.failure;
  const { limit, offset } = query.data;
  const payments = await kontaktZahlungen(request.params.id!, limit, offset);
  return ok({ ...payments, limit, offset } satisfies z.input<typeof contactPaymentsSchema>);
}

export const CONTACT_PAYMENTS_ROUTE: ApiRoute = {
  method: "GET",
  path: "/kontakte/{id}/zahlungen",
  scope: "rechnungen:lesen",
  tag: "Rechnungen",
  summary: "Zahlungen auf die Rechnungen eines Kontakts auflisten",
  description:
    "Wie payments an der Rechnung, nach Wirktag aufsteigend, mit Gegenzeilen. Beim Rechnungsaustausch steht jede Zahlung nur einmal an der ursprünglichen Rechnung. " +
    "Ohne Treffer bleibt die Liste leer, auch bei unbekannter Kontakt-ID.",
  query: querySchema,
  responses: { 200: { schema: "ContactPaymentList", description: "Eine Seite Zahlungszeilen mit Rechnungs-ID" } },
  handler: listContactPayments,
};
