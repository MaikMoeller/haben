import type { PriceMode } from "@haben/core";
import { useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { type FormEvent, useRef, useState } from "react";
import type { ContactChoice } from "../../../components/ContactCombobox.tsx";
import { newLine } from "../../../components/RecurringLines.tsx";
import { useAbschnitte } from "../../../components/use-abschnitte.ts";
import { parseLine, positionenFehler } from "../../../lib/editor-lines.ts";
import { ERSTES_DATUM, LETZTES_DATUM } from "../../../lib/jahre.ts";
import { useAction } from "../../../lib/use-action.ts";
import { datumFehler, useSubmitCheck } from "../../../lib/use-submit-check.ts";
import { finalizeOrderConfirmation, type getNewOrderConfirmation } from "../../../server/functions/order-confirmations.ts";
import { useQuoteSelection } from "./-bestaetigung-angebot.tsx";
import { CONFIRMATION_ABSCHNITT_ID, CONFIRMATION_FELDER, CONFIRMATION_FORM_ID } from "./-bestaetigung-karten.tsx";

export type NewConfirmation = Awaited<ReturnType<typeof getNewOrderConfirmation>>;

/** Je geöffnetem Formular ein Schlüssel; getRandomValues funktioniert auch auf lokalen HTTP-Installationen. */
function newRequestId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 15) | 64;
  bytes[8] = (bytes[8]! & 63) | 128;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Felder der direkten Bestätigung; beim Formular zum Angebot bleiben sie ungenutzt */
function useDirectFields(direct: NewConfirmation["direct"]) {
  const [contactId, setContactId] = useState("");
  const [newName, setNewName] = useState<string | null>(null);
  const [newContact, setNewContact] = useState<ContactChoice | null>(null);
  const [serviceFrom, setServiceFrom] = useState("");
  const [serviceTo, setServiceTo] = useState("");
  const [orderNumber, setOrderNumber] = useState("");
  const [priceMode, setPriceMode] = useState<PriceMode>("netto");
  const [intro, setIntro] = useState(direct?.texts.kopf ?? "");
  const [note, setNote] = useState(direct?.texts.fuss ?? "");
  const [lines, setLines] = useState(() => [newLine(undefined)]);
  const special = direct?.kleinunternehmer ?? false;
  const parsed = lines.map((line) => parseLine(special ? { ...line, taxRate: 0 } : line));
  const contacts = direct?.contacts ?? [];
  const allContacts = newContact && !contacts.some((contact) => contact.id === newContact.id) ? [...contacts, newContact] : contacts;
  return {
    contactId,
    setContactId,
    newName,
    setNewName,
    setNewContact,
    allContacts,
    serviceFrom,
    setServiceFrom,
    serviceTo,
    setServiceTo,
    orderNumber,
    setOrderNumber,
    priceMode,
    setPriceMode,
    intro,
    setIntro,
    note,
    setNote,
    lines,
    setLines,
    special,
    parsed,
  };
}

type DirectFields = ReturnType<typeof useDirectFields>;

function directInput(fields: DirectFields, issueDate: string) {
  return {
    contactId: fields.contactId,
    issueDate,
    serviceFrom: fields.serviceFrom || null,
    serviceTo: fields.serviceTo || null,
    buyerOrderReference: fields.orderNumber,
    priceMode: fields.priceMode,
    intro: fields.intro,
    note: fields.note,
    // confirmationPosition gibt es nur an Rechnungszeilen (#2828); das Schema der Bestätigung ist streng
    lines: fields.parsed.map(({ valid: _valid, kind: _kind, discountError: _error, confirmationPosition: _position, ...line }) => line),
  };
}

/** Zustand des Formulars, direkt oder zum Angebot; eigene Datei, damit der Start ihn nicht mitlädt (scripts/startcode) */
export function useConfirmation(data: NewConfirmation) {
  const navigate = useNavigate();
  const finalize = useServerFn(finalizeOrderConfirmation);
  const { busy, notice, run: runAction } = useAction();
  const { direct, quote } = data;
  const abschnitte = useAbschnitte({ ids: CONFIRMATION_ABSCHNITT_ID, felder: CONFIRMATION_FELDER, formId: CONFIRMATION_FORM_ID, busy, runAction });
  // Nach dem Neuladen der Kundenauswahl bleibt der Schlüssel für einen erneuten Schreibversuch gleich.
  const requestId = useRef<string | null>(null);
  const fields = useDirectFields(direct);
  const selection = useQuoteSelection(quote);
  const [issueDate, setIssueDate] = useState(data.issueDate);
  const [confirming, setConfirming] = useState(false);
  // Aus dem Angebot frühestens am Tag der Annahme, wie der Server prüft
  const minDate = quote?.decidedOn ?? ERSTES_DATUM;
  const { contactId, serviceFrom, serviceTo, lines } = fields;
  const fehler: Record<string, string | null> = {
    contact: direct && !contactId ? "Kunde fehlt." : null,
    date: datumFehler(issueDate, minDate, LETZTES_DATUM),
    serviceTo: serviceFrom && serviceTo && serviceFrom > serviceTo ? "Leistung bis darf nicht vor Leistung von liegen." : null,
    ...(direct ? positionenFehler(lines) : selection.errors),
  };
  const check = useSubmitCheck<string>(fehler);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    abschnitte.vorPruefung(fehler);
    if (check.check()) setConfirming(true);
  }

  function save() {
    const input = quote ? { quoteId: quote.id, issueDate, ...selection.input() } : directInput(fields, issueDate);
    void abschnitte.run(async () => {
      requestId.current ??= newRequestId();
      const confirmation = await finalize({ data: { requestId: requestId.current, input, selection: quote?.selection } });
      await navigate({ to: "/auftragsbestaetigungen", search: { suche: confirmation.number } });
    });
  }

  return {
    ...fields,
    selection,
    busy,
    notice,
    direct,
    quote,
    issueDate,
    setIssueDate,
    minDate,
    check,
    submit,
    save,
    confirming,
    setConfirming,
    abschnitt: abschnitte.abschnitt,
  };
}

export type ConfirmationFormState = ReturnType<typeof useConfirmation>;
