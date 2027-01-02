import type { PriceMode } from "@haben/core";
import { useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { type FormEvent, useRef, useState } from "react";
import type { ContactChoice } from "../../../components/ContactCombobox.tsx";
import { newLine } from "../../../components/RecurringLines.tsx";
import { useAbschnitte } from "../../../components/use-abschnitte.ts";
import { parseLine, positionenFehler } from "../../../lib/editor-lines.ts";
import { ERSTES_DATUM, LETZTES_DATUM } from "../../../lib/jahre.ts";
import { type KontaktReferenzQuelle, type ReferenzWerte, referenzenNachKundenwechsel, referenzWerte } from "../../../lib/referenzen.ts";
import { newRequestId } from "../../../lib/request-id.ts";
import { useAction } from "../../../lib/use-action.ts";
import { datumFehler, useSubmitCheck } from "../../../lib/use-submit-check.ts";
import { finalizeOrderConfirmation, type getNewOrderConfirmation } from "../../../server/functions/order-confirmations.ts";
import { useUnsaved } from "../lieferscheine/-ungespeichert.ts";
import { useQuoteSelection } from "./-bestaetigung-angebot.tsx";
import { CONFIRMATION_FORM_ID } from "./-bestaetigung-karten.tsx";

export type NewConfirmation = Awaited<ReturnType<typeof getNewOrderConfirmation>>;

/** Ein Kunde der Auswahl mit Bestellung und Vertrag als Vorgabe (#688) */
type CustomerChoice = ContactChoice & KontaktReferenzQuelle;

/** Felder der direkten Bestätigung; beim Formular zum Angebot bleiben sie ungenutzt */
function useDirectFields(direct: NewConfirmation["direct"]) {
  const [contactId, setContactId] = useState("");
  const [newName, setNewName] = useState<string | null>(null);
  const [newContact, setNewContact] = useState<CustomerChoice | null>(null);
  const [serviceFrom, setServiceFrom] = useState("");
  const [serviceTo, setServiceTo] = useState("");
  const [priceMode, setPriceMode] = useState<PriceMode>("netto");
  const [intro, setIntro] = useState(direct?.texts.kopf ?? "");
  const [note, setNote] = useState(direct?.texts.fuss ?? "");
  const [lines, setLines] = useState(() => [newLine(undefined)]);
  const special = direct?.kleinunternehmer ?? false;
  const parsed = lines.map((line) => parseLine(special ? { ...line, taxRate: 0 } : line));
  const contacts: CustomerChoice[] = direct?.contacts ?? [];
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

export function directInput(fields: DirectFields, references: ReferenzWerte, issueDate: string) {
  return {
    contactId: fields.contactId,
    issueDate,
    serviceFrom: fields.serviceFrom || null,
    serviceTo: fields.serviceTo || null,
    ...references,
    priceMode: fields.priceMode,
    intro: fields.intro,
    note: fields.note,
    // confirmationPosition gibt es nur an Rechnungszeilen (#2828), Bilder nur an Angebotszeilen (#3342); das Schema der Bestätigung ist streng
    lines: fields.parsed.map(
      ({ valid: _valid, kind: _kind, discountError: _error, confirmationPosition: _position, imageSha256: _bild, hideImage: _ohneBild, ...line }) => line,
    ),
  };
}

/** Zustand des Formulars, direkt oder zum Angebot; eigene Datei, damit der Start ihn nicht mitlädt (scripts/startcode) */
export function useConfirmation(data: NewConfirmation) {
  const navigate = useNavigate();
  const finalize = useServerFn(finalizeOrderConfirmation);
  const { busy, notice, run: runAction } = useAction();
  const { direct, quote } = data;
  // Ohne Abschnitte: nennt der Server ein Feld, steht der Fokus darauf
  const { run } = useAbschnitte({ ids: {}, felder: {}, formId: CONFIRMATION_FORM_ID, busy, runAction });
  // Nach dem Neuladen der Kundenauswahl bleibt der Schlüssel für einen erneuten Schreibversuch gleich.
  const requestId = useRef<string | null>(null);
  const fields = useDirectFields(direct);
  const selection = useQuoteSelection(quote);
  const [issueDate, setIssueDate] = useState(data.issueDate);
  // Aus dem Angebot mit dessen Referenzen vorbelegt, je Bestätigung änderbar (#3182, #4708)
  const [references, setReferences] = useState(() => referenzWerte(quote?.references ?? {}));
  const [confirming, setConfirming] = useState(false);
  // Nur die Eingaben: Was der Server liefert, etwa die Kundenauswahl, ändert sich auch ohne Zutun
  const { contactId, serviceFrom, serviceTo, priceMode, intro, note, lines } = fields;
  const direkt = [contactId, serviceFrom, serviceTo, priceMode, intro, note, lines];
  const { changed } = useUnsaved([issueDate, direkt, selection.quantities, references], busy);
  // Aus dem Angebot frühestens am Tag der Annahme, wie der Server prüft
  const minDate = quote?.decidedOn ?? ERSTES_DATUM;
  const fehler: Record<string, string | null> = {
    contact: direct && !contactId ? "Kunde fehlt." : null,
    date: datumFehler(issueDate, minDate, LETZTES_DATUM),
    serviceTo: serviceFrom && serviceTo && serviceFrom > serviceTo ? "Leistung bis darf nicht vor Leistung von liegen." : null,
    ...(direct ? positionenFehler(lines) : selection.errors),
  };
  const check = useSubmitCheck<string>(fehler);

  /** Kunde der direkten Bestätigung: Bestellung und Vertrag folgen seiner Vorgabe, eine eigene Eingabe bleibt */
  function chooseContact(id: string, chosen: CustomerChoice | undefined = fields.allContacts.find((contact) => contact.id === id)) {
    const previous = fields.allContacts.find((contact) => contact.id === contactId);
    setReferences((current) => ({ ...current, ...referenzenNachKundenwechsel(current, previous, chosen) }));
    fields.setContactId(id);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    if (check.check()) setConfirming(true);
  }

  function save() {
    const input = quote ? { quoteId: quote.id, issueDate, ...selection.input(), ...references } : directInput(fields, references, issueDate);
    void run(async () => {
      requestId.current ??= newRequestId();
      const confirmation = await finalize({ data: { requestId: requestId.current, input, selection: quote?.selection } });
      // Festgeschrieben, `geaendert` ist hier noch wahr (VerlassenNachfragen)
      await navigate({ to: "/auftragsbestaetigungen", search: { suche: confirmation.number }, ignoreBlocker: true });
    });
  }

  return {
    ...fields,
    chooseContact,
    references,
    setReferences,
    selection,
    busy,
    notice,
    geaendert: changed,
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
  };
}

export type ConfirmationFormState = ReturnType<typeof useConfirmation>;
