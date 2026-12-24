import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Kontokarte } from "../../lib/kontenkarten.ts";
import { dateiKonten, useImportAusAdresse } from "./-bank-datei-konto.tsx";

/*
 * „Datei importieren“ ohne gewähltes Konto (#3755): Konten mit eigenem Abruf stehen nicht zur Wahl; zeigt die Seite ein
 * solches, fragt „Umsätze importieren“ der Schnellsuche nach dem Konto, statt nur den Fokus zu setzen.
 */

const aus = vi.hoisted(() => ({ oeffnen: () => {} }));
vi.mock("../../lib/use-neu-aus-adresse.ts", () => ({
  useNeuAusAdresse: (oeffnen: () => void) => {
    aus.oeffnen = oeffnen;
  },
}));

const karte = (id: string, zugang: Kontokarte["zugang"] = null) => ({ id, name: id, zugang }) as Kontokarte;
const bank = karte("fints", { art: "fints", verbindungId: "v" });
const datei = karte("datei");
const karten = { karten: [bank, datei] } as Parameters<typeof useImportAusAdresse>[0]["karten"];

/** Nur der Hook, wie ihn die Bankseite ohne „Alle Konten“ aufruft */
function Seite({ gezeigt }: { gezeigt: Kontokarte }) {
  useImportAusAdresse({ karten, allAccounts: false }, gezeigt, () => {});
  return null;
}

/** Was die Aktion „Umsätze importieren“ fokussiert, wenn die Seite `gezeigt` zeigt */
function fokussiert(gezeigt: Kontokarte): string[] {
  const ids: string[] = [];
  vi.stubGlobal("document", {
    getElementById: (id: string) => {
      ids.push(id);
      return null;
    },
  });
  renderToStaticMarkup(createElement(Seite, { gezeigt }));
  aus.oeffnen();
  return ids;
}

describe("Datei importieren mit Kontowahl", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("bietet kein Konto mit eigenem Abruf an", () => {
    expect(dateiKonten([bank, datei]).map((k) => k.id)).toEqual(["datei"]);
  });

  it("fokussiert am Konto ohne Abruf seinen Import", () => {
    expect(fokussiert(datei)).toEqual(["bank-datei-import"]);
  });

  it("fragt an einem Konto mit eigenem Abruf nach dem Konto, statt zu fokussieren", () => {
    expect(fokussiert(bank)).toEqual([]);
  });
});
