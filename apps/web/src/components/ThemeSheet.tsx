import { type RefObject, useId, useRef, useSyncExternalStore } from "react";
import { deviceIsDark, MODES, type ModeId, saveMode, saveTheme, subscribeDevice, THEMES, type ThemeId } from "../lib/theme.ts";
import { Icon, type IconName } from "./Icon.tsx";
import { OptionSheet } from "./OptionSheet.tsx";

const MODE_ICON: Record<ModeId, IconName> = { system: "monitor", hell: "sun", dunkel: "moon" };

/**
 * Darstellung am Handy (Artboard „Farbschema-Handy“): ein Blatt von unten im Ton der Navigation, oben der Modus als drei
 * Knöpfe nebeneinander, darunter die Farbe als Liste mit Haken. Beides sind echte Radiogruppen (`<fieldset>` mit
 * `<input type="radio">`): Die Pfeiltasten wählen darin wie gewohnt, jede Wahl gilt sofort, „Fertig“ schließt. Am Handy
 * gibt es keine Maus, also keine Probe wie in der Liste am Desktop. Bei „System“ sagt eine Zeile unter den Knöpfen, ob
 * das Gerät gerade hell oder dunkel ist.
 */
export function ThemeSheet({
  id,
  theme,
  mode,
  returnFocus,
  onClose,
}: {
  id: string;
  theme?: ThemeId;
  mode: ModeId;
  returnFocus: RefObject<HTMLElement | null>;
  onClose: () => void;
}) {
  const name = useId();
  const dark = useSyncExternalStore(subscribeDevice, deviceIsDark, () => false);
  // Wie bei einer Radiogruppe üblich steht der Fokus beim Öffnen auf der Wahl der ersten Gruppe
  const checkedMode = useRef<HTMLInputElement>(null);
  const done = (
    <button type="button" className="btn" onClick={onClose}>
      Fertig
    </button>
  );
  return (
    <OptionSheet id={id} title="Darstellung" className="nav-tone" initialFocus={checkedMode} returnFocus={returnFocus} onClose={onClose} footer={done}>
      <div className="option-sheet-content">
        <fieldset className="theme-sheet-group">
          <legend>Modus</legend>
          <div className="theme-sheet-segments">
            {MODES.map((m) => (
              <label key={m.id} className="theme-sheet-segment">
                <input
                  ref={m.id === mode ? checkedMode : undefined}
                  // Wie am Desktop die Beschreibung unter „System“
                  aria-describedby={m.id === "system" && mode === "system" ? `${name}-device` : undefined}
                  type="radio"
                  name={`${name}-mode`}
                  value={m.id}
                  checked={m.id === mode}
                  onChange={() => saveMode(m.id)}
                />
                <Icon name={MODE_ICON[m.id]} size={16} />
                {m.label}
              </label>
            ))}
          </div>
          {mode === "system" && (
            <p id={`${name}-device`} className="theme-sheet-note">
              {dark ? "Gerät gerade dunkel" : "Gerät gerade hell"}
            </p>
          )}
        </fieldset>
        {theme && (
          <fieldset className="theme-sheet-group">
            <legend>Farbe</legend>
            <div className="theme-sheet-rows">
              {THEMES.map((t) => (
                <label key={t.id} className="theme-sheet-row">
                  <input type="radio" name={`${name}-theme`} value={t.id} checked={t.id === theme} onChange={() => saveTheme(t.id)} />
                  <span className="theme-swatch" data-swatch={t.id} aria-hidden="true" />
                  <span className="theme-sheet-name">{t.label}</span>
                  {t.id === theme && <Icon name="check" size={20} />}
                </label>
              ))}
            </div>
          </fieldset>
        )}
      </div>
    </OptionSheet>
  );
}
