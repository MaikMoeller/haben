import { isUniqueViolation } from "../../errors.ts";
import { fail, type ApiRequest, type ApiResult, type Handler } from "./http.ts";

const ATTEMPTS = [1, 2, 3];

const lostRace = (error: unknown) => {
  if (isUniqueViolation(error, "invoices_external_ref")) return null;
  throw error;
};

/**
 * Anlegen mit externer Referenz (#1315): Zwischen der Suche nach der Rechnung und der Antwort kann jemand sie stornieren.
 * Dann meldet `attempt` null (respondToReference), und der Aufruf beginnt von vorn: Die Referenz ist jetzt frei, er legt die
 * neue Rechnung an. Ebenso, wenn eine gleichzeitige Anfrage am eindeutigen Index gewonnen hat, ihre Rechnung beim Nachlesen
 * aber schon nicht mehr gilt. Bis dahin ist nichts geschrieben. Für jede Wiederholung muss jemand eine weitere Rechnung
 * derselben Referenz storniert oder gelöscht haben; nach drei Versuchen ist Schluss.
 */
export function repeatWhenCancelled(attempt: (request: ApiRequest) => Promise<ApiResult | null>): Handler {
  return async (request) => {
    for (const _ of ATTEMPTS) {
      const result = await attempt(request).catch(lostRace);
      if (result) return result;
    }
    return fail(
      "unprocessable",
      "Die Rechnung zu dieser externen Referenz wurde während des Aufrufs mehrmals storniert oder gelöscht. Nichts angelegt. Schick die Anfrage noch einmal.",
    );
  };
}
