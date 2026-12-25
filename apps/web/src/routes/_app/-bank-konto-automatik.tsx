// Haken am Konto für das, was Haben ohne Klick bucht („Name und Zweck“)

/**
 * Haken der Zuordnung ohne Klick (auto-zuordnung.ts) mit dem Hinweis, wann sie bucht. Am Zahlungsdienstleister gelten eigene
 * Regeln: Es zählen nur Zahlungen von Kunden, die Bestellnummer reicht, und die Gebühr bucht er nicht mit (#3714).
 */
export function AutomatikFeld({ dienstleister, checked, onChange }: { dienstleister: boolean; checked: boolean; onChange: (ein: boolean) => void }) {
  return (
    <div className="checkbox-hinted">
      <label className="checkbox">
        <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} aria-describedby="auto-zuordnung-hinweis" />
        <span>
          {dienstleister ? "Eindeutige Zahlungseingänge automatisch zuordnen" : "Eindeutige Zahlungseingänge und Rücklastschriften automatisch zuordnen"}
        </span>
      </label>
      <span id="auto-zuordnung-hinweis" className="field-hint">
        {dienstleister ? (
          <>
            Haben bucht die Zahlung eines Kunden in Euro ohne Klick brutto auf ihre Rechnung, wenn der Betrag genau dem offenen Betrag entspricht, die Zahlung
            die vollständige Rechnungsnummer, den Verwendungszweck oder die Bestellnummer der Rechnung nennt, keine andere Rechnung in Frage kommt und ihr
            Zeitraum noch nicht gemeldet ist. Eine Bestellnummer zählt nur, wenn sie an keiner anderen Rechnung steht. Die Gebühr bucht Haben dabei nicht.
            Erstattungen, Rückbuchungen und Auszahlungen bucht Haben so nicht, ebenso von Hand eingetragene Umsätze, Umsätze aus einer externen Quelle der
            REST-API und alles nach dem Stilllegen des Kontos.
          </>
        ) : (
          <>
            Haben bucht einen Eingang in Euro ohne Klick auf seine Rechnung, wenn der Betrag genau dem offenen Betrag entspricht, der Verwendungszweck die
            vollständige Rechnungsnummer oder den Verwendungszweck der Rechnung nennt, keine andere Rechnung in Frage kommt und sein Zeitraum noch nicht
            gemeldet ist.
            <span style={{ display: "block" }}>
              Gibt die Bank eine Lastschrift aus Haben eindeutig zurück und ist deren Gutschrift schon zugeordnet, bucht Haben auch das ohne Klick: Die Rechnung
              ist danach wieder offen, das Entgelt der Bank ist mitgebucht. Bei mehr als 20 € Entgelt bleibt es ein Vorschlag.
            </span>
            Alles andere bleibt ein Vorschlag, ebenso Umsätze aus einer externen Quelle der REST-API und alles nach dem Stilllegen des Kontos. Die IBAN des
            Zahlers hinterlegt Haben dabei nicht am Kontakt.
          </>
        )}{" "}
        Jede Zuordnung steht im Änderungsprotokoll und lässt sich aufheben.
      </span>
    </div>
  );
}

/** Haken der Gebührenautomatik am PayPal-Konto (auto-gebuehren.ts) */
export function GebuehrenFeld({ checked, onChange }: { checked: boolean; onChange: (ein: boolean) => void }) {
  return (
    <div className="checkbox-hinted">
      <label className="checkbox">
        <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} aria-describedby="auto-gebuehren-hinweis" />
        <span>PayPal-Gebühren automatisch buchen</span>
      </label>
      <span id="auto-gebuehren-hinweis" className="field-hint">
        Haben bucht die Gebühr einer Transaktion aus dem Abruf ohne Klick auf die Nebenkosten des Geldverkehrs, ohne Umsatzsteuer, eine erstattete Gebühr als
        Minderung. Eigenständige Gebührenzeilen, Umsätze nur aus einer Datei und schon gemeldete Zeiträume bleiben offen. Lass den Haken aus, wenn du die
        Gebühren einer Monatsrechnung zuordnest.
      </span>
    </div>
  );
}
