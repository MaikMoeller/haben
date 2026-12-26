import {
  FREQUENCY_START_MONTHS,
  KLEINUNTERNEHMER_OHNE_SATZ_4,
  MONTHS,
  neugruendungMonatlich,
  neugruendungNachSteuer,
  VAT_FREQUENCIES,
  VAT_FREQUENCY_LABEL,
  type VatFrequency,
} from "@haben/core";
import { useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useState, type FormEvent } from "react";
import { useAction } from "../../lib/use-action.ts";
import { NoticeBanner } from "../NoticeBanner.tsx";
import { saveVatFrequency, type getVatPeriod } from "../../server/functions/vat.ts";
import { Field } from "../Field.tsx";
import { zeitraumKurz } from "./zeitraum-kurz.ts";
import { nachPruefung } from "../../lib/felder-pruefen.ts";

type FrequencyOverviewData = Awaited<ReturnType<typeof getVatPeriod>>["frequency"];
type StartMonth = (typeof FREQUENCY_START_MONTHS)[number];

/**
 * Warum es keinen Vorschlag gibt und welche Steuer dann zählt (§ 18 Abs. 2 UStG). Ist die Gründung bekannt, bleibt außer dem
 * älteren Betrieb nur 2021 bis 2026 übrig (Satz 6) oder ein Kleinunternehmer, sonst schlägt `suggestFrequency` monatlich vor
 * (Satz 4).
 */
function ohneVorschlag(overview: FrequencyOverviewData): string {
  const { year, taetigkeitAb } = overview;
  const ohneVorjahr = `Ohne Buchungen im Vorjahr kein Vorschlag; maßgeblich ist die Steuer ${year - 1}`;
  if (taetigkeitAb !== null && taetigkeitAb > year) return `Kein Vorschlag: Die Tätigkeit beginnt erst ${taetigkeitAb}.`;
  if (overview.kleinunternehmer && monatlichBeiGruendung(overview)) {
    const grund = taetigkeitAb === year ? `Kein Vorschlag: Vor dem Gründungsjahr ${year} gab es keine Tätigkeit, deren Steuer zählt.` : `${ohneVorjahr}.`;
    return `${grund} ${KLEINUNTERNEHMER_OHNE_SATZ_4}`;
  }
  if (taetigkeitAb === year) return `Kein Vorschlag: Im Gründungsjahr ${year} zählt die voraussichtliche Steuer ${year}.`;
  return `${ohneVorjahr}${gruendungsfall(year, taetigkeitAb)}.`;
}

/** Fällt das Jahr unter die Regel für Neugründungen (§ 18 Abs. 2 Satz 4 UStG), sicher oder weil der Beginn unbekannt ist? */
function monatlichBeiGruendung({ year, taetigkeitAb, suggestion }: FrequencyOverviewData): boolean {
  return taetigkeitAb === null ? suggestion === null && !neugruendungNachSteuer(year) : neugruendungMonatlich(year, taetigkeitAb);
}

/** Was bei einer Gründung im Vorjahr oder, wenn der Beginn unbekannt ist, auch im Jahr selbst statt der Steuer des Vorjahres zählt */
function gruendungsfall(year: number, taetigkeitAb: number | null): string {
  if (taetigkeitAb === year - 1) return ", auf ein Jahr hochgerechnet";
  if (taetigkeitAb !== null) return "";
  return neugruendungNachSteuer(year)
    ? `, bei Gründung ${year - 1} auf ein Jahr hochgerechnet, bei Gründung ${year} die voraussichtliche Steuer ${year}`
    : `, bei Gründung ${year - 1} oder ${year} gilt monatlich`;
}

/** Der Vorschlag mit seiner Begründung; ist er unvollständig oder gilt er bei nur steuerfreien Umsätzen nicht (#4038), steht das darunter */
function Vorschlag({ overview }: { overview: FrequencyOverviewData }) {
  const { suggestion } = overview;
  return (
    <>
      <p className="small muted" style={{ margin: 0 }}>
        {suggestion ? `Vorschlag: ${VAT_FREQUENCY_LABEL[suggestion.frequency]}. ${suggestion.reason}` : ohneVorschlag(overview)}
      </p>
      {suggestion?.unvollstaendig && (
        <p className="small" style={{ margin: 0 }}>
          {suggestion.unvollstaendig}
        </p>
      )}
      {!overview.kleinunternehmer && monatlichBeiGruendung(overview) && (
        <p className="small muted" style={{ margin: 0 }}>
          Hast du nur steuerfreie Umsätze ohne Vorsteuerabzug, musst du nicht allein wegen der Gründung monatlich abgeben
          {overview.taetigkeitAb === overview.year - 1 ? "; es zählt die Steuer des Vorjahres" : ""} (§ 4 Nr. 8 ff. UStG, Abschn. 18.7 Abs. 1 Satz 4 UStAE).
          Haben berücksichtigt das hier nicht: mit Steuerberatung abstimmen.
        </p>
      )}
    </>
  );
}

/**
 * Voranmeldungszeitraum eines Jahres (§ 18 Abs. 2 UStG), wie ihn das Finanzamt festgelegt hat, mit dem Vorschlag aus der
 * Steuer des Vorjahres. Ein Wechsel im Jahr geht nur ab einem Quartal.
 */
export function VatFrequencyCard({ frequency: overview }: { frequency: FrequencyOverviewData }) {
  const router = useRouter();
  const save = useServerFn(saveVatFrequency);
  const { busy, notice, run, setNotice } = useAction();
  const [frequency, setFrequency] = useState<VatFrequency>(overview.own.at(-1)?.frequency ?? overview.frequency);
  const [fromMonth, setFromMonth] = useState<StartMonth>(1);
  const { year } = overview;

  const source =
    overview.own.length > 0
      ? zeitraumKurz(overview)
      : `${VAT_FREQUENCY_LABEL[overview.frequency]} (ohne eigene Einstellung für ${year}, ${overview.inherited ? "aus dem Vorjahr übernommen" : "wie bisher"})`;

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void run(async () => {
      const result = await save({ data: { year, fromMonth, frequency } });
      await router.invalidate();
      const orphaned =
        result.orphanedDrafts.length > 0 ? ` Entwürfe, die nicht mehr dazu passen und sich nicht senden lassen: ${result.orphanedDrafts.join(", ")}.` : "";
      setNotice({ tone: "ok", text: `Voranmeldungszeitraum ${year} gespeichert.${orphaned}` });
    });
  }

  return (
    <form noValidate className="card" onSubmit={nachPruefung(onSubmit)} aria-labelledby="vat-frequency-heading">
      <h2 id="vat-frequency-heading">Voranmeldungszeitraum {year}</h2>
      <p className="small" style={{ margin: 0 }}>
        Eingestellt: {source}
      </p>
      <Vorschlag overview={overview} />
      <p className="small muted" style={{ margin: 0 }}>
        Festgelegt wird der Zeitraum vom Finanzamt. Gesendete Voranmeldungen bleiben, wie sie sind; einen Wechsel im Jahr trägst du nur ein, wenn das Finanzamt
        ihn festlegt.
      </p>
      <div className="form-grid">
        <Field label="Zeitraum">
          {(control) => (
            <select {...control} value={frequency} onChange={(event) => setFrequency(event.target.value as VatFrequency)}>
              {VAT_FREQUENCIES.map((f) => (
                <option key={f} value={f}>
                  {VAT_FREQUENCY_LABEL[f]}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field label="Gilt ab">
          {(control) => (
            <select {...control} value={fromMonth} onChange={(event) => setFromMonth(Number(event.target.value) as StartMonth)}>
              {FREQUENCY_START_MONTHS.map((m) => (
                <option key={m} value={m}>
                  {MONTHS[m - 1]} {year}
                </option>
              ))}
            </select>
          )}
        </Field>
      </div>
      <div className="actions">
        <button type="submit" className="btn" disabled={busy}>
          Zeitraum speichern
        </button>
      </div>
      <NoticeBanner notice={notice} />
    </form>
  );
}
