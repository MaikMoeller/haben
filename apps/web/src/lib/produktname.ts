import { createIsomorphicFn } from "@tanstack/react-start";
import { betreiberVerzeichnis, type Marke } from "../server/betreiber-verzeichnis.ts";

// Nur die öffentlichen Werte kommen als HTML-Attribut mit. Auch beim Seitenwechsel braucht der Browser keine Anfrage.
export function marke(): Marke {
  return createIsomorphicFn()
    .server(() => betreiberVerzeichnis().marke)
    .client((): Marke => JSON.parse(document.documentElement.dataset.marke ?? "{}"))();
}

export function produktname(): string {
  return marke().produktname ?? "Haben";
}
