import { useState } from "react";
import { errorMessage } from "../lib/format.ts";

export type Meldung = { tone: "ok" | "danger" | "info"; text: string };

/**
 * Meldungen eines Bereichs und der Vorgang, der gerade läuft, für FinTS und Enable Banking. Nach „Alle abrufen“ stehen die
 * Meldungen mehrerer Banken untereinander; mitBank setzt deshalb vor einen Fehler den Namen der Bank zur ID.
 */
export function useMeldungen(setBusy: (id: string | null) => void, mitBank: (id: string, text: string) => string) {
  const [meldungen, setMeldungen] = useState<readonly Meldung[]>([]);
  const melden = (neue: readonly Meldung[]) => setMeldungen((bisher) => [...bisher, ...neue]);

  /** Gibt zurück, was work liefert; nach einem Fehler undefined. Mit dazu bleiben die bisherigen Meldungen stehen */
  async function run<T>(id: string, work: () => Promise<T>, dazu = false): Promise<T | undefined> {
    setBusy(id);
    if (!dazu) setMeldungen([]);
    try {
      return await work();
    } catch (error) {
      melden([{ tone: "danger", text: mitBank(id, errorMessage(error)) }]);
    } finally {
      setBusy(null);
    }
  }

  return { meldungen, setMeldungen, melden, run };
}

/** Ergebnisse eines Bankabrufs untereinander, je Bank oder Hinweis eine Meldung */
export function MeldungsListe({ meldungen }: { meldungen: readonly Meldung[] }) {
  if (meldungen.length === 0) return null;
  return (
    // aria-atomic: Bei „Alle abrufen“ kommt je Bank eine Meldung dazu, vorgelesen wird nur die neue
    <div role="status" aria-atomic="false">
      <ul className="upload-messages">
        {meldungen.map((m, i) => (
          <li key={i} className={`banner banner-${m.tone}`}>
            {m.text}
          </li>
        ))}
      </ul>
    </div>
  );
}
