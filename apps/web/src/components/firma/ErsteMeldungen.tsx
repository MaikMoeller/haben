import { germanDay, kalenderjahr } from "@haben/core";
import { useEffect, useRef, useState } from "react";
import type { loadCompany } from "../../server/modules/stammdaten/index.ts";
import { Field } from "../Field.tsx";
import { MonthPicker } from "../MonthPicker.tsx";
import { Select } from "../Select.tsx";

type Firma = Pick<Awaited<ReturnType<typeof loadCompany>>, "ersteVoranmeldung" | "ersteJahreserklaerung">;

/** Sprungziel des Hinweises auf der Seite Fristen */
const ZIEL = "company-erste-meldungen";

const OHNE = "Ab der ersten Buchung";

/** Jahre zur Auswahl: das nächste bis zehn zurück, dazu das gespeicherte */
export function erklaerungsjahre(heute: number, gespeichert: number | null): number[] {
  const jahre = Array.from({ length: 12 }, (_, i) => heute + 1 - i);
  return gespeichert === null || jahre.includes(gespeichert) ? jahre : [...jahre, gespeichert].sort((a, b) => b - a);
}

/** Ab wann Haben meldet (#3662): Was davor lag, ist ohne Haben abgegeben, etwa vom Steuerbüro. Beides freiwillig */
export function ErsteMeldungen({ company }: { company: Firma }) {
  const [voranmeldung, setVoranmeldung] = useState(company.ersteVoranmeldung ?? "");
  const [erklaerung, setErklaerung] = useState(`${company.ersteJahreserklaerung ?? ""}`);
  const jahr = kalenderjahr(germanDay());
  const zeile = useRef<HTMLDivElement>(null);
  // Der Router scrollt nur zum Ziel; den Fokus braucht, wer mit Tastatur oder Screenreader kommt
  useEffect(() => {
    if (window.location.hash === `#${ZIEL}`) zeile.current?.querySelector("button")?.focus({ preventScroll: true });
  }, []);
  return (
    <div className="form-row cols-2" id={ZIEL} ref={zeile}>
      <Field label="Erste Voranmeldung aus Haben" hint="Nur ausfüllen, wenn frühere schon ohne Haben abgegeben sind. Sie stehen dann nicht in den Fristen.">
        {(control) => (
          <MonthPicker
            {...control}
            name="ersteVoranmeldung"
            value={voranmeldung}
            onChange={setVoranmeldung}
            min="2000-01"
            max={`${jahr + 1}-12`}
            placeholder={OHNE}
            leeren={OHNE}
          />
        )}
      </Field>
      <Field label="Erste Jahreserklärung aus Haben" hint="Das Steuerjahr, nicht das Jahr der Abgabe. Frühere stehen nicht in den Fristen.">
        {(control) => (
          <>
            <input type="hidden" name="ersteJahreserklaerung" value={erklaerung} />
            <Select
              {...control}
              value={erklaerung}
              onChange={setErklaerung}
              options={[{ value: "", label: OHNE }, ...erklaerungsjahre(jahr, company.ersteJahreserklaerung).map((j) => ({ value: `${j}`, label: `${j}` }))]}
            />
          </>
        )}
      </Field>
    </div>
  );
}
