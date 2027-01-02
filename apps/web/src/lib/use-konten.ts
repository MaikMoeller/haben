import type { Kontenrahmen, Rechtsform, WirtschaftsjahrEinstellung } from "@haben/core";
import { createContext, useContext } from "react";

export interface Konten {
  kontenrahmen: Kontenrahmen;
  rechtsform: Rechtsform;
  wirtschaftsjahr: WirtschaftsjahrEinstellung;
}

/**
 * Womit Auswahllisten ihre Kontonummern zeigen (#4566); `_app.tsx` setzt es. Ein Kontext statt des Routers, damit Komponenten
 * auch ohne ihn darstellbar bleiben (wie VertriebContext). null heißt ohne Nummern, etwa bei einer Anzahlung.
 */
export const KontenContext = createContext<Konten | null>(null);

export const useKonten = (): Konten | null => useContext(KontenContext);
