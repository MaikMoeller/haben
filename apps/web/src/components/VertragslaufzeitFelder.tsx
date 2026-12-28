import { germanDay } from "@haben/core";
import { type LaufzeitState, laufzeitErgebnis } from "../lib/vertragslaufzeit.ts";
import { ComboField } from "./ComboField.tsx";
import { DatumFeld } from "./DatumFeld.tsx";
import { EditorHeaderGrid } from "./EditorHeaderGrid.tsx";
import { Field } from "./Field.tsx";
import { Select } from "./Select.tsx";

export const LAUFZEIT_TITEL = "Laufzeit und Kündigung";

/** Namen der Felder in der Prüfung im Browser und am Fehler des Servers */
export const LAUFZEIT_FELDER = /^(laufzeit|minTermEnd|renewalMonths|noticePeriod)$/;

/** Mindestlaufzeit, Kündigungsfrist und Verlängerung (#4050), eingeklappt unter den Positionen beider Vorlagen */
export function VertragslaufzeitFelder({
  value: v,
  onChange,
  error,
}: {
  value: LaufzeitState;
  onChange: (laufzeit: LaufzeitState) => void;
  error: (key: string) => string | undefined;
}) {
  const set = (patch: Partial<LaufzeitState>) => onChange({ ...v, ...patch });
  const ergebnis = laufzeitErgebnis(v, germanDay(new Date()));
  return (
    <>
      <EditorHeaderGrid>
        <Field label="Mindestlaufzeit bis (optional)" className="ek-halb" error={error("minTermEnd")} hint="Letzter Tag der Laufzeit laut Vertrag.">
          {(control) => <DatumFeld {...control} name="minTermEnd" value={v.minTermEnd} onChange={(minTermEnd) => set({ minTermEnd })} />}
        </Field>
        <Field
          label="Verlängert sich um Monate (optional)"
          className="ek-halb"
          error={error("renewalMonths")}
          hint="Leer lassen, wenn der Vertrag danach ohne festes Ende weiterläuft."
        >
          {(control) => (
            <input
              {...control}
              name="renewalMonths"
              inputMode="numeric"
              maxLength={3}
              value={v.renewalMonths}
              onChange={(e) => set({ renewalMonths: e.target.value })}
            />
          )}
        </Field>
        <Field label="Kündigungsfrist (optional)" className="ek-halb" error={error("noticePeriod")} hint="Zum Ende der Laufzeit.">
          {(control) => (
            <ComboField name="Kündigungsfrist mit Einheit">
              <input
                {...control}
                name="noticePeriod"
                inputMode="numeric"
                maxLength={2}
                value={v.noticeCount}
                onChange={(e) => set({ noticeCount: e.target.value })}
              />
              <Select
                label="Einheit der Kündigungsfrist"
                name="noticeUnit"
                value={v.noticeUnit}
                options={[
                  { value: "M", label: "Monate" },
                  { value: "W", label: "Wochen" },
                ]}
                onChange={(unit) => set({ noticeUnit: unit as LaufzeitState["noticeUnit"] })}
              />
            </ComboField>
          )}
        </Field>
      </EditorHeaderGrid>
      <p className="small muted" style={{ margin: 0 }} aria-live="polite">
        {ergebnis ?? "Damit erinnert Haben unter Fristen an den letzten Kündigungstag. Ob eine Klausel wirksam ist, prüft Haben nicht."}
      </p>
    </>
  );
}
