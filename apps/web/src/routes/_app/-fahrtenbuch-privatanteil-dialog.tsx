import { type CarCostShare, isZmJahr, type TripLogCosts, type VatPeriod } from "@haben/core";
import { useServerFn } from "@tanstack/react-start";
import { type FormEvent, useRef, useState } from "react";
import { ConfirmDialog } from "../../components/ConfirmDialog.tsx";
import { Field } from "../../components/Field.tsx";
import { EinklappAbschnitt } from "../../components/firma/EinklappAbschnitt.tsx";
import { FormDialog } from "../../components/FormDialog.tsx";
import { GbrPartnerSelect } from "../../components/GbrPartnerSelect.tsx";
import { NoticeBanner } from "../../components/NoticeBanner.tsx";
import { Optionsfelder } from "../../components/Optionsfelder.tsx";
import { Select } from "../../components/Select.tsx";
import { MAX_TEXT } from "../../lib/fahrtenbuch.ts";
import { useAction } from "../../lib/use-action.ts";
import { useFokusNachSperre } from "../../lib/use-fokus-nach-sperre.ts";
import { useSubmitCheck } from "../../lib/use-submit-check.ts";
import { bookPrivateUseFn, previewPrivateUseFn } from "../../server/functions/fahrtenbuch.ts";
import type { PrivateUseOverview, PrivateUsePlan } from "../../server/modules/fahrtenbuch/index.ts";
import type { Fahrzeug } from "./-fahrtenbuch-fahrzeug.tsx";
import {
  ANSAETZE,
  fragtNachKauf,
  kostenText,
  mitZeitraum,
  neuerPrivatanteil,
  privatanteilBuchung,
  type PrivatanteilEingabe,
  privatanteilFehler,
  privatanteilRechnung,
  sonderfaelleKurz,
  zeigtSonderfaelle,
} from "./-fahrtenbuch-privatanteil-eingabe.ts";
import { privatanteilFuer, vorschauFakten, vorschauHinweise, zeitraumName } from "./-fahrtenbuch-privatanteil-vorschau.ts";

type FelderProps = {
  eingabe: PrivatanteilEingabe;
  aendern: (neu: Partial<PrivatanteilEingabe>) => void;
  error: (feld: keyof ReturnType<typeof privatanteilFehler>) => string | undefined;
  overview: PrivateUseOverview;
};

type Kosten = readonly { feld: keyof TripLogCosts; label: string }[];

const LAUFENDE_KOSTEN: Kosten = [
  { feld: "runningWithVat", label: "Laufende Kosten mit Vorsteuer, netto (€)" },
  { feld: "runningWithoutVat", label: "Laufende Kosten ohne Vorsteuer (€)" },
];
const LEASINGRATEN: Kosten = [
  { feld: "leasingWithVat", label: "Leasingraten mit Vorsteuer, netto (€)" },
  { feld: "leasingWithoutVat", label: "Leasingraten ohne Vorsteuer (€)" },
];
/** Für Kleinunternehmer, deren Kosten nie Vorsteuer enthalten */
const LAUFENDE_KOSTEN_BRUTTO: Kosten = [{ feld: "runningWithoutVat", label: "Laufende Kosten, brutto (€)" }];
const LEASINGRATEN_BRUTTO: Kosten = [{ feld: "leasingWithoutVat", label: "Leasingraten, brutto (€)" }];

const VORSTEUER = [
  { value: "ja", label: "Ja" },
  { value: "nein", label: "Nein" },
] as const;

function Betraege({ kosten, eingabe, aendern, error, overview }: FelderProps & { kosten: Kosten }) {
  return (
    <div className="form-row cols-2">
      {kosten.map(({ feld, label }) => (
        <Field key={feld} label={label} error={error(feld)}>
          {(control) => (
            <input
              {...control}
              inputMode="decimal"
              className="num"
              autoComplete="off"
              placeholder="0,00"
              value={kostenText(eingabe, feld, overview)}
              onChange={(e) => aendern({ costs: { ...eingabe.costs, [feld]: e.target.value } })}
            />
          )}
        </Field>
      ))}
    </div>
  );
}

function LaufendeKosten(felder: FelderProps) {
  const { withVat, hasAsset } = felder.overview;
  return (
    <>
      <p className="small muted" style={{ margin: 0 }}>
        Laufende Kosten sind etwa Strom oder Kraftstoff, Wartung, Versicherung und Steuer. Trag ein, was auf dieses Fahrzeug und diesen Zeitraum entfällt, ohne
        Kosten nur für Privatfahrten, etwa Maut im Urlaub.
        {hasAsset && " Die AfA rechnet Haben dazu."}
      </p>
      <Betraege {...felder} kosten={withVat ? LAUFENDE_KOSTEN : LAUFENDE_KOSTEN_BRUTTO} />
    </>
  );
}

function Sonderfaelle(felder: FelderProps) {
  const { eingabe, aendern, error, overview } = felder;
  const [offen, setOffen] = useState(() => zeigtSonderfaelle(eingabe, overview));
  const fehler = LEASINGRATEN.some(({ feld }) => error(feld));
  return (
    <EinklappAbschnitt
      id="privatanteil-sonderfaelle"
      titel="Leasing, Elektro und Hybrid"
      kurz={sonderfaelleKurz(eingabe, overview)}
      offen={offen || fehler}
      onOffen={setOffen}
    >
      <Betraege {...felder} kosten={overview.withVat ? LEASINGRATEN : LEASINGRATEN_BRUTTO} />
      <Field
        label="AfA und Leasingraten zählen"
        hint="Weniger als voll nur bei Elektro- und bestimmten Hybridautos, angeschafft 2019 bis 2030 (§ 6 Abs. 1 Nr. 4 Satz 3 EStG)."
      >
        {(control) => (
          <Select {...control} value={String(eingabe.costShare)} options={ANSAETZE} onChange={(v) => aendern({ costShare: Number(v) as CarCostShare })} />
        )}
      </Field>
    </EinklappAbschnitt>
  );
}

function VorsteuerFrage({ eingabe, aendern, error }: FelderProps) {
  return (
    <Optionsfelder
      label="Beim Kauf Vorsteuer gezogen"
      options={VORSTEUER}
      value={eingabe.inputVat === null ? null : eingabe.inputVat ? "ja" : "nein"}
      onChange={(wahl) => aendern({ inputVat: wahl === "ja" })}
      error={error("inputVat")}
    />
  );
}

function NotizFeld({ eingabe, aendern, error }: FelderProps) {
  return (
    <Field label="Herkunft der Kosten" error={error("note")} hint="Bleibt mit der Buchung gespeichert, damit sich die Summen später prüfen lassen.">
      {(control) => (
        <textarea
          {...control}
          required
          rows={2}
          maxLength={MAX_TEXT}
          placeholder="Konten Kfz-Kosten und Kfz-Versicherung"
          value={eingabe.note}
          onChange={(e) => aendern({ note: e.target.value })}
        />
      )}
    </Field>
  );
}

function zeitraumHinweis(period: VatPeriod, { postings }: PrivateUseOverview): string {
  if (!isZmJahr(period)) return "So lang wie dein Voranmeldungszeitraum. Zum Jahresende gleicht das ganze Jahr Unterschiede aus.";
  return postings.some((p) => !p.reversedOn)
    ? "Trag die Kosten des ganzen Jahres ein. Gebucht wird nur der Unterschied zu den schon gebuchten Zeiträumen."
    : "Trag die Kosten des ganzen Jahres ein.";
}

function Eingabefelder(felder: FelderProps) {
  const { eingabe, aendern, error, overview } = felder;
  const { year, periods, gbrPartners } = overview;
  return (
    <>
      <Field label="Zeitraum" hint={zeitraumHinweis({ year, month: eingabe.month }, overview)}>
        {(control) => (
          <Select
            {...control}
            value={String(eingabe.month)}
            options={periods.map((month) => ({ value: String(month), label: zeitraumName({ year, month }) }))}
            onChange={(month) => aendern(mitZeitraum(eingabe, Number(month)))}
          />
        )}
      </Field>
      <LaufendeKosten {...felder} />
      {fragtNachKauf(overview) && <VorsteuerFrage {...felder} />}
      {gbrPartners && (
        <GbrPartnerSelect
          partners={gbrPartners}
          value={eingabe.gbrPartnerNumber}
          onChange={(gbrPartnerNumber) => aendern({ gbrPartnerNumber })}
          error={error("partner")}
        />
      )}
      <NotizFeld {...felder} />
      <Sonderfaelle {...felder} />
    </>
  );
}

type DialogProps = {
  fahrzeug: Fahrzeug;
  overview: PrivateUseOverview;
  onClose: () => void;
  onDone: (meldung: string) => Promise<void>;
};

/**
 * Privatanteil eines Zeitraums eingeben, rechnen lassen und nach der Rückfrage buchen. Fahrzeug und Jahr stehen in der
 * Adresse: Wechseln sie mit „Zurück“ im Browser hinter dem offenen Dialog, beginnt er neu.
 */
export const PrivatanteilDialog = (props: DialogProps) => <Formular key={`${props.fahrzeug.id}-${props.overview.year}`} {...props} />;

function Formular({ fahrzeug, overview, onClose, onDone }: DialogProps) {
  const preview = useServerFn(previewPrivateUseFn);
  const book = useServerFn(bookPrivateUseFn);
  const { busy, notice, run } = useAction();
  const [eingabe, setEingabe] = useState(() => neuerPrivatanteil(overview));
  /** Gebucht wird genau, was die Rückfrage zeigt, nicht das Formular dahinter */
  const [vorschau, setVorschau] = useState<{ plan: PrivateUsePlan; eingabe: PrivatanteilEingabe } | null>(null);
  const absenden = useRef<HTMLButtonElement>(null);
  const { form, error, check } = useSubmitCheck(privatanteilFehler(eingabe, overview));
  useFokusNachSperre(busy);

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!check()) return;
    void run(async () => setVorschau({ plan: await preview({ data: privatanteilRechnung(fahrzeug.id, eingabe, overview) }), eingabe }));
  }

  function buchen({ plan, eingabe: gerechnet }: NonNullable<typeof vorschau>) {
    void run(async () => {
      await book({ data: privatanteilBuchung(fahrzeug.id, gerechnet, overview, plan.posting) });
      await onDone(`${privatanteilFuer({ year: overview.year, month: gerechnet.month })} gebucht.`);
    });
  }

  const titel = `Privatanteil für ${fahrzeug.name} buchen`;
  return (
    <>
      <FormDialog open title={titel} onClose={onClose} gesperrt={busy}>
        <form ref={form} noValidate onSubmit={onSubmit} aria-label={titel}>
          <fieldset className="fieldset-plain stack" disabled={busy}>
            <Eingabefelder eingabe={eingabe} aendern={(neu) => setEingabe((alt) => ({ ...alt, ...neu }))} error={error} overview={overview} />
          </fieldset>
          <NoticeBanner notice={notice} />
          <div className="actions">
            <button type="button" className="btn" onClick={onClose} disabled={busy}>
              Abbrechen
            </button>
            <button ref={absenden} type="submit" className="btn btn-primary" disabled={busy}>
              Berechnen
            </button>
          </div>
        </form>
      </FormDialog>
      {vorschau && (
        <ConfirmDialog
          open
          title={`${titel}?`}
          facts={vorschauFakten(
            { year: overview.year, month: vorschau.eingabe.month },
            vorschau.plan,
            overview.gbrPartners?.find((p) => p.number === vorschau.eingabe.gbrPartnerNumber)?.name,
          )}
          confirmLabel="Buchen"
          onConfirm={() => buchen(vorschau)}
          onClose={() => setVorschau(null)}
          fokusDanach={absenden}
        >
          {vorschauHinweise(vorschau.plan, overview.hasReference).map((text) => (
            <p key={text}>{text}</p>
          ))}
        </ConfirmDialog>
      )}
    </>
  );
}
