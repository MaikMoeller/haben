import { useId } from "react";

/**
 * Schalter am Kunden: Haben bereitet Zahlungserinnerungen vor (#4064). Ein ausgeschaltetes Kästchen schickt das Formular
 * nicht mit, daher das versteckte Feld; fehlt es, bleibt der Schalter, wie er ist.
 */
export function ContactZahlungserinnerung({ value, onChange }: { value: boolean; onChange: (value: boolean) => void }) {
  const hinweis = useId();
  return (
    <div className="checkbox-hinted" style={{ gridColumn: "1 / -1" }}>
      <label className="checkbox">
        <input type="checkbox" checked={value} aria-describedby={hinweis} onChange={(e) => onChange(e.target.checked)} />
        Zahlungserinnerungen vorbereiten
      </label>
      <span id={hinweis} className="field-hint">
        Ist eine Rechnung dieses Kunden überfällig, legt Haben dir eine Zahlungserinnerung ohne Gebühr zur Freigabe vor. Gesendet wird sie erst, wenn du sie im
        Mahnwesen freigibst.
      </span>
      <input type="hidden" name="paymentReminders" value={value ? "ja" : "nein"} />
    </div>
  );
}
