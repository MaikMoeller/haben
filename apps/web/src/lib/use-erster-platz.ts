import { useEffect, useState, useSyncExternalStore } from "react";

/*
 * Sind „Ausgangsrechnung hochladen“ und „Zu übernehmen“ zugleich offen, heftet nur die Karte, die zuerst eine Datei zeigte,
 * sie neben ihr Formular (#3753); zwei Spalten mit PDF nebeneinander ließen für die Formulare keinen Platz.
 */
const reihe: symbol[] = [];
const horcher = new Set<() => void>();

const abonnieren = (melde: () => void) => {
  horcher.add(melde);
  return () => horcher.delete(melde);
};
const melden = () => {
  for (const melde of horcher) melde();
};

/** Solange `aktiv`, steht man an; true für den, der als Erster kam */
export function useErsterPlatz(aktiv: boolean): boolean {
  const [platz] = useState(() => Symbol("platz"));
  const erster = useSyncExternalStore(
    abonnieren,
    () => reihe[0],
    () => undefined,
  );
  useEffect(() => {
    if (!aktiv) return;
    reihe.push(platz);
    melden();
    return () => {
      reihe.splice(reihe.indexOf(platz), 1);
      melden();
    };
  }, [aktiv, platz]);
  return erster === platz;
}
