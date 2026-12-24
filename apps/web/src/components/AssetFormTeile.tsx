import {
  ASSET_KINDS,
  ASSET_METHODS,
  type AssetKind,
  type AssetMethod,
  usesUsefulLife,
  CAR_DRIVES,
  type CarDrive,
  electricPriceLimit,
  formatEuro,
  PRIVATE_USE_RATE_LABELS,
  parseEuro,
  type PrivateUseRate,
  type privateUseMonth,
} from "@haben/core";
import { AssetBattery, type BatteryView } from "./AssetBattery.tsx";
import { AssetMethodOptions, euro, hasMethodHint } from "./AssetMethodOptions.tsx";
import { AssetPrivateUsePreview } from "./AssetPrivateUsePreview.tsx";
import { AnlageDatumFeld } from "./AnlageDatumFeld.tsx";
import { Field } from "./Field.tsx";
import { KostenstelleWahl, kostenstellenEintraege, type KostenstellenWahlwert } from "./KostenstelleWahl.tsx";
import { type AssetErrorKey, type AssetState, rateHint } from "./asset-form-lesen.ts";
import { FieldGroup } from "./FieldGroup.tsx";
import { Select, type SelectOption } from "./Select.tsx";

/* Abschnitte des Formulars für eine Anlage (AssetForm.tsx) */

type TeilProps = { v: AssetState; set: (patch: Partial<AssetState>) => void; error: (key: AssetErrorKey) => string | undefined };

const KIND_OPTIONS: SelectOption[] = Object.entries(ASSET_KINDS).map(([value, k]) => ({ value, label: k.label }));
export const DRIVE_OPTIONS: SelectOption[] = Object.entries(CAR_DRIVES).map(([value, label]) => ({ value, label }));

/**
 * Einträge von „Satz je Monat“, je mit dem Fall, für den der Satz gilt (§ 6 Abs. 1 Nr. 4 Satz 2 EStG, docs/anlagen.md).
 * Der Vorschlag steht in der Bezeichnung, damit das geschlossene Feld ihn zeigt. Die Preisgrenze für 0,25 % hängt am
 * Anschaffungsdatum (§ 52 Abs. 12 Sätze 4 bis 6 EStG, `electricPriceLimit`); ohne Datum heißt sie nur so. Bei Miete und
 * Leasing (#3085) zählt statt der Anschaffung der Beginn (BMF-Schreiben vom 05.11.2021, Rdnr. 21).
 */
export function rateOptions(suggestion: PrivateUseRate | null, acquisitionDate: string, leasing = false): SelectOption[] {
  const limit = acquisitionDate ? `${euro(electricPriceLimit(acquisitionDate))} Listenpreis` : null;
  const spaeter = acquisitionDate >= "2031-01-01";
  const ab = spaeter ? (leasing ? "Leasing 2019 bis 2030" : "2019 bis 2030 angeschafft") : leasing ? "Leasing ab 2019" : "Ab 2019 angeschafft";
  const in2019 = acquisitionDate >= "2019-01-01" && acquisitionDate < "2020-01-01";
  const descriptions: Record<100 | 50 | 25, string> = {
    100: spaeter
      ? "Ab 2031 endet die Begünstigung für neu angeschaffte oder geleaste Fahrzeuge"
      : `Verbrenner, Hybride ohne Begünstigung und jedes Auto, ${leasing ? "dessen Leasing vor 2019 begann" : "das vor 2019 angeschafft wurde"}`,
    50: in2019
      ? `Begünstigter Plug-in-Hybrid oder Elektroauto (2019 alle, ab 2020 über ${limit})`
      : `${ab}: begünstigter Plug-in-Hybrid oder Elektroauto über ${limit ?? "der Preisgrenze"}`,
    25: `${in2019 ? "Ab 2020" : ab}: Elektroauto bis ${limit ?? "zur Preisgrenze"}`,
  };
  return ([100, 50, 25] as const).map((r) => ({
    value: String(r),
    label: r === suggestion ? `${PRIVATE_USE_RATE_LABELS[r]} (Vorschlag)` : (PRIVATE_USE_RATE_LABELS[r] ?? ""),
    description: descriptions[r],
  }));
}

export function AssetBasics({
  v,
  set,
  chooseKind,
  locked,
  error,
  costCenters,
  costCenterLocked,
  hadKost2,
}: TeilProps & { chooseKind: (kind: AssetKind) => void; locked: boolean; costCenters: KostenstellenWahlwert[]; costCenterLocked: boolean; hadKost2: boolean }) {
  const kost2 = kostenstellenEintraege(costCenters, v.kost2Id ?? "", "kost2");
  return (
    <section className="form-section" aria-labelledby="asset-basics">
      <h3 id="asset-basics">Anlage</h3>
      <Field label="Bezeichnung" error={error("name")}>
        {(control) => (
          <input
            {...control}
            value={v.name}
            onChange={(e) => set({ name: e.target.value })}
            required
            maxLength={200}
            placeholder="z. B. VW Passat, Kennzeichen R-AB 123"
          />
        )}
      </Field>
      <div className="form-row cols-2">
        <Field label="Art" className="asset-wahl">
          {(control) => <Select {...control} value={v.kind} options={KIND_OPTIONS} onChange={(kind) => chooseKind(kind as AssetKind)} disabled={locked} />}
        </Field>
        <Field label="Anschaffungsdatum" error={error("acquisitionDate")}>
          {(control) => (
            <AnlageDatumFeld {...control} value={v.acquisitionDate} onChange={(wert) => set({ acquisitionDate: wert })} disabled={locked} required />
          )}
        </Field>
      </div>
      <Field label="Anschaffungskosten netto (€)" error={error("cost")}>
        {(control) => <input {...control} inputMode="decimal" value={v.cost} onChange={(e) => set({ cost: e.target.value })} disabled={locked} />}
      </Field>
      <KostenstelleWahl kostenstellen={costCenters} value={v.kost1Id ?? ""} disabled={costCenterLocked} onChange={(id) => set({ kost1Id: id || null })} />
      {/* Auch nach dem Abwählen einer archivierten Zuordnung bleibt der Fokus bis zum Speichern am Feld. */}
      {(hadKost2 || kost2.length > 1) && (
        <Field label="Kostenstelle (KOST2)">
          {(control) => (
            <Select {...control} options={kost2} value={v.kost2Id ?? ""} disabled={costCenterLocked} onChange={(id) => set({ kost2Id: id || null })} />
          )}
        </Field>
      )}
    </section>
  );
}

export function AssetOpening({ v, set, locked, error }: TeilProps & { locked: boolean }) {
  return (
    <>
      <div className="form-row cols-2">
        <Field label="Erster Tag in Haben" describedBy="opening-hint" error={error("openingDate")}>
          {(control) => <AnlageDatumFeld {...control} value={v.openingDate} onChange={(wert) => set({ openingDate: wert })} disabled={locked} required />}
        </Field>
        <Field label="Restbuchwert zum Vortag (€)" describedBy="opening-hint" error={error("opening")}>
          {(control) => (
            <input {...control} inputMode="decimal" value={v.openingBookValue} onChange={(e) => set({ openingBookValue: e.target.value })} disabled={locked} />
          )}
        </Field>
      </div>
      <p id="opening-hint" className="field-hint">
        Aus dem Anlagenverzeichnis der bisherigen Buchhaltung: der erste Tag, an dem Haben die Anlage führt (ein Monatserster oder der Anschaffungstag), und der
        Buchwert am Tag davor, etwa 01.01. und der Buchwert zum 31.12. des Vorjahres. Haben schreibt ab diesem Monat über die restliche Nutzungsdauer ab.
      </p>
    </>
  );
}

const VERKAUF_HINWEIS = "Bis zum Abgangsmonat wird abgeschrieben, der Rest geht als Restbuchwert in die Ausgaben. Einen Verkauf stellst du als Rechnung.";
const ENTNAHME_HINWEIS =
  "Bis zum Abgangsmonat wird abgeschrieben. Der Entnahmewert zählt in der EÜR als Einnahme, der Restbuchwert als Ausgabe; gebucht wird mit der AfA des Jahres.";

/**
 * Abgang mit Datum und, im Einzelunternehmen, der Art (#1970): Bei einer Entnahme Entnahmewert und Vorsteuer beim Kauf.
 * `locked`: Die AfA des Abgangsjahres ist gebucht.
 */
export function AssetDisposal({ v, set, error, locked, withdrawalAvailable }: TeilProps & { locked: boolean; withdrawalAvailable: boolean }) {
  const kindShown = withdrawalAvailable && v.disposalDate !== "";
  const entnahme = kindShown && v.disposalKind === "entnahme";
  return (
    <section className="form-section" aria-labelledby="asset-disposal">
      <h3 id="asset-disposal">Abgang</h3>
      <fieldset className="stack fieldset-plain" disabled={locked}>
        <div className="form-row cols-2">
          <Field
            label="Abgang (Verkauf, Entnahme, Verschrottung)"
            describedBy={kindShown ? "disposal-hint" : "disposal-date-hint"}
            error={error("disposalDate")}
          >
            {(control) => <AnlageDatumFeld {...control} value={v.disposalDate} onChange={(wert) => set({ disposalDate: wert })} disabled={locked} />}
          </Field>
        </div>
        {kindShown && (
          <FieldGroup label="Art des Abgangs" describedBy="disposal-hint">
            <label className="checkbox">
              <input type="radio" name="disposal-kind" checked={v.disposalKind === "abgang"} onChange={() => set({ disposalKind: "abgang" })} />
              Verkauf oder Verschrottung
            </label>
            <label className="checkbox">
              <input type="radio" name="disposal-kind" checked={v.disposalKind === "entnahme"} onChange={() => set({ disposalKind: "entnahme" })} />
              Entnahme ins Privatvermögen
            </label>
          </FieldGroup>
        )}
        {entnahme && (
          <>
            <div className="form-row cols-2">
              <Field
                label="Entnahmewert netto (€)"
                hint="Was der Gegenstand zum Zeitpunkt der Entnahme im Einkauf kosten würde; für die EÜR der Teilwert."
                error={error("withdrawalValue")}
              >
                {(control) => <input {...control} inputMode="decimal" value={v.withdrawalValue} onChange={(e) => set({ withdrawalValue: e.target.value })} />}
              </Field>
            </div>
            <div className="checkbox-hinted">
              <label className="checkbox">
                <input
                  type="checkbox"
                  checked={v.withdrawalInputVat}
                  onChange={(e) => set({ withdrawalInputVat: e.target.checked })}
                  aria-describedby="withdrawal-vat-hint"
                />
                Beim Kauf Vorsteuer gezogen
              </label>
              <span id="withdrawal-vat-hint" className="field-hint">
                Dann fällt im Monat der Entnahme Umsatzsteuer an, 19&nbsp;% auf den Entnahmewert; als Kleinunternehmer ist sie steuerfrei. Ohne Vorsteuer beim
                Kauf ist die Entnahme nicht umsatzsteuerbar.
              </span>
            </div>
          </>
        )}
        {!kindShown && (
          <p id="disposal-date-hint" className="field-hint">
            {VERKAUF_HINWEIS}
          </p>
        )}
        <div id="disposal-hint" className="field-hint" aria-live="polite">
          {kindShown && (entnahme ? ENTNAHME_HINWEIS : VERKAUF_HINWEIS)}
        </div>
      </fieldset>
    </section>
  );
}

/** Privatnutzung eines Fahrzeugs nach der Listenpreismethode, bis zur ersten AfA-Buchung; danach `AssetPrivateUseBooked` */
export function AssetPrivateUse({
  v,
  set,
  suggestion,
  effectiveRate,
  monthly,
  battery,
  error,
}: TeilProps & {
  suggestion: PrivateUseRate;
  effectiveRate: PrivateUseRate;
  monthly: ReturnType<typeof privateUseMonth> | null;
  battery: BatteryView;
}) {
  return (
    <fieldset className="stack fieldset-plain" style={{ gap: 12 }}>
      <div className="checkbox-hinted">
        <label className="checkbox">
          <input type="checkbox" checked={v.privateUsed} onChange={(e) => set({ privateUsed: e.target.checked })} aria-describedby="private-use-hint" />
          Auch privat genutzt
        </label>
        <span id="private-use-hint" className="field-hint">
          Jeden Monat zählt ein Teil des Bruttolistenpreises als Entnahme (Listenpreismethode, ohne Fahrtenbuch).
        </span>
      </div>
      {v.privateUsed && (
        <>
          <div className="form-grid">
            <Field
              label="Bruttolistenpreis (€)"
              hint="Inländischer Listenpreis bei Erstzulassung inklusive Sonderausstattung und Umsatzsteuer, nicht der Kaufpreis."
              error={error("listPrice")}
            >
              {(control) => <input {...control} inputMode="decimal" value={v.listPrice} onChange={(e) => set({ listPrice: e.target.value })} />}
            </Field>
            <Field label="Antrieb">
              {(control) => <Select {...control} value={v.drive} options={DRIVE_OPTIONS} onChange={(drive) => set({ drive: drive as CarDrive })} />}
            </Field>
            <Field label="Satz je Monat" hint={rateHint(v.drive, parseEuro(v.listPrice), v, effectiveRate)} announceHint>
              {(control) => (
                <Select
                  {...control}
                  value={String(effectiveRate)}
                  options={rateOptions(suggestion, v.privateUseDate ?? v.acquisitionDate)}
                  onChange={(rate) => set({ rate: Number(rate) as PrivateUseRate, rateTouched: true })}
                />
              )}
            </Field>
            {battery.offered && <AssetBattery v={v} set={set} firstRegistration={battery.firstRegistration} error={error} />}
          </div>
          <div className="checkbox-hinted">
            <label className="checkbox">
              <input type="checkbox" checked={v.vat} onChange={(e) => set({ vat: e.target.checked })} aria-describedby="private-use-vat-hint" />
              Umsatzsteuer auf die Privatnutzung
            </label>
            <span id="private-use-vat-hint" className="field-hint">
              Ohne Vorsteuerabzug beim Kauf oder als Kleinunternehmer fällt keine Umsatzsteuer an.
            </span>
          </div>
          {monthly && <AssetPrivateUsePreview monthly={monthly} battery={battery} />}
        </>
      )}
    </fieldset>
  );
}

/**
 * Privatnutzung eines Fahrrads oder E-Bikes unter „Sonstige Transportmittel“ (#530): keine Entnahme (§ 6 Abs. 1 Nr. 4 Satz 6
 * EStG), Umsatzsteuer nach der 1-%-Regelung (UStAE 15.24 Abs. 2); bis zur ersten AfA-Buchung, danach `AssetPrivateUseBooked`
 */
export function AssetBikePrivateUse({ v, set, monthly, error }: TeilProps & { monthly: ReturnType<typeof privateUseMonth> | null }) {
  return (
    <fieldset className="stack fieldset-plain" style={{ gap: 12 }}>
      <label className="checkbox">
        <input type="checkbox" checked={v.privateUsed} onChange={(e) => set({ privateUsed: e.target.checked })} />
        Fahrrad oder E-Bike, auch privat genutzt
      </label>
      {v.privateUsed && (
        <div className="form-grid">
          <Field
            label="Unverbindliche Preisempfehlung (€)"
            hint="Preisempfehlung des Herstellers bei Inbetriebnahme inklusive Umsatzsteuer, nicht der Kaufpreis."
            error={error("listPrice")}
          >
            {(control) => <input {...control} inputMode="decimal" value={v.listPrice} onChange={(e) => set({ listPrice: e.target.value })} />}
          </Field>
          <div className="stack" style={{ gap: 8, alignSelf: "end" }}>
            <label className="checkbox">
              <input type="checkbox" checked={v.vat} onChange={(e) => set({ vat: e.target.checked })} />
              Umsatzsteuer auf die Privatnutzung
            </label>
            <label className="checkbox">
              <input type="checkbox" checked={v.withCostDeduction} onChange={(e) => set({ withCostDeduction: e.target.checked })} />
              20&nbsp;% Abschlag für Kosten ohne Vorsteuer
            </label>
          </div>
          <p className="small muted" style={{ gridColumn: "1 / -1", margin: 0 }}>
            Keine Entnahme für die Einkommensteuer.
            {monthly?.vat
              ? ` Je Monat Umsatzsteuer ${formatEuro(monthly.vat)} auf ${formatEuro(monthly.vatBase)} (1\u00a0% der Preisempfehlung${v.withCostDeduction ? " abzüglich 20\u00a0%" : ""}); sie kommt in die Voranmeldung, gebucht wird mit der AfA zum Jahresende.`
              : ""}{" "}
            Ohne Vorsteuerabzug beim Kauf oder als Kleinunternehmer fällt keine Umsatzsteuer an. Nur bei mehr als 50&nbsp;% betrieblicher Nutzung und für Räder
            ohne Kennzeichen-, Versicherungs- und Führerscheinpflicht; ein S-Pedelec ist ein Fahrzeug.
          </p>
        </div>
      )}
    </fieldset>
  );
}

/**
 * Wählbare Methoden: Elektro nur bei Fahrzeugen im Einzelunternehmen; bei einer Beleg-Anlage (`fromDocument`) nur
 * Methoden auf dem Anlagekonto der Art, GWG und Sammelposten legt die Belegbuchung mit eigenem Konto fest.
 */
export function methodChoices(kind: AssetKind, fromDocument: boolean, elektroOffered: boolean): AssetMethod[] {
  const all = Object.keys(ASSET_METHODS) as AssetMethod[];
  return all.filter((m) => (m !== "elektro" || (kind === "kfz" && elektroOffered)) && (!fromDocument || (m !== "gwg" && m !== "sammelposten")));
}

export function AssetDepreciation({
  v,
  set,
  error,
  locked,
  lifeEditable,
  switchEditable,
  elektroOffered,
  showOpening,
  lifeMonths,
}: TeilProps & { locked: boolean; lifeEditable: boolean; switchEditable: boolean; elektroOffered: boolean; showOpening: boolean; lifeMonths: number | null }) {
  // Bei einer Beleg-Anlage vor der ersten AfA bleibt das Anlagekonto: nur Methoden ohne eigenes Konto
  const methodLocked = locked && !lifeEditable;
  return (
    <section className="form-section" aria-labelledby="asset-depreciation">
      <h3 id="asset-depreciation">Abschreibung</h3>
      <p id="asset-depreciation-hint" className="field-hint">
        Die Kosten einer Anlage verteilst du auf mehrere Jahre; nur bei GWG und bei Computern und Software setzt du sie im Jahr des Kaufs ganz ab (Fachwort:
        AfA, Absetzung für Abnutzung).
      </p>
      <div className="form-row cols-2">
        <Field
          label="Abschreibung"
          className="asset-wahl"
          describedBy={hasMethodHint(v.method) ? "asset-depreciation-hint method-hint" : "asset-depreciation-hint"}
        >
          {(control) => (
            <Select
              {...control}
              value={v.method}
              options={Object.entries(ASSET_METHODS)
                .filter(([value]) => value === v.method || methodChoices(v.kind, locked, elektroOffered).includes(value as AssetMethod))
                .map(([value, label]) => ({ value, label }))}
              onChange={(method) => set({ method: method as AssetMethod })}
              disabled={methodLocked}
            />
          )}
        </Field>
        {usesUsefulLife(v.method) && (
          <Field label="Nutzungsdauer in Jahren" describedBy="life-hint" error={error("years")}>
            {(control) => (
              <input {...control} inputMode="decimal" value={v.years} onChange={(e) => set({ years: e.target.value })} disabled={locked && !lifeEditable} />
            )}
          </Field>
        )}
      </div>
      {usesUsefulLife(v.method) && (
        <p id="life-hint" className="field-hint">
          Laut AfA-Tabelle z. B. Pkw 6, Büromöbel 13 Jahre.
        </p>
      )}
      <AssetMethodOptions
        method={v.method}
        acquisitionDate={v.acquisitionDate}
        lifeMonths={lifeMonths}
        rate={v.rateText}
        onRate={(rateText) => set({ rateText })}
        linearFrom={v.linearFrom}
        onLinearFrom={(linearFrom) => set({ linearFrom })}
        memo={v.memoValue}
        onMemo={(memoValue) => set({ memoValue })}
        locked={methodLocked}
        switchEditable={switchEditable}
        rateError={error("rate")}
        linearFromError={error("linearFrom")}
      />
      {showOpening && <AssetOpening v={v} set={set} locked={locked} error={error} />}
    </section>
  );
}
