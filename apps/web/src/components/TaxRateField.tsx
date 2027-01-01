import { CUSTOM_RATE_LABEL, isCustomRate, isTableRate, type BasisPoints } from "@haben/core";
import { type CSSProperties, type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { taxRateOnLeave, taxRateFieldError, type TaxRateRow, taxRateText, taxRatePresets, taxRateRows } from "../lib/tax-rate-field.ts";
import { Combobox } from "./Combobox.tsx";
import { Field } from "./Field.tsx";
import { Badge } from "./Status.tsx";

/**
 * Steuersatz am Eingangsbeleg (#696), in den Beträgen und in der Aufteilung: eine `Combobox` mit den Vorgaben 19, 7 und
 * 0 % und freiem Text für einen eigenen Satz bis 25 %, etwa 7,8 % eines Land- oder Forstwirts (§ 24 UStG). Der Pfeil
 * steht immer im Feld. Beim Tippen stehen die passenden Vorgaben vorn („1“ → zuerst 19 %), der getippte Satz als letzte
 * Zeile. Pfeiltasten bewegen, Enter und Tab übernehmen die aktive Zeile, Esc stellt den Wert wieder her. Verlassen
 * übernimmt nur Eindeutiges, sonst springt das Feld auf den vorigen Satz zurück. Ein eigener Satz bleibt unter dem Feld
 * als Merkmal sichtbar.
 */
export function TaxRateField({
  label,
  value,
  date,
  onChange,
  error,
  withoutZero = false,
  allowCustom = true,
  extra = [],
  disabled = false,
  describedBy,
  className,
  style,
}: {
  label: ReactNode;
  value: BasisPoints;
  /** Tag der Leistung (taxRateDate): Nach ihm richten sich die Vorgaben, etwa 16 % und 5 % im 2. Halbjahr 2020 */
  date: string;
  onChange: (rate: BasisPoints) => void;
  /** Fehler aus der Prüfung des Formulars, etwa ein doppelter Satz */
  error?: string | null | undefined;
  /** § 13b: nur 19 % und 7 % */
  withoutZero?: boolean;
  /** Freier Text für einen eigenen Satz; bei § 13b nicht */
  allowCustom?: boolean;
  /** Eigene Sätze, die der Beleg schon hat (Aufteilung) */
  extra?: readonly BasisPoints[];
  disabled?: boolean;
  /** Hinweis außerhalb des Felds, etwa die Bestätigung § 24 */
  describedBy?: string | undefined;
  className?: string;
  style?: CSSProperties;
}) {
  const presets = taxRatePresets({ date, withoutZero, extra: [...extra, ...(isCustomRate(value, date, withoutZero) ? [value] : [])] });
  const [text, setText] = useState(() => taxRateText(value));
  // Blur folgt auf Tab gleich nach der Wahl; er liest den Text, bevor React neu gezeichnet hat
  const currentText = useRef(text);
  // Zuletzt gewählter Satz: Ein Blur gleich danach (Tab) findet ihn im Feld, auch bevor der neue Wert von außen ankommt
  const lastPicked = useRef<BasisPoints | null>(null);
  const typed = text !== taxRateText(value);

  // Ein neuer Wert von außen (Auslesung, anderer Beleg) ersetzt, was im Feld steht
  useEffect(() => {
    currentText.current = taxRateText(value);
    setText(taxRateText(value));
  }, [value]);

  function show(next: string) {
    currentText.current = next;
    setText(next);
  }

  function pick(rate: BasisPoints) {
    lastPicked.current = rate;
    show(taxRateText(rate));
    if (rate !== value) onChange(rate);
  }

  function leave() {
    if (lastPicked.current !== null && currentText.current === taxRateText(lastPicked.current)) return;
    const result = taxRateOnLeave(currentText.current, presets, value, allowCustom);
    if ("rate" in result) pick(result.rate);
    else show(taxRateText(value));
  }

  // Esc vor der Liste: Der Wert gilt wieder, die Liste schließt danach selbst
  function onKeyDownCapture(event: KeyboardEvent) {
    if (event.key === "Escape" && typed) show(taxRateText(value));
  }

  // Über 25 % bleibt der Satz rot stehen, ohne Merkmal (taxRateOnLeave)
  const invalid = taxRateFieldError(value);
  const isCustom = isCustomRate(value, date, withoutZero) && !typed && !invalid;
  // Ein Satz der Tabelle, der zum Tag der Leistung nicht galt (16 % nach 2020, 19 % im 2. Halbjahr 2020): Er bleibt stehen,
  // gilt als eigener Satz und sagt, warum
  const outsidePeriod = isCustom && isTableRate(value);
  return (
    <Field
      label={label}
      error={invalid ?? error ?? undefined}
      hint={
        isCustom ? (
          <>
            <Badge>{CUSTOM_RATE_LABEL}</Badge>
            {outsidePeriod && <span className="tax-rate-period"> Gilt nicht am Tag der Leistung.</span>}
          </>
        ) : undefined
      }
      describedBy={describedBy}
      className={["tax-rate-field", className].filter(Boolean).join(" ")}
      style={style}
    >
      {(control) => (
        <div onKeyDownCapture={onKeyDownCapture}>
          <Combobox<TaxRateRow>
            {...control}
            value={text}
            disabled={disabled}
            commitOnTab
            inputMode="decimal"
            onInput={(next) => {
              lastPicked.current = null;
              show(next);
            }}
            search={() => {
              const hits = taxRateRows(currentText.current, presets, currentText.current !== taxRateText(value), allowCustom);
              return { hits, total: hits.length };
            }}
            describe={(row) => ({
              key: `${row.rate}${row.isNew ? "-new" : ""}`,
              label: taxRateText(row.rate),
              meta: row.meta,
              selected: !row.isNew && row.rate === value,
            })}
            onPick={(row) => pick(row.rate)}
            onBlur={leave}
            // Enter bei geschlossener Liste: erst übernehmen oder zurückspringen, nicht mit dem Getippten speichern oder buchen
            onKeyDown={(event) => {
              if (event.key !== "Enter" || currentText.current === taxRateText(value)) return;
              event.preventDefault();
              event.stopPropagation();
              leave();
            }}
          />
        </div>
      )}
    </Field>
  );
}
