import { type ReactNode, useId } from "react";
import { FieldGroup } from "./FieldGroup.tsx";

/**
 * Schalter im Formular, der zwischen wenigen Arten mit eigenen Feldern wechselt (Art der Nachricht ans Finanzamt, der
 * Buchung in der manuellen Buchung): Optionsfelder mit sichtbarem Feldnamen, nebeneinander, am Handy umbrechend
 * (DESIGN.md › Felder, #2112). Mehr Arten oder eine wachsende Liste, etwa „Was importieren?“ und die bisherige Buchhaltung
 * unter Einstellungen › Import, wählt eine Auswahl (`Field` mit `Select`, Grenze in DESIGN.md). Chips bleiben den Filtern
 * über Listen. describedBy nennt einen Satz zur gewählten Art.
 */
export function Optionsfelder<T extends string>({
  label,
  options,
  value,
  onChange,
  describedBy,
  error,
}: {
  label: string;
  /** `gesperrt`: Grund, warum die Option gerade nicht geht; er steht als Hinweis unter der Gruppe (DESIGN.md, Felder) */
  options: readonly { value: T; label: string; gesperrt?: ReactNode }[];
  value: T | null;
  onChange: (value: T) => void;
  describedBy?: string | undefined;
  /** Meldung zur Auswahl; die erste freie Option trägt sie und bekommt beim Prüfen den Fokus (useSubmitCheck) */
  error?: string | undefined;
}) {
  const name = useId();
  const gruende = options.filter((option) => option.gesperrt);
  const erstesFreies = options.find((option) => !option.gesperrt)?.value;
  // Der Grund hängt als Hinweis an der Gruppe (wer per Tab auf eine freie Option kommt, hört ihn) und an der Option
  const hinweis = gruende.length ? gruende.map((option) => <span key={option.value}>{option.gesperrt}</span>) : undefined;
  return (
    <FieldGroup id={name} label={label} className="optionsfelder" describedBy={describedBy} hint={hinweis} error={error}>
      <div className="optionsfelder-reihe">
        {options.map((option) => (
          <label key={option.value} className="checkbox">
            <input
              type="radio"
              name={name}
              value={option.value}
              checked={value === option.value}
              // Eine gespeicherte Wahl bleibt bedienbar und sichtbar gewählt; wechseln lässt sich nur weg von ihr
              disabled={Boolean(option.gesperrt) && value !== option.value}
              aria-describedby={option.gesperrt ? `${name}-hint` : error && option.value === erstesFreies ? `${name}-error` : undefined}
              aria-invalid={error && option.value === erstesFreies ? true : undefined}
              onChange={() => onChange(option.value)}
            />
            {option.label}
          </label>
        ))}
      </div>
    </FieldGroup>
  );
}
