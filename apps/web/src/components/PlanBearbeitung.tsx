import {
  amountError,
  formatDecimal,
  formatEuro,
  PLAN_KOSTENARTEN,
  parseEuro,
  planBestandteile,
  planKostenartText,
  planWerte,
  type BasisPoints,
  type BwaForm,
  type Cents,
  type PlanAnsichtZeile,
  type PlanKostenart,
  type PlanZeile,
} from "@haben/core";
import { useState } from "react";
import { formatMonthLabel } from "../lib/month-picker.ts";
import { Field } from "./Field.tsx";
import { useReglerEingabe } from "./PlanVorgaben.tsx";
import { ScrollBox } from "./ScrollTable.tsx";

/** Freigaben und Rückrufe für einen gespeicherten Plan; fehlt das Objekt, bleibt die Tabelle rein lesend. */
export interface PlanBearbeitungsAktionen {
  version: number;
  regler: BasisPoints;
  reglerJeKostenart: Partial<Record<PlanKostenart, BasisPoints>>;
  onMonat: (kostenart: PlanKostenart, monat: string, betrag: Cents | null) => void;
  onRegler: (kostenart: PlanKostenart, regler: BasisPoints) => void;
}

interface PlanBearbeitungProps {
  form: BwaForm;
  zeilen: readonly PlanZeile[];
  monate: readonly string[];
  zeile: PlanAnsichtZeile;
  aktionen: PlanBearbeitungsAktionen;
  busy: boolean;
}

/** Leer nimmt einen Hand-Monat zurück, eine eingetippte 0 bleibt dagegen eine echte Hand-0. */
export function monatsEingabe(text: string): { betrag: Cents | null; fehler: string | null } {
  if (text.trim() === "") return { betrag: null, fehler: null };
  const betrag = parseEuro(text);
  return betrag === null ? { betrag: null, fehler: amountError("einen Betrag", 123_456, { optional: true }) } : { betrag, fehler: null };
}

const textVon = (wert: Cents | null) => (wert === null ? "" : formatDecimal(wert));

function KostenartRegler({
  kostenart,
  regler,
  wirkt,
  busy,
  onRegler,
}: {
  kostenart: PlanKostenart;
  regler: BasisPoints;
  wirkt: boolean;
  busy: boolean;
  onRegler: PlanBearbeitungsAktionen["onRegler"];
}) {
  const eingabe = useReglerEingabe(
    { regler, adresse: regler },
    (neu) => onRegler(kostenart, neu),
    () => undefined,
  );
  return (
    <Field
      label={`Veränderung ${planKostenartText(kostenart)} in %`}
      hint={
        wirkt
          ? "Gilt nur für geschätzte und übernommene Werte dieser Kostenart, nicht für feste Verträge oder Hand-Monate"
          : "Derzeit nur feste oder Hand-Werte; der gespeicherte Regler wirkt beim nächsten „Neu vorbelegen“ auf neue geschätzte oder übernommene Werte"
      }
      error={eingabe.fehler}
      announceError
    >
      {(control) => (
        <input
          {...control}
          ref={eingabe.feld}
          inputMode="text"
          autoComplete="off"
          disabled={busy}
          value={eingabe.text}
          onChange={(e) => eingabe.setText(e.target.value)}
          onBlur={eingabe.verlassen}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              eingabe.uebernehmen();
            }
          }}
        />
      )}
    </Field>
  );
}

function MonatsEingabe({
  label,
  wert,
  hand,
  busy,
  onSpeichern,
}: {
  label: string;
  wert: Cents | null;
  hand: boolean;
  busy: boolean;
  onSpeichern: (betrag: Cents | null) => void;
}) {
  const [text, setText] = useState(textVon(wert));
  const [fehler, setFehler] = useState<string | null>(null);
  const [stand, setStand] = useState(wert);
  // Geänderter Wert aus dem gespeicherten Plan: angleichen, ohne das Feld neu aufzubauen (Muster useReglerEingabe).
  // Was inzwischen neu getippt ist und noch nicht gespeichert wurde, bleibt stehen, solange sich der Wert nicht geändert hat.
  if (stand !== wert) {
    setStand(wert);
    setText(textVon(wert));
    setFehler(null);
  }
  const verlassen = () => {
    const ergebnis = monatsEingabe(text);
    setFehler(ergebnis.fehler);
    if (ergebnis.fehler) return;
    if (ergebnis.betrag === wert || (ergebnis.betrag === null && !hand)) {
      setText(textVon(wert));
      return;
    }
    onSpeichern(ergebnis.betrag);
  };
  return (
    <Field label={label} hideLabel error={fehler} announceError>
      {(control) => (
        <input
          {...control}
          aria-label={label}
          className="num"
          inputMode="decimal"
          autoComplete="off"
          size={10}
          disabled={busy}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setFehler(null);
          }}
          onBlur={verlassen}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              e.currentTarget.blur();
            }
          }}
        />
      )}
    </Field>
  );
}

function BearbeitungsTabelle({
  zeilen,
  monate,
  zeile,
  kostenarten,
  aktionen,
  busy,
}: Pick<PlanBearbeitungProps, "zeilen" | "monate" | "zeile" | "aktionen" | "busy"> & { kostenarten: PlanKostenart[] }) {
  const werte = new Map(planWerte(zeilen, monate).map((w) => [`${w.kostenart}|${w.monat}`, w.betrag]));
  return (
    <ScrollBox label="Monatswerte je Kostenart bearbeiten">
      <table className="report-table plan-bearbeitung-tabelle">
        <caption className="visually-hidden">Monatswerte je Kostenart; leer zurück zur Vorbelegung</caption>
        <thead>
          <tr>
            <th scope="col">Monat</th>
            {kostenarten.map((kostenart) => (
              <th scope="col" className="num" key={kostenart}>
                {planKostenartText(kostenart)}
              </th>
            ))}
            <th scope="col" className="num">
              Gesamt
            </th>
          </tr>
        </thead>
        <tbody>
          {monate.map((monat, i) => (
            <tr key={monat}>
              <th scope="row">{formatMonthLabel(monat.slice(0, 7))}</th>
              {kostenarten.map((kostenart) => {
                const handWert = zeilen.find((z) => z.kostenart === kostenart && z.herkunft === "hand")?.betraege[i] ?? null;
                const wert = werte.get(`${kostenart}|${monat}`) ?? null;
                return (
                  <td key={kostenart}>
                    <MonatsEingabe
                      label={`${planKostenartText(kostenart)} ${formatMonthLabel(monat.slice(0, 7))} in €`}
                      wert={wert}
                      hand={handWert !== null}
                      busy={busy}
                      onSpeichern={(betrag) => aktionen.onMonat(kostenart, monat, betrag)}
                    />
                    {handWert !== null && <div className="small muted">Von Hand</div>}
                  </td>
                );
              })}
              <td className="num">{formatEuro(zeile.monate[i] ?? 0)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </ScrollBox>
  );
}

/** Monatswerte und Regler genau der Kostenarten, aus denen die geöffnete BWA-Zeile besteht. */
export function PlanBearbeitung({ form, zeilen, monate, zeile, aktionen, busy }: PlanBearbeitungProps) {
  const bestandteile = planBestandteile(form, zeilen, zeile.key);
  const kostenarten = PLAN_KOSTENARTEN.filter((kostenart) => bestandteile.some((b) => b.zeile.kostenart === kostenart));
  return (
    <section className="plan-bearbeitung" aria-label="Monatswerte bearbeiten">
      <h3>Monatswerte bearbeiten</h3>
      <p className="small muted">
        Geänderte Monate gelten von Hand und ersetzen nur dort die Vorbelegung; leer zurück zur Vorbelegung. Der Regler gilt je Kostenart nur für ihre
        geschätzten und übernommenen Werte.
      </p>
      <div className="form-row plan-vorgaben">
        {kostenarten.map((kostenart) => (
          <KostenartRegler
            key={kostenart}
            kostenart={kostenart}
            regler={aktionen.reglerJeKostenart[kostenart] ?? aktionen.regler}
            wirkt={bestandteile.some((b) => b.zeile.kostenart === kostenart && b.zeile.basis !== null)}
            busy={busy}
            onRegler={aktionen.onRegler}
          />
        ))}
      </div>
      <BearbeitungsTabelle zeilen={zeilen} monate={monate} zeile={zeile} kostenarten={kostenarten} aktionen={aktionen} busy={busy} />
    </section>
  );
}
