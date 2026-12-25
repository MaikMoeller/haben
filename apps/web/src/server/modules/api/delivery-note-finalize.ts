import { z } from "zod";
import { finalizeExternalDeliveryNote } from "../rechnungen/index.ts";
import { deliveryNoteBody } from "./delivery-notes.ts";
import { deliveryNoteSchema } from "./delivery-notes-schemas.ts";
import { fail, notFound, ok, validate, type ApiRequest, type ApiResult } from "./http.ts";
import type { ApiRoute } from "./routes.ts";
import { requestSchemas, responseSchemas } from "./schemas.ts";

/*
 * POST /lieferscheine/{id}/festschreiben (#3646): Eine Warenwirtschaft schreibt den Lieferschein zur Rechnung fest und
 * holt das PDF über GET /lieferscheine/{id}/pdf. Das Recht lieferscheine:festschreiben gilt wie rechnungen:festschreiben
 * nur für die eine Quelle, die beim Anlegen des Tokens in Haben gewählt wurde.
 */

const finalizeRequestSchema = z.strictObject({}).register(requestSchemas, { id: "DeliveryNoteFinalize" });

const finalizedSchema = deliveryNoteSchema
  .extend({ festgeschrieben: z.boolean().describe("true: mit diesem Aufruf festgeschrieben; false: war schon festgeschrieben") })
  .register(responseSchemas, { id: "DeliveryNoteFinalized" });

async function finalizeHandler(request: ApiRequest): Promise<ApiResult> {
  const parsed = validate(finalizeRequestSchema, request.body ?? {});
  if ("failure" in parsed) return parsed.failure;
  // Ein Token mit dem Recht hat immer eine Quelle (mcpTokenInputSchema); ohne sie schreibt es nichts fest
  if (!request.finalizeSource) return fail("forbidden", "Diesem Token ist keine Quelle zum Festschreiben zugeordnet.");
  const id = request.params.id!;
  const result = await finalizeExternalDeliveryNote(request.actor, id, request.finalizeSource);
  if (!result.ok) return fail(result.code, result.message);
  const body = await deliveryNoteBody(id, request);
  if (!body) return notFound("Lieferschein nicht gefunden.");
  return ok({ ...body, festgeschrieben: result.finalized } satisfies z.output<typeof finalizedSchema>);
}

export const DELIVERY_NOTE_FINALIZE_ROUTES: ApiRoute[] = [
  {
    method: "POST",
    path: "/lieferscheine/{id}/festschreiben",
    scope: "lieferscheine:festschreiben",
    tag: "Lieferscheine",
    summary: "Lieferscheinentwurf festschreiben",
    description:
      "Nur Lieferscheine zu einer Rechnung, mit externer Referenz aus der Quelle, für die das Token in Haben freigegeben ist. " +
      "Haben vergibt die Nummer und erzeugt das PDF, gebucht wird nichts. Idempotent: Ein festgeschriebener Lieferschein kommt " +
      "unverändert zurück. Storno und Korrektur gibt es nur in Haben.",
    requestBody: "DeliveryNoteFinalize",
    responses: { 200: { schema: "DeliveryNoteFinalized", description: "Festgeschrieben (oder schon festgeschrieben)" } },
    errors: {
      403: "Dem Token fehlt das Recht lieferscheine:festschreiben, oder der Lieferschein kommt aus einer anderen Quelle",
      422: "Ohne externe Referenz, ohne Rechnung oder nicht bereit (etwa ohne Position mit Menge); der Entwurf bleibt unverändert",
    },
    handler: finalizeHandler,
  },
];
