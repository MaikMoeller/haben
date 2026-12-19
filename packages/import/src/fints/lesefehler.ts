import type { ClientResponse, FinTSClient, Message, Segment } from "lib-fints";
import { camtOhneSaldoUndUmsaetze } from "./camt-leer.ts";
import { camtTageOhneZone } from "./camt-tage.ts";

/*
 * lib-fints wählt CAMT oder MT940 selbst (getAccountStatements, preferCamt) und sagt nicht, in welchem Format die Bank
 * geantwortet hat. map.ts braucht es für das Jahr des Buchungstags aus MT940, und die Meldung eines Lesefehlers nennt es.
 * Kann lib-fints MT940 oder CAMT nicht lesen, meldet es ab 1.6.0 eine Antwort mit success: false und dem Fehler als
 * error.cause und beendet den Dialog bei der Bank (dist/interactions/customerInteraction.js, handleClientResponse;
 * dist/dialog.js, sendAndProcess).
 *
 * Eine Ausnahme: ein Konto ohne Umsätze und ohne Saldo (Speicherstadt/haben#2629). Die Bank schickt dafür CAMT ohne Bal
 * und ohne Ntry; lib-fints verlangt einen Saldo (camtParser.ts, parseReport: "No balance information found in CAMT report",
 * Tag v1.6.0, github.com/robocode13/lib-fints) und scheitert beim Lesen. Sind alle CAMT-Nachrichten der Antwort leer
 * (camt-leer.ts), fängt Haben den Fehler hier ab und setzt statements auf [], sodass der Abruf ohne Fehler mit 0 Umsätzen
 * endet; ist nur eine von mehreren leer oder hat eine davon Buchungen, bleibt der Fehler bestehen.
 */

/** MT940 (HKKAZ) oder CAMT (HKCAZ) */
export type UmsatzFormat = "MT940" | "CAMT";

/** Antwort von lib-fints → Format der Umsätze darin */
const formate = new WeakMap<object, UmsatzFormat>();

/** Fehler, an dem lib-fints beim Lesen von Umsätzen gescheitert ist → Format der Umsätze */
const lesefehlerFormate = new WeakMap<object, UmsatzFormat>();

/** Ein Auftrag in lib-fints (CustomerOrderInteraction), soweit Haben ihn hier braucht */
interface Auftrag {
  segId: string;
  handleResponse(message: Message, response: ClientResponse): void;
}

const istObjekt = (wert: unknown): wert is object => typeof wert === "object" && wert !== null;

/** Die HICAZ-Segmente der Antwort mit ihren CAMT-Nachrichten (XML), wie lib-fints sie liest: eine je Buchungstag */
const camtSegmente = (message: Message) => message.findAllSegments<Segment & { bookedTransactions?: string[] }>("HICAZ");

const camtNachrichten = (message: Message): string[] => camtSegmente(message).flatMap((segment) => segment.bookedTransactions ?? []);

/** Kürzt Tage mit Uhrzeit oder Offset, bevor lib-fints sie liest (camt-tage.ts); rawDocuments der Antwort nutzt Haben nicht */
function camtTageKuerzen(message: Message): void {
  for (const segment of camtSegmente(message)) segment.bookedTransactions = segment.bookedTransactions?.map(camtTageOhneZone);
}

/**
 * Hängt sich an jeden Auftrag des Clients, bevor sein Dialog läuft: startCustomerOrderInteraction ist in lib-fints
 * privat, bekommt den Auftrag aber als einzige Stelle vorher, und derselbe Auftrag liest auch die Antwort nach einer TAN.
 * Den Fehler beim Lesen gibt lib-fints unverändert als error.cause der Antwort zurück, außer bei leeren CAMT-Berichten
 * ohne Saldo und ohne Umsätze.
 */
export function formatMerken(client: FinTSClient): void {
  const intern = client as unknown as { startCustomerOrderInteraction(auftrag: Auftrag): Promise<ClientResponse> };
  const starten = intern.startCustomerOrderInteraction.bind(client);
  intern.startCustomerOrderInteraction = (auftrag) => {
    const format: UmsatzFormat | undefined = auftrag.segId === "HKCAZ" ? "CAMT" : auftrag.segId === "HKKAZ" ? "MT940" : undefined;
    if (!format) return starten(auftrag);
    const lesen = auftrag.handleResponse.bind(auftrag);
    auftrag.handleResponse = (message, response) => {
      formate.set(response, format);
      if (format === "CAMT") camtTageKuerzen(message);
      try {
        lesen(message, response);
      } catch (error) {
        if (format === "CAMT" && camtOhneSaldoUndUmsaetze(camtNachrichten(message))) {
          (response as ClientResponse & { statements?: unknown[] }).statements = [];
          return;
        }
        if (istObjekt(error)) lesefehlerFormate.set(error, format);
        throw error;
      }
    };
    return starten(auftrag);
  };
}

/** Format der Umsätze in dieser Antwort; undefined, wenn sie keine Umsätze enthielt */
export function umsatzFormat(response: object): UmsatzFormat | undefined {
  return formate.get(response);
}

/** Format der Umsätze, an denen lib-fints mit diesem Fehler gescheitert ist; undefined bei jedem anderen Fehler */
export function lesefehlerFormat(error: unknown): UmsatzFormat | undefined {
  return istObjekt(error) ? lesefehlerFormate.get(error) : undefined;
}
