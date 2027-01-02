import { useId } from "react";
import { AMAZON_MARKETPLACES } from "@haben/core";
import { Field } from "../../components/Field.tsx";
import type { KontoWahl } from "./-bank-einrichtung-konto.ts";
import { Optionsfelder } from "../../components/Optionsfelder.tsx";
import { ANBIETER_ZWECKE, ANBIETER_ZWECK_HINWEIS } from "../../lib/kontozweck.ts";
import { SachkontoFeld, type SachkontoDaten } from "./-bank-sachkonto.tsx";

/** Nur für ein neues Konto. Bei einem bestehenden bleiben Zweck und Sachkonto unberührt. */
export function NeueKontoFelder({
  provider,
  name,
  sachkonten,
  zweckWaehlbar,
  werte,
  setWerte,
}: {
  provider: string;
  name: string;
  sachkonten: SachkontoDaten;
  zweckWaehlbar: boolean;
  werte: KontoWahl;
  setWerte: (wahl: KontoWahl) => void;
}) {
  const hinweis = useId();
  return (
    <>
      {provider === "amazon" && (
        <Field label="Marktplatz" hint="Ein Amazon-Konto gehört zu genau einem Marktplatz; Haben lehnt Abrechnungen eines anderen ab.">
          {(control) => (
            <select
              {...control}
              value={werte.marketplace}
              onChange={(e) => setWerte({ ...werte, marketplace: e.target.value, name: werte.name === name || !werte.name ? e.target.value : werte.name })}
            >
              <option value="" disabled>
                Marktplatz wählen
              </option>
              {AMAZON_MARKETPLACES.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          )}
        </Field>
      )}
      <Field label="Name" hint="So heißt das Konto in Haben.">
        {(control) => <input {...control} value={werte.name} onChange={(e) => setWerte({ ...werte, name: e.target.value })} />}
      </Field>
      {zweckWaehlbar && (
        <div>
          <Optionsfelder
            label="Zweck"
            options={ANBIETER_ZWECKE}
            value={werte.purpose}
            onChange={(purpose) => setWerte({ ...werte, purpose })}
            describedBy={hinweis}
          />
          <p id={hinweis} className="field-hint">
            {ANBIETER_ZWECK_HINWEIS}
          </p>
        </div>
      )}
      {werte.purpose !== "privat" && (
        <SachkontoFeld daten={sachkonten} wert={werte.bankLedgerIndex} onChange={(bankLedgerIndex) => setWerte({ ...werte, bankLedgerIndex })} dienstleister />
      )}
    </>
  );
}
