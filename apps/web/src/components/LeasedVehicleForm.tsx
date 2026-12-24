import { type CarDrive, formatEuro, type PrivateUseRate } from "@haben/core";
import { useState, type FormEvent } from "react";
import { useFokusNachSperre } from "../lib/use-fokus-nach-sperre.ts";
import { useSubmitCheck } from "../lib/use-submit-check.ts";
import { DRIVE_OPTIONS, rateOptions } from "./AssetFormTeile.tsx";
import { AnlageDatumFeld } from "./AnlageDatumFeld.tsx";
import { Field } from "./Field.tsx";
import { Select } from "./Select.tsx";
import { leasedRateHint } from "./asset-form-lesen.ts";
import { leasedVehicleState, type LeasedVehicleState, type LeasedVehicleValues, readLeasedVehicle } from "./leased-vehicle-form-lesen.ts";

/**
 * Formular für ein gemietetes oder geleastes Fahrzeug (#3085). `locked`: Ein Jahr ist gebucht; Listenpreis, Antrieb,
 * Satz, Umsatzsteuer, Beginn und „In Haben ab“ stehen dann fest, das Ende geht nur noch in ein ungebuchtes Jahr.
 */
export function LeasedVehicleForm({
  initial,
  locked,
  kleinunternehmer,
  submitLabel,
  busy,
  onSubmit,
}: {
  initial: LeasedVehicleValues | null;
  locked: boolean;
  /** Als Kleinunternehmer fällt keine Umsatzsteuer an (§ 19 UStG); die Wahl gilt erst für Monate mit Regelbesteuerung */
  kleinunternehmer: boolean;
  submitLabel: string;
  busy: boolean;
  onSubmit: (values: LeasedVehicleValues) => void;
}) {
  const [v, setV] = useState<LeasedVehicleState>(() => leasedVehicleState(initial));
  const set = (patch: Partial<LeasedVehicleState>) => setV((prev) => ({ ...prev, ...patch }));
  const { suggestion, rate, monthly, errors, values } = readLeasedVehicle(v);
  const { form, error, check } = useSubmitCheck(errors);
  useFokusNachSperre(busy);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!check() || !values) return;
    onSubmit(values);
  }

  return (
    <form ref={form} className="stack" onSubmit={submit} noValidate>
      <fieldset className="stack plain-sections fieldset-plain" disabled={busy}>
        <section className="form-section" aria-labelledby="fahrzeug-angaben">
          <h3 id="fahrzeug-angaben">Fahrzeug</h3>
          <Field label="Bezeichnung" error={error("name")}>
            {(control) => (
              <input
                {...control}
                value={v.name}
                onChange={(e) => set({ name: e.target.value })}
                required
                maxLength={200}
                placeholder="z. B. Leasing Škoda Enyaq, R-AB 123"
              />
            )}
          </Field>
          <div className="form-row cols-2">
            <Field label="Leasing ab" hint="Auch Miete; der erste Monat zählt voll." error={error("leaseStart")}>
              {(control) => <AnlageDatumFeld {...control} value={v.leaseStart} onChange={(wert) => set({ leaseStart: wert })} disabled={locked} required />}
            </Field>
            <Field label="Leasing bis" hint="Leer, solange du es nutzt; der letzte Monat zählt voll." error={error("leaseEnd")}>
              {(control) => <AnlageDatumFeld {...control} value={v.leaseEnd} onChange={(wert) => set({ leaseEnd: wert })} />}
            </Field>
          </div>
          <div className="form-row cols-2">
            <Field label="In Haben ab" describedBy="fahrzeug-in-haben-hinweis" error={error("openingDate")}>
              {(control) => <AnlageDatumFeld {...control} value={v.openingDate} onChange={(wert) => set({ openingDate: wert })} disabled={locked} />}
            </Field>
          </div>
          <p id="fahrzeug-in-haben-hinweis" className="field-hint">
            Leer: ab „Leasing ab“. Lief das Leasing schon vor deinem ersten Jahr in Haben oder hast du die Privatnutzung bisher von Hand gebucht: der
            Monatserste, ab dem Haben rechnen soll, etwa 01.04.2026.
          </p>
        </section>

        <section className="form-section" aria-labelledby="fahrzeug-privatnutzung">
          <h3 id="fahrzeug-privatnutzung">Privatnutzung</h3>
          <fieldset className="stack fieldset-plain" disabled={locked}>
            <Field
              label="Bruttolistenpreis (€)"
              hint="Inländischer Listenpreis bei Erstzulassung inklusive Sonderausstattung und Umsatzsteuer, nicht die Leasingrate."
              error={error("listPrice")}
            >
              {(control) => <input {...control} inputMode="decimal" value={v.listPrice} onChange={(e) => set({ listPrice: e.target.value })} required />}
            </Field>
            <div className="form-grid">
              <Field label="Antrieb">
                {(control) => <Select {...control} value={v.drive} options={DRIVE_OPTIONS} onChange={(drive) => set({ drive: drive as CarDrive })} />}
              </Field>
              {/* Wie im Formular einer Anlage (#3148), nur zählt der Beginn des Leasings statt der Anschaffung */}
              <Field label="Satz je Monat" hint={leasedRateHint(v.drive, suggestion)} announceHint>
                {(control) => (
                  <Select
                    {...control}
                    value={String(rate)}
                    options={rateOptions(suggestion, v.leaseStart, true)}
                    onChange={(r) => set({ rate: Number(r) as PrivateUseRate, rateTouched: true })}
                  />
                )}
              </Field>
            </div>
            <div className="checkbox-hinted">
              <label className="checkbox">
                <input type="checkbox" checked={v.vat} onChange={(e) => set({ vat: e.target.checked })} aria-describedby="fahrzeug-ust-hinweis" />
                Umsatzsteuer auf die Privatnutzung
              </label>
              <span id="fahrzeug-ust-hinweis" className="field-hint">
                An, wenn du die Vorsteuer aus Raten und laufenden Kosten voll ziehst; teilst du sie nach der Nutzung auf, aus.
                {kleinunternehmer && " Als Kleinunternehmer rechnet Haben ohne Umsatzsteuer; die Wahl gilt für Monate mit Regelbesteuerung."}
              </span>
            </div>
          </fieldset>
          {monthly && (
            <p className="small muted" style={{ margin: 0 }}>
              Je Monat {formatEuro(monthly.withdrawal)} Entnahme
              {monthly.vat && !kleinunternehmer
                ? `, Umsatzsteuer ${formatEuro(monthly.vat)} auf ${formatEuro(monthly.vatBase)} (1 % des Listenpreises abzüglich 20 %). Gebucht wird zum Jahresende unter Anlagen, die Umsatzsteuer kommt schon vorher in die Voranmeldung.`
                : ". Gebucht wird zum Jahresende unter Anlagen."}
            </p>
          )}
        </section>

        <section className="form-section" aria-labelledby="fahrzeug-notiz">
          <h3 id="fahrzeug-notiz">Notiz</h3>
          <Field label="Notiz" hideLabel>
            {(control) => <textarea {...control} value={v.note} onChange={(e) => set({ note: e.target.value })} maxLength={2000} />}
          </Field>
        </section>
      </fieldset>
      <div className="actions">
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {submitLabel}
        </button>
      </div>
    </form>
  );
}
