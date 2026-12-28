import { formatiereUstId, gruppierteIban } from "@haben/core";
import { type ComponentProps, useId, useRef } from "react";
import type { ContactInput } from "../server/modules/stammdaten/index.ts";
import { Field } from "./Field.tsx";
import { IbanInput } from "./IbanInput.tsx";
import { ContactKommunikation } from "./ContactKommunikation.tsx";
import { ContactKundenart } from "./ContactKundenart.tsx";
import { ContactTagsField } from "./ContactTagsField.tsx";
import type { KommunikationEintrag } from "@haben/core";

// Abschnitte des Kontaktformulars (ContactForm): Allgemein, Anschrift, Steuer und Zahlung, Rechnungen

export interface IbanSuggestion {
  iban: string;
  source: "e-rechnung" | "ki" | "girocode";
  /** Textausschnitt des Belegs, in dem die IBAN steht (KI-Auslesung) */
  fundstelle: string | null;
  /** Prüfziffer nach ISO 13616 stimmt */
  valid: boolean;
}

export type Kontaktrollen = Required<Pick<ContactInput, "isCustomer" | "isSupplier">>;

/** Abschnitt „Allgemein“: Name, Rolle, Kundenart, Kontaktwege und Nummern; isNew: beim Anlegen nennt das Feld Kundennummer die voraussichtlich nächste (nextNumber) */
export function ContactBasics({
  initial,
  isNew,
  nextNumber,
  kommunikation,
  onKommunikation,
  rollen,
  onRollen,
  onGeaendert,
  tags,
}: {
  initial: ContactInput;
  isNew: boolean;
  nextNumber: string | null;
  kommunikation: KommunikationEintrag[];
  onKommunikation: (liste: KommunikationEintrag[]) => void;
  /** Gewählte Rollen; die Seite hält sie, weil die DATEV-Personenkonten ihnen folgen (#1439) */
  rollen: Kontaktrollen;
  onRollen: (rollen: Kontaktrollen) => void;
  /** Eine Änderung ohne `input`-Ereignis, hier an der Kundenart: zählt für „Ohne Speichern verlassen?“ (#2550) */
  onGeaendert: () => void;
  /** Feld „Tags“ (#2377); ohne, etwa im Dialog aus einem Beleg, fehlt es und die Tags bleiben, wie sie sind */
  tags?: ComponentProps<typeof ContactTagsField> | undefined;
}) {
  const sammelHinweisId = useId();
  return (
    <section className="form-section" aria-labelledby="contact-basics">
      <h2 id="contact-basics">Allgemein</h2>
      <Field label="Name oder Firma">
        {(control) => <input {...control} name="name" defaultValue={initial.name} required autoComplete="off" placeholder="z. B. Muster GmbH" />}
      </Field>
      <fieldset className="field-group" style={{ border: 0, padding: 0, margin: 0 }}>
        <legend className="small">Rolle</legend>
        {/* defaultChecked, nicht checked: Eine Rolle, die jemand vor der Hydration wählt, steht nicht in rollen, und das nächste
            Neuzeichnen nähme sie zurück. Gespeichert wird, was im Formular steht. */}
        <div style={{ display: "flex", gap: 20, flexWrap: "wrap" }}>
          <label className="checkbox">
            <input
              type="checkbox"
              name="isCustomer"
              defaultChecked={initial.isCustomer ?? true}
              onChange={(e) => onRollen({ ...rollen, isCustomer: e.target.checked })}
            />
            Kunde
          </label>
          <label className="checkbox">
            <input
              type="checkbox"
              name="isSupplier"
              defaultChecked={initial.isSupplier ?? false}
              onChange={(e) => onRollen({ ...rollen, isSupplier: e.target.checked })}
            />
            Lieferant
          </label>
        </div>
        <p className="field-hint">Kunden stehen bei Rechnungen und Angeboten zur Auswahl, Lieferanten bei den Belegen. Beides geht.</p>
        {/* Gesperrte Felder gehen nicht mit: Wer kein Kunde ist, speichert auch keinen Sammelkontakt (#3442) */}
        <div className="checkbox-hinted">
          <label className="checkbox">
            <input
              type="checkbox"
              name="isSammelkontakt"
              defaultChecked={initial.isSammelkontakt ?? false}
              disabled={!rollen.isCustomer}
              aria-describedby={sammelHinweisId}
            />
            Sammelkontakt
          </label>
          <span id={sammelHinweisId} className="field-hint">
            Für viele Privatkunden, etwa aus einem Webshop: Rechnungen ohne USt-IdNr. des Käufers lassen sich diesem Kunden zuordnen, wenn das Fremdsystem ihn
            nennt.
          </span>
        </div>
      </fieldset>
      <ContactKundenart istKunde={rollen.isCustomer} initial={initial.kundenart ?? "ungeklaert"} onGeaendert={onGeaendert} />
      {tags && <ContactTagsField {...tags} />}
      <ContactKommunikation value={kommunikation} onChange={onKommunikation} />
      <div className="form-row cols-2">
        <Field label="Kundennummer" hint={isNew && nextNumber ? `Leer lassen: Haben vergibt die nächste Nummer, voraussichtlich ${nextNumber}.` : undefined}>
          {(control) => (
            <input {...control} name="kundennummer" defaultValue={initial.kundennummer} placeholder={isNew && nextNumber ? nextNumber : "optional"} />
          )}
        </Field>
        <Field label="Lieferantennummer">
          {(control) => (
            <input
              {...control}
              name="lieferantennummer"
              defaultValue={initial.lieferantennummer}
              placeholder="optional, z. B. deine Kundennummer beim Lieferanten"
            />
          )}
        </Field>
      </div>
    </section>
  );
}

type IbanEingabe = { value: string; onChange: (iban: string) => void; suggestion: IbanSuggestion | null };

/** Abschnitt „Steuer und Zahlung“: USt-IdNr. (gehört dem Formular, für den Hinweis auf gleiche Nummern) und IBAN samt Vorschlag vom Beleg */
export function ContactTax({
  ustId,
  onUstId,
  iban,
  error,
}: {
  ustId: string;
  onUstId: (ustId: string) => void;
  /** null: Die IBANs stehen in der Karte „Bankverbindungen“ (#915) */
  iban: IbanEingabe | null;
  error: (name: "ustId" | "iban") => string | undefined;
}) {
  return (
    <section className="form-section" aria-labelledby="contact-tax">
      <h2 id="contact-tax">Steuer und Zahlung</h2>
      <div className="form-row cols-2">
        <Field label="USt-IdNr." error={error("ustId")}>
          {(control) => (
            <input
              {...control}
              name="ustId"
              value={ustId}
              // Wie in den Firmendaten: ohne Trennzeichen beim Tippen am Ende und beim Verlassen, sonst springt der Cursor
              onChange={(e) => onUstId(e.target.selectionStart === e.target.value.length ? formatiereUstId(e.target.value) : e.target.value)}
              onBlur={(e) => onUstId(formatiereUstId(e.target.value))}
              placeholder="DE123456789"
              className="mono"
              spellCheck={false}
              autoCapitalize="off"
            />
          )}
        </Field>
        {iban ? (
          <IbanFeld iban={iban} error={error("iban")} />
        ) : (
          <p className="small muted" style={{ margin: 0, alignSelf: "center" }}>
            IBANs stehen unter <a href="#bankverbindungen-heading">Bankverbindungen</a>.
          </p>
        )}
      </div>
    </section>
  );
}

function IbanFeld({ iban, error }: { iban: IbanEingabe; error: string | undefined }) {
  const input = useRef<HTMLInputElement>(null);
  const { value, onChange, suggestion } = iban;
  const uebernehmen = (vorschlag: string) => {
    onChange(gruppierteIban(vorschlag));
    input.current?.focus();
  };
  return (
    <div className="stack" style={{ gap: 4 }}>
      <Field label="IBAN" error={error} describedBy={suggestion ? "iban-suggestion" : undefined}>
        {(control) => (
          <IbanInput
            {...control}
            ref={input}
            name="iban"
            value={value}
            onChange={onChange}
            placeholder="DE00 0000 0000 0000 0000 00"
            className="mono"
            spellCheck={false}
            autoCapitalize="off"
          />
        )}
      </Field>
      {suggestion && <IbanSuggestionHint suggestion={suggestion} onTake={() => uebernehmen(suggestion.iban)} />}
    </div>
  );
}

/** Abschnitt „Rechnungen“: Sprache und Anrede (#3847) */
export function ContactInvoices({ initial }: { initial: ContactInput }) {
  return (
    <section className="form-section" aria-labelledby="contact-invoices">
      <h2 id="contact-invoices">Rechnungen</h2>
      <div className="form-row cols-2">
        <Field label="Sprache von Rechnungen und Angeboten">
          {(control) => (
            <select {...control} name="language" defaultValue={initial.language ?? "de"}>
              <option value="de">Deutsch</option>
              <option value="en">Englisch</option>
            </select>
          )}
        </Field>
        <Field label="Anrede" hint="Für {anrede} ohne gewählten Ansprechpartner, etwa „Sehr geehrte Frau Muster“. Leer steht dort „Guten Tag“.">
          {(control) => <input {...control} name="anrede" maxLength={100} defaultValue={initial.anrede ?? ""} autoComplete="off" />}
        </Field>
      </div>
    </section>
  );
}

/** Vorschlag unter dem Feld: IBAN in Vierergruppen, Herkunft, Fundstelle und Prüfziffer; übernommen wird nur auf Klick */
function IbanSuggestionHint({ suggestion, onTake }: { suggestion: IbanSuggestion; onTake: () => void }) {
  return (
    <div id="iban-suggestion" className="small muted" style={{ overflowWrap: "anywhere" }}>
      Vorschlag vom Beleg: <span className="mono">{suggestion.iban.replace(/(.{4})/g, "$1 ").trim()}</span>,{" "}
      {suggestion.source === "e-rechnung" ? "aus der E-Rechnung (BT-84)" : suggestion.source === "girocode" ? "aus dem GiroCode" : "aus der KI-Auslesung"}
      {suggestion.fundstelle && <> („{suggestion.fundstelle}“)</>}.{" "}
      {suggestion.valid ? "Prüfziffer stimmt." : <strong style={{ color: "var(--danger-ink)" }}>Prüfziffer stimmt nicht.</strong>} Prüfe die IBAN beim
      Lieferanten, bevor du sie übernimmst.{" "}
      <button type="button" className="link-button" onClick={onTake}>
        IBAN übernehmen
      </button>
    </div>
  );
}
