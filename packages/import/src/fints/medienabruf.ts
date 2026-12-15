import type { ClientResponse, FinTSClient } from "lib-fints";

/**
 * Nach der Anmeldung ruft lib-fints im selben Dialog die TAN-Medien ab (HKTAB), wenn das gewählte Verfahren ein Medium
 * kennt (dist/interactions/initDialogInteraction.js, handleResponse). Ab 1.7.0 lässt eine Ablehnung davon die ganze
 * Synchronisierung scheitern (README „Errors“, robocode13/lib-fints#57); als optional nimmt lib-fints nur HKSPA aus
 * (dist/client.js, synchronize, withDialogError). Sparkassen lehnen HKTAB ab, gerade wenn das Medium „Alle Geräte“ ist
 * (sparkasse-medium.ts). BPD, UPD und Kundensystem-ID stehen dann schon in der Konfiguration; nur die Medienliste fehlt.
 * Haben behandelt HKTAB darum wie lib-fints HKSPA: Die Antworten der Bank bleiben in bankAnswers, das Ergebnis zählt.
 * HKSPA selbst nimmt lib-fints nur in synchronize() aus, nicht nach einer Freigabe (synchronizeWithTan); dort ebenso.
 * Die Antworten je Auftrag hält nur der private Dialog des Clients (currentDialog.responses).
 */
const OPTIONAL = new Set(["HKTAB", "HKSPA", "HKEND"]);

interface Intern {
  currentDialog?: { responses: Map<string, ClientResponse> };
}

export function ohneAbgelehntenMedienabruf(client: FinTSClient, response: ClientResponse): ClientResponse {
  if (response.success || response.requiresTan || response.error) return response;
  const antworten = (client as unknown as Intern).currentDialog?.responses;
  const anmeldung = antworten?.get("HKIDN");
  if (!antworten || !anmeldung?.success || anmeldung.requiresTan) return response;
  const gescheitert = [...antworten].filter(([, a]) => !a.success);
  const nurOptionale = gescheitert.length > 0 && gescheitert.every(([segId, a]) => OPTIONAL.has(segId) && !a.error);
  if (!nurOptionale) return response;
  return { ...response, success: true };
}
