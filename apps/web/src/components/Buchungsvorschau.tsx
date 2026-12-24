import { formatEuro, type Cents } from "@haben/core";
import { useEffect, useRef, useState } from "react";
import type { VorschauZeile } from "../server/modules/buchhaltung/index.ts";
import { EinklappAbschnitt } from "./firma/EinklappAbschnitt.tsx";
import { ScrollTable } from "./ScrollTable.tsx";

/*
 * „So wird gebucht“ (#1975, #3743): zugeklappter Abschnitt eines Formulars. Aufgeklappt rechnet der Server aus dem Stand
 * des Formulars die Buchungen und rechnet nach jeder Änderung neu; gespeichert wird dabei nichts. Lässt sich so nicht
 * buchen, steht der Grund da.
 */

export interface VorschauBlock {
  schluessel: string;
  /** Überschrift der Buchung, etwa Buchungstext und Tag; null ohne */
  titel: string | null;
  zeilen: VorschauZeile[];
}

export type VorschauErgebnis = { kontenrahmen: string; buchungen: VorschauBlock[]; hinweis: string | null } | { problem: string };

/** Wartezeit nach einer Eingabe, bevor neu gerechnet wird */
const NACH_EINGABE_MS = 300;

export function SoWirdGebuchtAbschnitt({
  offen,
  onOffen,
  ebene,
  eingabe,
  rechne,
  vorab,
  ausfall,
}: {
  offen: boolean;
  onOffen: (offen: boolean) => void;
  ebene: 2 | 3;
  /** Der Stand des Formulars als Text, damit nur eine echte Änderung neu rechnen lässt */
  eingabe: string;
  rechne: (eingabe: string) => Promise<VorschauErgebnis>;
  /** Was statt einer Rechnung dasteht, weil das Formular selbst schon weiß, dass es keine gibt */
  vorab?: string | undefined;
  /** Meldung, wenn der Server nicht antwortet */
  ausfall: string;
}) {
  // Das Ergebnis mit der Eingabe, für die es gerechnet ist: Weicht sie ab, ist es veraltet
  const [stand, setStand] = useState<{ fuer: string; ergebnis: VorschauErgebnis } | null>(null);
  const [ausgefallen, setAusgefallen] = useState(false);
  const lauf = useRef(0);
  const rechner = useRef(rechne);
  rechner.current = rechne;

  useEffect(() => {
    if (!offen || vorab) return;
    const nummer = ++lauf.current;
    const warten = setTimeout(() => {
      rechner
        .current(eingabe)
        .then((ergebnis) => {
          // Eine spätere Eingabe hat schon neu gefragt oder der Abschnitt ist zu: deren Antwort gilt bzw. keine
          if (nummer !== lauf.current) return;
          setStand({ fuer: eingabe, ergebnis });
          setAusgefallen(false);
        })
        .catch(() => {
          if (nummer === lauf.current) setAusgefallen(true);
        });
    }, NACH_EINGABE_MS);
    return () => {
      clearTimeout(warten);
      // Eine Antwort, die nach einer neuen Eingabe oder nach dem Zuklappen kommt, schreibt nichts mehr
      lauf.current++;
    };
  }, [offen, vorab, eingabe]);

  const veraltet = !vorab && stand !== null && stand.fuer !== eingabe;
  const ergebnis = stand?.ergebnis ?? null;
  return (
    <EinklappAbschnitt id="so-wird-gebucht" titel="So wird gebucht" offen={offen} onOffen={onOffen} ebene={ebene}>
      <div className="so-wird-gebucht-inhalt" aria-busy={veraltet || undefined}>
        {vorab ? (
          <p>{vorab}</p>
        ) : ausgefallen ? (
          <p className="muted">{ausfall}</p>
        ) : ergebnis === null ? (
          <p className="muted">Wird gerechnet …</p>
        ) : "problem" in ergebnis ? (
          <p className={veraltet ? "veraltet" : undefined}>{ergebnis.problem}</p>
        ) : (
          <div className={veraltet ? "stack veraltet" : "stack"}>
            {ergebnis.buchungen.map((b) => (
              <Buchungszeilen key={b.schluessel} buchung={b} ebene={ebene === 2 ? "h3" : "h4"} />
            ))}
            {ergebnis.hinweis && <p className="small muted">{ergebnis.hinweis}</p>}
          </div>
        )}
      </div>
      {/* Kurz angesagt, nicht jede Zelle der Tabelle: nur wenn sich Grund oder Zahl der Zeilen ändert (WCAG 4.1.3) */}
      <span className="visually-hidden" role="status">
        {offen ? ansage(vorab, ausgefallen, ergebnis) : ""}
      </span>
    </EinklappAbschnitt>
  );
}

function ansage(vorab: string | undefined, ausgefallen: boolean, ergebnis: VorschauErgebnis | null): string {
  if (vorab) return vorab;
  if (ausgefallen || ergebnis === null) return "";
  if ("problem" in ergebnis) return ergebnis.problem;
  const zeilen = ergebnis.buchungen.reduce((n, b) => n + b.zeilen.length, 0);
  return `${ergebnis.kontenrahmen}, ${zeilen} ${zeilen === 1 ? "Zeile" : "Zeilen"}`;
}

function Buchungszeilen({ buchung: { schluessel, titel, zeilen }, ebene: Titel }: { buchung: VorschauBlock; ebene: "h3" | "h4" }) {
  const summe = (seite: "debit" | "credit"): Cents => zeilen.reduce((s, z) => s + z[seite], 0);
  const betrag = (cents: Cents) => (cents === 0 ? "" : formatEuro(cents));
  const titelId = `so-wird-gebucht-${schluessel}`;
  return (
    <div>
      {titel && (
        <Titel id={titelId} className="buchungszeilen-titel">
          {titel}
        </Titel>
      )}
      <ScrollTable className="buchungszeilen" aria-labelledby={titel ? titelId : "so-wird-gebucht"}>
        <thead>
          <tr>
            <th scope="col">Konto</th>
            <th scope="col">Bezeichnung</th>
            <th scope="col" className="num">
              Soll
            </th>
            <th scope="col" className="num">
              Haben
            </th>
          </tr>
        </thead>
        <tbody>
          {zeilen.map((z, i) => (
            <tr key={`${z.account}-${i}`}>
              <td>{z.account}</td>
              <td>{z.name}</td>
              <td className="num">{betrag(z.debit)}</td>
              <td className="num">{betrag(z.credit)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row" colSpan={2}>
              Summe
            </th>
            <td className="num">{formatEuro(summe("debit"))}</td>
            <td className="num">{formatEuro(summe("credit"))}</td>
          </tr>
        </tfoot>
      </ScrollTable>
    </div>
  );
}
