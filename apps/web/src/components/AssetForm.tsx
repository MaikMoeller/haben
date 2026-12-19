import { ASSET_KINDS, type AssetKind, type AssetMethod, type AssetWithdrawal, type PrivateUse } from "@haben/core";
import { useState, type FormEvent } from "react";
import { useFokusNachSperre } from "../lib/use-fokus-nach-sperre.ts";
import { useSubmitCheck } from "../lib/use-submit-check.ts";
import { Field } from "./Field.tsx";
import { AssetBasics, AssetBikePrivateUse, AssetDepreciation, AssetDisposal, AssetPrivateUse } from "./AssetFormTeile.tsx";
import { AssetPrivateUseBooked } from "./AssetPrivateUseBooked.tsx";
import { type AssetState, assetState, readAsset } from "./asset-form-lesen.ts";
import type { KostenstellenWahlwert } from "./KostenstelleWahl.tsx";

export interface AssetFormValues {
  name: string;
  kind: AssetKind;
  method: AssetMethod;
  acquisitionDate: string;
  cost: number;
  usefulLifeMonths: number | null;
  /** Nur degressiv: Basispunkte, null = Höchstsatz */
  degressiveRate: number | null;
  linearFromYear: number | null;
  memoValue: boolean;
  openingDate: string;
  openingBookValue: number;
  kost1Id: string | null;
  kost2Id: string | null;
  disposalDate: string | null;
  disposalWithdrawal: AssetWithdrawal | null;
  privateUse: PrivateUse | null;
  note: string;
}

/**
 * Felder nach der Wahl der Art: Methode und Nutzungsdauer laut AfA-Tabelle. Ohne Vorschlag (sonstige Ausstattung,
 * sonstige Transportmittel) bleibt keine Nutzungsdauer der vorigen Art stehen, etwa die sechs Jahre für Pkw; sie kommt
 * aus der AfA-Tabelle des einzelnen Wirtschaftsguts (#312)
 */
export function kindPatch(kind: AssetKind, from?: AssetKind): Partial<AssetState> {
  const suggested = ASSET_KINDS[kind];
  const years = suggested.method === "linear" ? { years: suggested.usefulLifeYears ? String(suggested.usefulLifeYears) : "" } : {};
  // Pkw und Fahrrad teilen das Häkchen „privat genutzt“, meinen aber anderes (#530); auch ein Umweg über eine andere Art,
  // etwa nach einem Fehlgriff in der Auswahl, darf es nicht mitnehmen
  const reset = from !== undefined && from !== kind ? { privateUsed: false } : {};
  return { kind, method: suggested.method, ...years, ...reset };
}

/**
 * Abschnitt „Privatnutzung“ nur bei Fahrzeugen und Sonstigen Transportmitteln (Fahrrad, #530) außerhalb von GmbH und UG;
 * nach der ersten Buchung (`locked`) nur, wenn privat genutzt: Ein leeres, gesperrtes Kästchen gehört nicht ins Formular
 * (DESIGN.md, Sprache und Umfang, Regel 2). Dann steht dort die gebuchte Privatnutzung als Liste (#3161).
 */
export function privateUseShown({ kind, available, locked, used }: { kind: AssetKind; available: boolean; locked: boolean; used: boolean }): boolean {
  return (kind === "kfz" || kind === "transport") && available && (!locked || used);
}

/**
 * Formular für eine Anlage. `locked` sperrt die Berechnungsgrundlagen (gebucht oder aus einem Beleg),
 * `lifeEditable` erlaubt trotzdem Nutzungsdauer, Abschreibung und ihre Angaben (Beleg-Anlage vor der ersten AfA),
 * `switchEditable` den Wechsel von der degressiven zur linearen AfA (auch nach der ersten Buchung), `disposalLocked` sperrt den
 * Abgang (AfA des Abgangsjahres gebucht).
 */
export function AssetForm({
  initial,
  sperren: { locked, lifeEditable, switchEditable, privateUseLocked, disposalLocked = false, costCenterLocked = false },
  privateUseAvailable,
  elektroOffered,
  kleinunternehmer = false,
  privateUseDate = null,
  inputVatDefault = false,
  showOpening,
  costCenters,
  submitLabel,
  busy,
  onSubmit,
}: {
  initial: AssetFormValues;
  sperren: {
    locked: boolean;
    lifeEditable: boolean;
    switchEditable: boolean;
    /** Privatnutzung schon gebucht: Liste statt Feldern (`AssetPrivateUseBooked`) */
    privateUseLocked: boolean;
    disposalLocked?: boolean;
    costCenterLocked?: boolean;
  };
  /** Kleinunternehmer im letzten Monat mit Privatnutzung (laufender Monat oder Abgangsmonat): Die gebuchte Privatnutzung hat dann keine Umsatzsteuer */
  kleinunternehmer?: boolean;
  /** Privatnutzung von Fahrzeug oder Fahrrad gibt es nur im Einzelunternehmen; in GmbH und UG ist sie Arbeitslohn */
  privateUseAvailable: boolean;
  /** AfA nach § 7 Abs. 2a EStG nur im Einzelunternehmen (elektroAvailable in @haben/core) */
  elektroOffered: boolean;
  /** Vorbelegung „Beim Kauf Vorsteuer gezogen“ einer Entnahme: der Anschaffungsbeleg hat Vorsteuer abgezogen */
  inputVatDefault?: boolean;
  /** Lieferung laut Beleg, nur für die Privatnutzung */
  privateUseDate?: string | null;
  showOpening: boolean;
  costCenters: KostenstellenWahlwert[];
  submitLabel: string;
  busy: boolean;
  onSubmit: (values: AssetFormValues) => void;
}) {
  const [v, setV] = useState<AssetState>(() => assetState(initial, inputVatDefault, privateUseDate));
  const set = (patch: Partial<AssetState>) => setV((prev) => ({ ...prev, ...patch }));
  const { lifeMonths, suggestion, effectiveRate, monthly, batteryOffered, batteryDeduction, firstRegistrationText, errors, values } = readAsset(
    v,
    showOpening,
    locked,
  );
  const { form, error, check } = useSubmitCheck(errors);
  // Nach einem Fehler beim Speichern steht der Fokus wieder im gesperrten Feld
  useFokusNachSperre(busy);

  function chooseKind(kind: AssetKind) {
    set(kindPatch(kind, v.kind));
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!check() || !values) return;
    onSubmit(values);
  }

  return (
    <form ref={form} className="stack" onSubmit={submit} noValidate>
      {/* Beim Speichern baut die Seite das Formular neu auf. Bis dahin getippte Eingaben gingen verloren (#1793). */}
      <fieldset className="stack plain-sections fieldset-plain" disabled={busy}>
        <AssetBasics
          v={v}
          set={set}
          chooseKind={chooseKind}
          locked={locked}
          error={error}
          costCenters={costCenters}
          costCenterLocked={costCenterLocked}
          hadKost2={initial.kost2Id !== null}
        />
        <AssetDepreciation
          v={v}
          set={set}
          error={error}
          locked={locked}
          lifeEditable={lifeEditable}
          switchEditable={switchEditable}
          elektroOffered={elektroOffered}
          showOpening={showOpening}
          lifeMonths={lifeMonths}
        />
        {/* Entnahme wie Privatnutzung nur im Einzelunternehmen; in GmbH und UG wäre sie eine verdeckte Gewinnausschüttung */}
        <AssetDisposal v={v} set={set} error={error} locked={disposalLocked} withdrawalAvailable={privateUseAvailable} />

        {privateUseShown({ kind: v.kind, available: privateUseAvailable, locked: privateUseLocked, used: v.privateUsed }) && (
          <section className="form-section" aria-labelledby="asset-private-use">
            <h3 id="asset-private-use">Privatnutzung</h3>
            {privateUseLocked && initial.privateUse ? (
              <AssetPrivateUseBooked privateUse={initial.privateUse} kleinunternehmer={kleinunternehmer} />
            ) : v.kind === "kfz" ? (
              <AssetPrivateUse
                v={v}
                set={set}
                suggestion={suggestion}
                effectiveRate={effectiveRate}
                monthly={monthly}
                battery={{ offered: batteryOffered, deduction: batteryDeduction, firstRegistration: firstRegistrationText }}
                error={error}
              />
            ) : (
              <AssetBikePrivateUse v={v} set={set} monthly={monthly} error={error} />
            )}
          </section>
        )}

        <section className="form-section" aria-labelledby="asset-note">
          <h3 id="asset-note">Notiz</h3>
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
