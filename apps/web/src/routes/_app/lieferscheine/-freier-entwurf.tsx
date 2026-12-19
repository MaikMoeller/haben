import { deliveryOutsideServiceMonths, formatQuantityWithUnit, type Leistungsangabe } from "@haben/core";
import { Link, useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { ContactCombobox, savedAsChoice } from "../../../components/ContactCombobox.tsx";
import {
  AnschriftFelder,
  anschriftFehler,
  anschriftWerte,
  DeliveryAddressFields,
  deliveryAddressInput,
  deliveryErrors,
  deliveryNachKundenwechsel,
  deliveryValues,
} from "../../../components/DeliveryAddressFields.tsx";
import { Field } from "../../../components/Field.tsx";
import { NewContactDialog } from "../../../components/NewContactDialog.tsx";
import { Optionsfelder } from "../../../components/Optionsfelder.tsx";
import { formatDate } from "../../../lib/format.ts";
import { land } from "../../../lib/land.ts";
import { useSubmitCheck } from "../../../lib/use-submit-check.ts";
import { type getDeliveryNoteDetail, saveFreeDeliveryNote } from "../../../server/functions/delivery-notes.ts";
import { type DraftPreview, DraftFrame, PREVIEW_INCOMPLETE, useDraftHeader } from "./-entwurf-rahmen.tsx";
import { FreeLines, freeLine, freeLineErrors, freeLinesInput } from "./-freie-positionen.tsx";

/*
 * Entwurf eines freien Lieferscheins ohne Auftragsbestätigung (#390): Empfänger aus den Kontakten oder nur für diesen
 * Lieferschein eingetippt, Positionen frei oder aus den Artikeln. Eine abweichende Lieferanschrift gibt es nur beim
 * Kontakt; wer eintippt, tippt gleich den Lieferort. Beim Wählen des Kunden gilt seine Vorgabe wie im Rechnungseditor (#913).
 */

type Detail = Awaited<ReturnType<typeof getDeliveryNoteDetail>>;
type Choices = NonNullable<Detail["freeChoices"]>;
/** Werte wie die Auswahl „Lieferschein an“ */
type Kind = "kontakt" | "eingetippt";

/** Mit {KUNDENNR} im Nummernformat bekäme ein Empfänger ohne Kontakt keine Nummer; die Option ist dann gesperrt (#390) */
const kinds = (needsContact: boolean) =>
  [
    { value: "kontakt", label: "Kunde aus den Kontakten" },
    {
      value: "eingetippt",
      label: "Empfänger ohne Kontakt",
      gesperrt: needsContact ? (
        <>
          Das{" "}
          <Link to="/einstellungen" search={{ bereich: "rechnungen" }}>
            Nummernformat
          </Link>{" "}
          braucht eine Kundennummer. Leg den Empfänger als Kontakt an.
        </>
      ) : undefined,
    },
  ] as const;

function useFreeDraft(data: Detail, choices: Choices) {
  const header = useDraftHeader(data);
  const [kind, setKind] = useState<Kind>(data.recipient ? "eingetippt" : "kontakt");
  const [contactId, setContactId] = useState(data.contactId ?? "");
  const [address, setAddress] = useState(anschriftWerte(data.recipient));
  const [delivery, setDelivery] = useState(deliveryValues(data.deliveryAddress, data.lieferanschriften));
  const [newContacts, setNewContacts] = useState<Choices["contacts"]>([]);
  const contacts = [...choices.contacts, ...newContacts.filter((n) => !choices.contacts.some((c) => c.id === n.id))];
  const [lines, setLines] = useState(() => (data.lines.length ? data.lines.map(freeLine) : [freeLine()]));
  const noAddress = { deliveryName: null, deliveryStrasse: null, deliveryPlz: null, deliveryOrt: null };
  const errors: Record<string, string | null> = {
    ...header.errors,
    contact: kind === "kontakt" && !contactId ? "Wähle den Kunden, an den geliefert wird." : null,
    // Ein Entwurf von vor {KUNDENNR} im Nummernformat: erst beim Festschreiben, nicht beim Speichern
    art: kind === "eingetippt" && choices.recipientNeedsContact ? "Wähle einen Kunden aus den Kontakten." : null,
    ...(kind === "eingetippt" ? anschriftFehler(address) : noAddress),
    // Lieferanschrift nur beim Kontakt; ihre Fehler unter eigenen Schlüsseln, die Felder des Empfängers heißen wie ihre
    ...Object.fromEntries(Object.entries(kind === "kontakt" ? deliveryErrors(delivery) : {}).map(([k, v]) => [`liefer.${k}`, v])),
    ...freeLineErrors(lines),
  };
  // Der Kunde des Entwurfs fehlt in der Auswahl, wenn er archiviert ist; Land und Lieferanschriften kommen dann mit dem Entwurf
  const previous = { name: data.customer, land: data.customerLand, lieferanschriften: data.lieferanschriften };
  const contact = contacts.find((c) => c.id === contactId) ?? (contactId === data.contactId ? previous : undefined);
  /** Lieferanschrift (#913): die Vorgabe des neuen Kunden; ohne Vorgabe fällt nur eine gespeicherte des bisherigen weg */
  const chooseContact = (value: string, added?: Choices["contacts"][number]) => {
    if (value !== contactId) setDelivery(deliveryNachKundenwechsel(delivery, (added ?? contacts.find((c) => c.id === value))?.lieferanschriften));
    setContactId(value);
  };
  const draft = () => ({
    ...header.values(),
    contactId: kind === "kontakt" && contactId ? contactId : null,
    recipient: kind === "eingetippt" ? address : null,
    deliveryAddress: kind === "kontakt" ? deliveryAddressInput(delivery) : null,
    lines: freeLinesInput(lines),
  });
  /** Die Eingaben, wie sie im Formular stehen, für die Rückfrage beim Verlassen; `key` einer Position ist keine */
  const inputs = { header: header.values(), kind, contactId, address, delivery, lines: lines.map(({ key: _key, ...line }) => line) };
  return {
    ...{ header, kind, setKind, contactId, chooseContact, contact, address, setAddress, delivery, setDelivery, inputs },
    ...{ lines, setLines, errors, draft, contacts, setNewContacts },
  };
}

type Form = ReturnType<typeof useFreeDraft>;

/**
 * Hinweis, keine Sperre: Die Rechnung nennt einen anderen Monat für die Lieferung als der Lieferschein. Welches Datum stimmt,
 * weiß nur der Nutzer
 */
export function invoiceDateHint(deliveryDate: string, invoice: { number: string; service: Leistungsangabe | null } | null): string | undefined {
  if (!invoice?.service || !deliveryOutsideServiceMonths(deliveryDate, invoice.service)) return undefined;
  const { belegdatum, leistungVon, leistungBis } = invoice.service;
  const from = leistungVon ?? leistungBis ?? belegdatum;
  const to = leistungBis ?? leistungVon ?? belegdatum;
  const service = from === to ? formatDate(from) : `${formatDate(from)} bis ${formatDate(to)}`;
  return `Das Lieferdatum liegt in einem anderen Monat als die Leistung auf Rechnung ${invoice.number} (${service}). Prüfe, welches Datum stimmt.`;
}

export function FreeDraft({ data, choices }: { data: Detail; choices: Choices }) {
  const navigate = useNavigate();
  const save = useServerFn(saveFreeDeliveryNote);
  const form = useFreeDraft(data, choices);
  const check = useSubmitCheck<string>(form.errors);
  const recipientName = form.kind === "eingetippt" ? form.address.name : (form.contact?.name ?? "");
  // Die Vorschau setzt nur fertige Positionen; fehlt der Empfänger oder stimmt etwas anderes nicht, sagt sie das
  const draft = form.draft();
  const blocked = Object.entries(form.errors).some(([key, error]) => error !== null && !/^[bm]\d+$/.test(key));
  const dateHint = !form.errors.deliveryDate && data.status === "draft" ? invoiceDateHint(form.header.deliveryDate, data.invoice) : undefined;
  const preview: DraftPreview = !recipientName.trim()
    ? { missing: "Das Blatt erscheint, sobald ein Empfänger gewählt ist." }
    : blocked
      ? { missing: PREVIEW_INCOMPLETE }
      : // Eine Position mit Fehler (Menge über dem Höchstwert, Bezeichnung fehlt) lehnte der Server ab: Sie wartet, bis sie stimmt
        { draft: { ...draft, lines: draft.lines.filter((_, i) => !form.errors[`b${i}`] && !form.errors[`m${i}`]) } };
  return (
    <DraftFrame
      data={data}
      header={form.header}
      check={check}
      // Speichern geht ohne Kunden; erst das Festschreiben braucht ihn
      finalizeOnly={["contact", "art"]}
      inputs={form.inputs}
      save={(basis) => save({ data: { id: data.id, draft, basis } })}
      preview={preview}
      contactId={form.kind === "kontakt" ? form.contactId : null}
      deliveryDateHint={dateHint}
      afterDelete={() => navigate({ to: "/lieferscheine", ignoreBlocker: true })}
      recipient={<Recipient form={form} needsContact={choices.recipientNeedsContact} error={(key) => check.error(key)} />}
      deliveryAddress={
        form.kind === "kontakt" && (
          <DeliveryAddressFields
            value={form.delivery}
            onChange={form.setDelivery}
            customerLand={form.contact?.land ?? land.inland}
            saved={form.contact?.lieferanschriften ?? []}
            error={(key) => check.error(`liefer.${key}`)}
          />
        )
      }
      lines={<FreeLines lines={form.lines} setLines={form.setLines} units={choices.units} articles={choices.articles} error={(key) => check.error(key)} />}
      finalizeFacts={[
        { label: form.kind === "eingetippt" ? "Empfänger" : "Kunde", value: recipientName },
        { label: "Lieferdatum", value: formatDate(form.header.deliveryDate) },
        ...draft.lines
          .filter((line) => line.quantity > 0)
          .map((line, i) => ({ label: `${i + 1}. ${line.description}`, value: formatQuantityWithUnit(line.quantity, line.unit) })),
      ]}
      finalizeText={
        <>
          {data.replaces && `Er ersetzt Lieferschein ${data.replaces.number}.`}
          {dateHint && <p>{dateHint}</p>}
        </>
      }
    />
  );
}

/**
 * Kunde aus den Kontakten oder Empfänger nur für diesen Lieferschein, als Felder im Raster der Karte „Lieferscheindaten“;
 * die Lieferanschrift des Kunden steht im Rahmen unter dem Datum
 */
function Recipient({ form, needsContact, error }: { form: Form; needsContact: boolean; error: (key: string) => string | undefined }) {
  // Neuer Kontakt im selben Schritt, wie bei der Auftragsbestätigung; er steht danach in der Auswahl
  const [newName, setNewName] = useState<string | null>(null);
  return (
    <>
      <Optionsfelder label="Lieferschein an" options={kinds(needsContact)} value={form.kind} onChange={form.setKind} error={error("art")} />
      {form.kind === "kontakt" ? (
        <Field label="Kunde" error={error("contact")}>
          {(control) => (
            <ContactCombobox
              {...control}
              rolle="kunde"
              contacts={form.contacts}
              contactId={form.contactId}
              // Ein archivierter Kunde des Entwurfs fehlt in der Auswahl; sein Name steht trotzdem im Feld
              storedName={form.contact?.name}
              onChoose={(id) => form.chooseContact(id)}
              onCreate={setNewName}
              required
            />
          )}
        </Field>
      ) : (
        <div className="form-grid delivery-address">
          <AnschriftFelder value={form.address} onChange={(patch) => form.setAddress((a) => ({ ...a, ...patch }))} error={(key) => error(key)} />
        </div>
      )}
      <NewContactDialog
        rolle="kunde"
        name={newName}
        onClose={() => setNewName(null)}
        onPickExisting={(id) => form.chooseContact(id)}
        onSaved={(contact) => {
          const added = { ...savedAsChoice(contact), land: contact.land ?? land.inland, lieferanschriften: [] };
          form.setNewContacts((previous) => [...previous, added]);
          form.chooseContact(contact.id, added);
        }}
      />
    </>
  );
}
