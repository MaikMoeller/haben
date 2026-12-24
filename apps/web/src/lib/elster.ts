import { formatEuro } from "@haben/core";
import type { ConfirmFact } from "../components/ConfirmDialog.tsx";
import { formatDate } from "./format.ts";
import type { Notice } from "./use-action.ts";

export type ElsterKind = "validate" | "test" | "send";
export const ELSTER_KIND_LABEL = { validate: "Prüfung", test: "Testübermittlung", send: "Übermittlung", vermerk: "Vermerk" } as const;

/** Kürzester und längster Nachweis, mit dem ein Nutzer eine unklare Übermittlung klärt (#2941); Formular und Server prüfen beide */
export const NACHWEIS_MIN = 10;
export const NACHWEIS_MAX = 2000;
/** Beginn der Meldung einer als angekommen geklärten Übermittlung; der Verlauf zeigt sie anstelle des Transfertickets */
export const EINGANG_BESTAETIGT = "Eingang bestätigt";

/** Stand einer Erklärung für ihren `Status`: Wort, Tag als Auskunft und ob noch etwas zu tun ist */
export interface FilingState {
  done: boolean;
  text: string;
  detail?: string;
}

/**
 * Stand einer Jahreserklärung: in Haben übermittelt, außerhalb abgegeben, nicht geschuldet oder offen. Nicht geschuldet ist
 * die Umsatzsteuererklärung eines Kleinunternehmers ab 2024 (§ 18 Abs. 3 UStG): Ohne Sendung und Vermerk ist dann nichts zu tun.
 */
export function filingState({
  sent,
  submitted,
  geschuldet = true,
}: {
  sent: { createdAt: string | Date } | null;
  submitted: { filedOn: string | null } | null;
  geschuldet?: boolean;
}): FilingState {
  if (sent) return { done: true, text: "Abgegeben", detail: `am ${formatDate(sent.createdAt)}` };
  if (submitted) return { done: true, text: "Abgegeben", ...(submitted.filedOn && { detail: `am ${formatDate(submitted.filedOn)}` }) };
  return geschuldet ? { done: false, text: "Offen" } : { done: true, text: "Keine Erklärung nötig" };
}

/** Antwort von ERiC als Meldung; `sentText` sagt, was nach der Echtsendung passiert ist */
export function elsterNotice(
  kind: ElsterKind,
  result: { ok: boolean; code: number; message: string; transferTicket: string | null },
  sentText: string,
): Notice {
  if (!result.ok) return { tone: "danger", text: `${ELSTER_KIND_LABEL[kind]} fehlgeschlagen (${result.code}): ${result.message}` };
  const ticket = result.transferTicket ? ` Transfer-Ticket ${result.transferTicket}.` : "";
  if (kind === "validate") return { tone: "ok", text: "ERiC hat die Daten geprüft, keine Fehler." };
  return { tone: "ok", text: kind === "test" ? `Testübermittlung erfolgreich.${ticket}` : `${sentText}${ticket}` };
}

/** Echt nur, wenn der Test-Schalter aus ist und echtes Senden überhaupt geht; sonst testweise */
export function submitKind(testOnly: boolean, canSendLive: boolean): "test" | "send" {
  return !testOnly && canSendLive ? "send" : "test";
}

/** Faktenzeile vor dem Senden: Kennzahl 83 ist negativ, wenn das Finanzamt erstattet */
export function zahllastFakt(cents: number): ConfirmFact {
  return { label: cents < 0 ? "Erstattung" : "Zahllast", value: formatEuro(Math.abs(cents)), strong: true };
}

/**
 * Faktenzeile vor dem Senden einer Jahreserklärung: das Ergebnis, das sie dem Finanzamt nennt, immer ohne Vorzeichen
 * (Abschlusszahlung oder Erstattung, Gewinn oder Verlust).
 */
export function jahresergebnisFakt(form: "ust" | "euer", cents: number): ConfirmFact {
  if (form === "ust") return { label: cents < 0 ? "Erstattung" : "Abschlusszahlung", value: formatEuro(Math.abs(cents)), strong: true };
  return { label: cents < 0 ? "Verlust" : "Gewinn", value: formatEuro(Math.abs(cents)), strong: true };
}

/** Wohin eine Nachricht oder neue Bankverbindung geht; eine falsche Steuernummer soll vor dem Senden auffallen */
export function finanzamtFakten(finanzamt: string, steuernummer: string): ConfirmFact[] {
  return [
    { label: "Finanzamt", value: finanzamt || "–" },
    { label: "Steuernummer", value: steuernummer || "–" },
  ];
}
