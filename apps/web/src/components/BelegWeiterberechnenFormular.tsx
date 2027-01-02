import { amountError, formatDecimal, formatEuro, formatQuantity, parseEuro, parseQuantity } from "@haben/core";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useState } from "react";
import { errorMessage } from "../lib/format.ts";
import { unitOptions } from "../lib/units.ts";
import { type Notice, useAction } from "../lib/use-action.ts";
import { useErstesFeld } from "../lib/use-erstes-feld.ts";
import { useFokusNachSperre } from "../lib/use-fokus-nach-sperre.ts";
import { useSubmitCheck } from "../lib/use-submit-check.ts";
import { rechargeAmount, suggestedUnitPrice } from "../lib/weiterberechnung.ts";
import { getRechargeChoices, saveRecharge } from "../server/functions/weiterberechnung.ts";
import { ComboField } from "./ComboField.tsx";
import type { SavedContact } from "./ContactForm.tsx";
import { type ContactChoice, ContactCombobox, replaceContactChoice, savedAsChoice } from "./ContactCombobox.tsx";
import { Field } from "./Field.tsx";
import { NewContactDialog } from "./NewContactDialog.tsx";
import { NoticeBanner } from "./NoticeBanner.tsx";
import { Select } from "./Select.tsx";

/** Was das Formular ändert; null = neue Weiterberechnung */
export type WeiterberechnungWerte = {
  id: string;
  contactId: string;
  contactName: string;
  description: string;
  quantity: number;
  unit: string;
  costCents: number;
  unitPriceCents: number;
};

/** Kunden und eigene Einheiten zur Auswahl, erst geladen, wenn das Formular offen ist */
function useAuswahl() {
  const laden = useServerFn(getRechargeChoices);
  const [kunden, setKunden] = useState<ContactChoice[] | null>(null);
  const [einheiten, setEinheiten] = useState<string[]>([]);
  const [fehler, setFehler] = useState<Notice>(null);
  useEffect(() => {
    laden()
      .then(({ customers, units }) => {
        setKunden(customers);
        setEinheiten(units);
      })
      .catch((e) => setFehler({ tone: "danger", text: errorMessage(e) }));
  }, [laden]);
  return {
    kunden: kunden ?? [],
    einheiten,
    fehler,
    /** Statt „Kein Kunde passt.“, solange die Kunden fehlen; anlegen lässt sich dann auch keiner, er könnte schon da sein */
    ohneKunden: kunden ? null : fehler ? "Die Kunden ließen sich nicht laden." : "Kunden werden geladen …",
    neuerKunde: (kunde: ContactChoice) => setKunden((liste) => [...(liste ?? []).filter((c) => c.id !== kunde.id), kunde]),
    geaenderterKunde: (kunde: SavedContact) => setKunden((liste) => liste && replaceContactChoice(liste, kunde, "kunde")),
  };
}

const alsText = (cents: number | null) => (cents === null ? "" : formatDecimal(cents));

/** Eingaben und Prüfung. Der Verkaufspreis folgt Kostenanteil und Menge, bis man ihn selbst einträgt */
function useEingaben(zeile: WeiterberechnungWerte | null, frei: number, vorschlag: string) {
  const [contactId, setContactId] = useState(zeile?.contactId ?? "");
  const [bezeichnung, setBezeichnung] = useState(zeile?.description ?? vorschlag);
  const [menge, setMengeText] = useState(formatQuantity(zeile?.quantity ?? 1000));
  const [einheit, setEinheit] = useState(zeile?.unit ?? "Stk.");
  const [anteil, setAnteilText] = useState(formatDecimal(zeile?.costCents ?? frei));
  const [preis, setPreisText] = useState(alsText(zeile ? zeile.unitPriceCents : suggestedUnitPrice(frei, 1000)));
  const [preisVonHand, setPreisVonHand] = useState(zeile !== null && zeile.unitPriceCents !== suggestedUnitPrice(zeile.costCents, zeile.quantity));
  const quantity = parseQuantity(menge);
  const costCents = parseEuro(anteil);
  const unitPriceCents = parseEuro(preis);
  const folgen = (cost: string, amount: string) => {
    if (!preisVonHand) setPreisText(alsText(suggestedUnitPrice(parseEuro(cost), parseQuantity(amount))));
  };
  return {
    contactId,
    setContactId,
    bezeichnung,
    setBezeichnung,
    menge,
    setMenge: (text: string) => {
      setMengeText(text);
      folgen(anteil, text);
    },
    einheit,
    setEinheit,
    anteil,
    setAnteil: (text: string) => {
      setAnteilText(text);
      folgen(text, menge);
    },
    preis,
    setPreis: (text: string) => {
      setPreisText(text);
      setPreisVonHand(true);
    },
    quantity,
    costCents,
    unitPriceCents,
    fehler: {
      kunde: contactId ? null : "Wähle den Kunden.",
      bezeichnung: bezeichnung.trim() ? null : "Trag ein, was auf der Rechnung stehen soll.",
      menge: quantity ? null : "Trag die Menge ein, etwa 1 oder 2,5.",
      anteil:
        costCents === null || costCents <= 0 ? amountError("einen Betrag über 0", 4_990) : costCents > frei ? `Trag höchstens ${formatEuro(frei)} ein.` : null,
      preis: unitPriceCents === null || unitPriceCents <= 0 ? amountError("den Einzelpreis", 4_990) : null,
    },
  };
}

type Eingaben = ReturnType<typeof useEingaben>;

/** Einen Teil des Belegs einem Kunden zuordnen oder die Zuordnung ändern. `frei` ist, was der Kostenanteil höchstens sein darf */
export function BelegWeiterberechnenFormular({
  documentId,
  zeile,
  weitere,
  frei,
  vorschlag,
  fertig,
  abbrechen,
}: {
  documentId: string;
  zeile: WeiterberechnungWerte | null;
  /** Darüber stehen schon Weiterberechnungen: Ein neuer Teil setzt sich dann mit Linie und Überschrift ab */
  weitere: boolean;
  frei: number;
  vorschlag: string;
  fertig: () => Promise<void>;
  abbrechen: () => void;
}) {
  const speichern = useServerFn(saveRecharge);
  const auswahl = useAuswahl();
  const e = useEingaben(zeile, frei, vorschlag);
  const { busy, notice, run } = useAction();
  useFokusNachSperre(busy);
  const felder = useErstesFeld<HTMLDivElement>();
  const pruefung = useSubmitCheck(e.fehler);
  const [neuerKunde, setNeuerKunde] = useState<string | null>(null);
  const kundeWaehlen = (kunde: ContactChoice) => {
    auswahl.neuerKunde(kunde);
    e.setContactId(kunde.id);
  };
  const absenden = () =>
    run(async () => {
      const { contactId, bezeichnung, einheit, quantity, costCents, unitPriceCents } = e;
      if (quantity === null || costCents === null || unitPriceCents === null) return;
      const recharge = { contactId, description: bezeichnung.trim(), quantity, unit: einheit, costCents, unitPriceCents };
      await speichern({ data: { documentId, ...(zeile ? { id: zeile.id } : {}), recharge } });
      await fertig();
    });
  return (
    <>
      <form
        ref={pruefung.form}
        noValidate
        aria-label={zeile ? "Weiterberechnung ändern" : "An Kunden weiterberechnen"}
        onSubmit={(event) => {
          event.preventDefault();
          if (pruefung.check()) void absenden();
        }}
      >
        <fieldset className="fieldset-plain" disabled={busy}>
          <div ref={felder} className="stack" style={weitere && !zeile ? { borderTop: "1px solid var(--border-color)", paddingTop: 16 } : undefined}>
            {(zeile || weitere) && (
              <h3 className="small muted" style={{ margin: 0 }}>
                {zeile ? `Weiterberechnung an ${zeile.contactName} ändern` : "Weiterer Teil"}
              </h3>
            )}
            <div className="form-row cols-2">
              <Field label="Kunde" error={pruefung.error("kunde")}>
                {(control) => (
                  <ContactCombobox
                    {...control}
                    required
                    rolle="kunde"
                    contacts={auswahl.kunden}
                    contactId={e.contactId}
                    storedName={zeile?.contactName ?? ""}
                    onChoose={e.setContactId}
                    onContactSaved={auswahl.geaenderterKunde}
                    {...(auswahl.ohneKunden ? { noHits: auswahl.ohneKunden } : { onCreate: setNeuerKunde })}
                  />
                )}
              </Field>
              <Field label="Bezeichnung" hint="Steht so auf der Rechnung." error={pruefung.error("bezeichnung")}>
                {(control) => <input {...control} required maxLength={500} value={e.bezeichnung} onChange={(ev) => e.setBezeichnung(ev.target.value)} />}
              </Field>
            </div>
            <BetragsFelder e={e} frei={frei} einheiten={auswahl.einheiten} error={pruefung.error} />
            <NoticeBanner notice={auswahl.fehler} />
            <NoticeBanner notice={notice} />
            <div className="actions">
              <button type="button" className="btn" onClick={abbrechen}>
                Abbrechen
              </button>
              <button type="submit" className="btn btn-primary">
                {zeile ? "Speichern" : "Weiterberechnung anlegen"}
              </button>
            </div>
          </div>
        </fieldset>
      </form>
      <NewContactDialog
        rolle="kunde"
        name={neuerKunde}
        onSaved={(saved) => kundeWaehlen(savedAsChoice(saved))}
        onPickExisting={(id) => e.setContactId(id)}
        onClose={() => setNeuerKunde(null)}
      />
    </>
  );
}

/** Menge mit Einheit, Kostenanteil und Einzelpreis wie im Rechnungseditor, darunter der Betrag auf der Rechnung */
function BetragsFelder({
  e,
  frei,
  einheiten,
  error,
}: {
  e: Eingaben;
  frei: number;
  einheiten: readonly string[];
  error: (feld: keyof Eingaben["fehler"]) => string | undefined;
}) {
  const { quantity, unitPriceCents } = e;
  const position =
    quantity && unitPriceCents
      ? `${formatQuantity(quantity)} × ${formatEuro(unitPriceCents)} = ${formatEuro(rechargeAmount({ quantity, unitPriceCents }))} netto`
      : "–";
  return (
    <>
      <div className="form-row cols-3">
        <Field label="Menge" error={error("menge")}>
          {(control) => (
            <ComboField name="Menge und Einheit">
              <input {...control} required className="num" inputMode="decimal" value={e.menge} onChange={(ev) => e.setMenge(ev.target.value)} />
              <Select
                label="Einheit"
                value={e.einheit}
                options={unitOptions(einheiten, e.einheit).map((unit) => ({ value: unit, label: unit }))}
                onChange={e.setEinheit}
              />
            </ComboField>
          )}
        </Field>
        <Field label="Kostenanteil" hint={`Für die ganze Menge, höchstens ${formatEuro(frei)}`} error={error("anteil")}>
          {(control) => (
            <input
              {...control}
              required
              className="amount"
              inputMode="decimal"
              placeholder="0,00"
              value={e.anteil}
              onChange={(ev) => e.setAnteil(ev.target.value)}
            />
          )}
        </Field>
        <Field label="Einzelpreis netto" hint="Je Einheit" error={error("preis")}>
          {(control) => (
            <input
              {...control}
              required
              className="amount"
              inputMode="decimal"
              placeholder="0,00"
              value={e.preis}
              onChange={(ev) => e.setPreis(ev.target.value)}
            />
          )}
        </Field>
      </div>
      {/* Ohne aria-live: Er wechselt mit jeder Ziffer */}
      <p className="small muted" style={{ margin: 0 }}>
        Auf der Rechnung: <span className="amount">{position}</span>
      </p>
    </>
  );
}
