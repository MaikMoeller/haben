import { useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useState } from "react";
import { errorMessage, formatDate } from "../lib/format.ts";
import { abrechenbareKunden, auswahlFehler, LIEFERSCHEINE_JE_RECHNUNG } from "../lib/lieferscheine-abrechnen.ts";
import { useSubmitCheck } from "../lib/use-submit-check.ts";
import { billDeliveryNotes, getBillableDeliveryNotes } from "../server/functions/delivery-notes.ts";
import { Field } from "./Field.tsx";
import { FormDialog } from "./FormDialog.tsx";
import { Select } from "./Select.tsx";
import { AlleWaehlen } from "./ServiceEntryList.tsx";

type Notes = Awaited<ReturnType<typeof getBillableDeliveryNotes>>;

/** Knopf „Rechnung erstellen“ an einem Lieferschein bzw. „Rechnung aus Lieferscheinen“ an der Liste, mit seinem Dialog */
export function LieferscheineAbrechnenKnopf({ vorauswahl }: { vorauswahl?: { id: string; contactId: string } }) {
  const [offen, setOffen] = useState(false);
  return (
    <>
      <button type="button" className={vorauswahl ? "btn btn-primary" : "btn"} onClick={() => setOffen(true)}>
        {vorauswahl ? "Rechnung erstellen" : "Rechnung aus Lieferscheinen"}
      </button>
      {offen && <LieferscheineAbrechnen {...(vorauswahl ? { vorauswahl } : {})} onClose={() => setOffen(false)} />}
    </>
  );
}

/** Offene Lieferscheine aller Kunden, geladen beim Öffnen; null, solange sie fehlen */
function useOffeneLieferscheine(setFehler: (text: string) => void): Notes | null {
  const laden = useServerFn(getBillableDeliveryNotes);
  const [notes, setNotes] = useState<Notes | null>(null);
  useEffect(() => {
    const abgebrochen = new AbortController();
    laden().then(
      (geladen) => abgebrochen.signal.aborted || setNotes(geladen),
      (error) => abgebrochen.signal.aborted || setFehler(errorMessage(error)),
    );
    return () => abgebrochen.abort();
  }, [laden, setFehler]);
  return notes;
}

/**
 * Dialog „Rechnung aus Lieferscheinen“ (#3546): Kunde wählen, seine offenen Lieferscheine ankreuzen, daraus entsteht ein
 * Rechnungsentwurf. Geladen wird beim Öffnen. Am Lieferschein selbst ist `vorauswahl` er und sein Kunde.
 */
function LieferscheineAbrechnen({ vorauswahl, onClose }: { vorauswahl?: { id: string; contactId: string }; onClose: () => void }) {
  const abrechnen = useServerFn(billDeliveryNotes);
  const navigate = useNavigate();
  const [kunde, setKunde] = useState(vorauswahl?.contactId ?? "");
  const [gewaehlt, setGewaehlt] = useState<ReadonlySet<string>>(new Set(vorauswahl ? [vorauswahl.id] : []));
  const [busy, setBusy] = useState(false);
  const [fehler, setFehler] = useState<string | null>(null);
  const notes = useOffeneLieferscheine(setFehler);

  const kunden = abrechenbareKunden(notes ?? []);
  // Ein einziger Kunde braucht keine Wahl
  const aktiv = kunde || (kunden.length === 1 ? kunden[0]!.value : "");
  const eigene = (notes ?? []).filter((note) => note.contactId === aktiv);
  const ids = eigene.filter((note) => gewaehlt.has(note.id)).map((note) => note.id);

  const { form, error, check } = useSubmitCheck({ kunde: aktiv ? null : "Wähle den Kunden." });

  /** Eine neue Auswahl beantwortet die Meldung zur alten */
  const auswaehlen =
    <T,>(setzen: (wert: T) => void) =>
    (wert: T) => {
      setzen(wert);
      setFehler(null);
    };

  async function anlegen(event: { preventDefault: () => void }) {
    event.preventDefault();
    if (!check()) return;
    const problem = auswahlFehler(ids.length);
    setFehler(problem);
    if (problem) return;
    setBusy(true);
    try {
      const { id } = await abrechnen({ data: ids });
      await navigate({ to: "/rechnungen/$id", params: { id } });
    } catch (error) {
      setFehler(errorMessage(error));
      setBusy(false);
    }
  }

  return (
    <FormDialog open title="Rechnung aus Lieferscheinen" onClose={onClose}>
      <form ref={form} noValidate onSubmit={anlegen}>
        {notes === null && !fehler && (
          <p className="small muted" role="status">
            Lieferscheine werden geladen …
          </p>
        )}
        {notes?.length === 0 && (
          <p className="small muted">
            Kein Lieferschein ist offen zum Abrechnen. Hier stehen festgeschriebene Lieferscheine an Kunden aus den Kontakten, die auf keiner Rechnung stehen.
          </p>
        )}
        {kunden.length > 0 && (
          <Field label="Kunde" error={error("kunde")}>
            {(control) => <Select {...control} value={aktiv} options={kunden} placeholder="Kunde wählen" onChange={auswaehlen(setKunde)} />}
          </Field>
        )}
        {eigene.length > 0 && <LieferscheinListe notes={eigene} gewaehlt={gewaehlt} setGewaehlt={auswaehlen(setGewaehlt)} />}
        {fehler && (
          <div className="banner banner-danger" role="alert" ref={(el) => el?.scrollIntoView({ block: "nearest" })}>
            {fehler}
          </div>
        )}
        <div className="actions">
          <button type="button" className="btn" onClick={onClose}>
            Abbrechen
          </button>
          {notes?.length !== 0 && (
            <button type="submit" className="btn btn-primary" disabled={busy || notes === null}>
              Rechnungsentwurf anlegen
            </button>
          )}
        </div>
      </form>
    </FormDialog>
  );
}

/** Offene Lieferscheine des gewählten Kunden zum Ankreuzen */
function LieferscheinListe({ notes, gewaehlt, setGewaehlt }: { notes: Notes; gewaehlt: ReadonlySet<string>; setGewaehlt: (ids: ReadonlySet<string>) => void }) {
  // Mehr nimmt eine Rechnung nicht auf: „Alle“ wählt dann die ältesten
  const hoechstens = notes.slice(0, LIEFERSCHEINE_JE_RECHNUNG).map((note) => note.id);
  const anzahl = notes.filter((note) => gewaehlt.has(note.id)).length;
  const umschalten = (id: string, an: boolean) => setGewaehlt(new Set(an ? [...gewaehlt, id] : [...gewaehlt].filter((x) => x !== id)));
  return (
    <fieldset className="korrektur-auswahl">
      <legend className="visually-hidden">Lieferscheine</legend>
      <AlleWaehlen
        gewaehlt={anzahl}
        gesamt={notes.length}
        onChange={() => setGewaehlt(new Set(anzahl < hoechstens.length ? hoechstens : []))}
        was={["Lieferschein", "Lieferscheine", "Lieferscheinen"]}
      />
      {notes.length > LIEFERSCHEINE_JE_RECHNUNG && (
        <p className="small muted">Eine Rechnung nimmt höchstens {LIEFERSCHEINE_JE_RECHNUNG} Lieferscheine auf. Das obere Kästchen wählt die ältesten.</p>
      )}
      {notes.map((note) => (
        <label key={note.id} className="checkbox">
          <input type="checkbox" checked={gewaehlt.has(note.id)} onChange={(event) => umschalten(note.id, event.currentTarget.checked)} />
          <span className="korrektur-bezeichnung">
            {note.number}
            <span className="small muted">
              Lieferdatum {formatDate(note.deliveryDate)}
              {note.confirmationNumber ? ` · zu ${note.confirmationNumber}` : " · ohne Auftragsbestätigung, Preise aus passenden Artikeln"}
            </span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}
