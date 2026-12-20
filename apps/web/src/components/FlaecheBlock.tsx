import { flaechenRechnung } from "@haben/core";
import { flaecheFehler, flaecheLesen, type FlaecheText } from "../lib/flaeche.ts";
import { useNachFokuswechsel } from "../lib/use-nach-fokuswechsel.ts";

/*
 * Das Feldpaar der Unterzeile „davon privat nach Fläche“ (#2721, #2812): betriebliche und ganze Fläche in qm, darunter der
 * Fehler nach dem Verlassen des Feldes, sonst der Hinweis (solange leer) oder die Rechnung mit dem aufgerundeten Satz.
 * Rahmen und Entnahme stellt der Aufrufer: im Beleg die Zeile der Positionentabelle, im Dauerbeleg die Unterzeile der
 * Vorlage. So steht an beiden Stellen dieselbe Zeile mit denselben Texten.
 */

/** Die Rechnung mit dem aufgerundeten Satz hervorgehoben, wie im Entwurf zu #2721 */
function Rechnung({ id, flaeche }: { id: string; flaeche: FlaecheText }) {
  const gelesen = flaecheFehler(flaeche) ? null : flaecheLesen(flaeche);
  if (!gelesen) return null;
  const text = flaechenRechnung(gelesen);
  const teil = /aufgerundet auf [\d.,]+ %/.exec(text)?.[0];
  if (!teil)
    return (
      <span id={id} className="flaeche-rechnung small muted">
        {text}
      </span>
    );
  const [vor, nach] = text.split(teil);
  return (
    <span id={id} className="flaeche-rechnung small muted">
      {vor}
      <strong>{teil}</strong>
      {nach}
    </span>
  );
}

export function FlaecheBlock({
  id,
  flaeche,
  nummer,
  fehler,
  fehlerBeimVerlassen,
  verlassen,
  onVerlassen,
  readOnly = false,
  onAendern,
}: {
  id: string;
  flaeche: FlaecheText;
  /** Platz der Position, für die Namen der beiden Felder */
  nummer: number;
  /** Fehler von außen, etwa aus der Prüfung beim Speichern */
  fehler?: string | undefined;
  /** Fehler, der erst nach dem Verlassen eines Feldes erscheint; null, solange er nicht gilt */
  fehlerBeimVerlassen?: string | null;
  /** Ob ein Feld schon verlassen wurde: erst dann steht der Fehler da, nicht beim ersten Tastendruck */
  verlassen: boolean;
  onVerlassen: (verlassen: boolean) => void;
  readOnly?: boolean;
  onAendern: (teil: Partial<FlaecheText>) => void;
}) {
  const angezeigt = fehler ?? (verlassen ? (fehlerBeimVerlassen ?? null) : null);
  const { nachFokuswechsel, abbrechen } = useNachFokuswechsel();
  const leer = flaeche.business.trim() === "" && flaeche.total.trim() === "";
  const hinweisId = `${id}-hinweis`;
  const rechnungId = `${id}-rechnung`;
  const beschrieben = angezeigt ? `${id}-fehler` : leer ? hinweisId : flaecheFehler(flaeche) ? undefined : rechnungId;
  const feld = (feldId: string, wert: string, label: string, teil: keyof FlaecheText) => (
    <span className="flaeche-feld">
      <input
        id={feldId}
        className="zeilen-feld num"
        inputMode="decimal"
        autoComplete="off"
        aria-label={label}
        value={wert}
        readOnly={readOnly}
        aria-invalid={angezeigt ? true : undefined}
        aria-describedby={beschrieben}
        onChange={(e) => {
          abbrechen();
          // Steht kein Fehler da, meldet eine neue Eingabe erst das nächste Verlassen; einen Fehler räumt die Korrektur gleich ab
          if (!angezeigt) onVerlassen(false);
          onAendern({ [teil]: e.target.value });
        }}
      />
      <span aria-hidden="true">qm</span>
    </span>
  );
  return (
    <div className="flaeche-block">
      <div
        className="flaeche-felder"
        onBlur={(event) => {
          if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
          nachFokuswechsel(() => onVerlassen(true));
        }}
      >
        <span className="flaeche-name">davon privat nach Fläche</span>
        {/* Zwei Teile, die nur als Ganzes umbrechen: „[14,77 qm] betrieblich“ und „von [80,42 qm]“ */}
        <span className="flaeche-teil">
          {feld(id, flaeche.business, `Betriebliche Fläche Position ${nummer} in Quadratmetern`, "business")}
          <span aria-hidden="true">betrieblich</span>
        </span>
        <span className="flaeche-teil">
          <span aria-hidden="true">von</span>
          {feld(`${id}-gesamt`, flaeche.total, `Ganze Fläche Position ${nummer} in Quadratmetern`, "total")}
        </span>
      </div>
      {angezeigt ? (
        <span id={`${id}-fehler`} className="field-error">
          {angezeigt}
        </span>
      ) : leer ? (
        <span id={hinweisId} className="field-hint">
          Betrieblicher Raum und ganze Wohnung in qm, etwa 14,77 von 80,42.
        </span>
      ) : (
        <Rechnung id={rechnungId} flaeche={flaeche} />
      )}
    </div>
  );
}
