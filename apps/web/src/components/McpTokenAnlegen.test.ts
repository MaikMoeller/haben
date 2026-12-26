import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";

vi.mock("../server/db/index.ts", async () => ({ db: {}, schema: await import("../server/db/schema.ts") }));

import { hasScope, QUELLEN_RECHTE, TOKEN_SCOPES, type TokenScope } from "../server/modules/mcp/index.ts";
import {
  alleAbgebildetenScopes,
  bereichStufe,
  ERWEITERTE_RECHTE,
  erweiterteKurzstatus,
  kurzLabelFuerScope,
  rechteZeile,
  leseHinweis,
  MCP_BEREICH,
  QUELLEN_SCOPES,
  rechteZaehlerText,
  REST_BEREICHE,
  setzeBereichStufe,
  setzeScope,
} from "./mcp-token-rechte.ts";
import { TokenAnlegen } from "./McpTokenAnlegen.tsx";

/** Kurzstatus des zugeklappten Abschnitts „Weitere Rechte“ ohne aktives Recht */
const UEBERSICHT = "Bankabruf, Festschreiben, Mahnen, Vorlagen, Bank-Import, Webhooks und mehr";

describe("McpTokenAnlegen: Rechte nach Bereichen (#3585)", () => {
  test("jeder Scope aus TOKEN_SCOPES ist genau einmal in der Oberfläche abgebildet", () => {
    const abgebildet = alleAbgebildetenScopes();
    const eindeutig = new Set(abgebildet);

    const fehlend = TOKEN_SCOPES.filter((scope) => !eindeutig.has(scope));
    const doppelt = abgebildet.filter((scope, index) => abgebildet.indexOf(scope) !== index);
    const unbekannt = abgebildet.filter((scope) => !TOKEN_SCOPES.includes(scope));

    expect(fehlend).toEqual([]);
    expect(doppelt).toEqual([]);
    expect(unbekannt).toEqual([]);
    expect(abgebildet).toHaveLength(TOKEN_SCOPES.length);
  });

  test("die Rechte der Quelle in der Oberfläche sind dieselben wie auf dem Server (#3562)", () => {
    expect([...QUELLEN_SCOPES].sort()).toEqual([...QUELLEN_RECHTE].sort());
  });

  test("Matrix-Mapping schaltet MCP und REST-Stufen je Bereich ohne doppelte Lese-/Schreibrechte", () => {
    const kontakte = REST_BEREICHE.find((bereich) => bereich.id === "kontakte")!;
    const belege = REST_BEREICHE.find((bereich) => bereich.id === "belege")!;

    const standard = new Set<TokenScope>(["haben:lesen"]);
    expect(bereichStufe(standard, MCP_BEREICH)).toBe("haben:lesen");
    expect(bereichStufe(standard, kontakte)).toBe("aus");

    const ohneMcp = setzeBereichStufe(standard, MCP_BEREICH, "aus");
    expect(bereichStufe(ohneMcp, MCP_BEREICH)).toBe("aus");
    expect(ohneMcp.size).toBe(0);

    // „Entwürfe“ ersetzt das Lesen, das es einschließt (#3885)
    const entwuerfe = setzeBereichStufe(standard, MCP_BEREICH, "haben:entwuerfe");
    expect([...entwuerfe]).toEqual(["haben:entwuerfe"]);
    expect(hasScope([...entwuerfe], "haben:lesen")).toBe(true);
    // Eine OAuth-Verbindung speichert beide Rechte; die Zeile nennt das Lesen nicht doppelt
    expect(rechteZeile(["haben:lesen"])).toBe("KI-Assistent (MCP): Lesen");
    expect(rechteZeile(["haben:lesen", "haben:entwuerfe"])).toBe("KI-Assistent (MCP): Entwürfe");
    // Der Bankabruf schließt es ein, sein Name sagt das aber nicht (#3886)
    expect(rechteZeile(["haben:lesen", "haben:bankabruf"])).toBe("KI-Assistent (MCP): Lesen, Bankabruf");
    expect(rechteZeile(["haben:bankabruf"])).toBe("KI-Assistent (MCP): Lesen, Bankabruf");
    expect(rechteZeile(["haben:lesen", "haben:entwuerfe", "haben:bankabruf"])).toBe("KI-Assistent (MCP): Entwürfe, Bankabruf");
    expect(rechteZeile(["belege:lesen", "haben:bankabruf"])).toBe("KI-Assistent (MCP): Lesen, Bankabruf · Belege: Lesen");
    expect(rechteZeile(["haben:lesen", "rechnungen:lesen"])).toBe("KI-Assistent (MCP): Lesen · Rechnungen: Lesen");

    const lesen = setzeBereichStufe(standard, kontakte, "kontakte:lesen");
    expect(bereichStufe(lesen, kontakte)).toBe("kontakte:lesen");
    expect([...lesen]).toEqual(["haben:lesen", "kontakte:lesen"]);

    const schreiben = setzeBereichStufe(lesen, kontakte, "kontakte:schreiben");
    expect(bereichStufe(schreiben, kontakte)).toBe("kontakte:schreiben");
    expect(schreiben.has("kontakte:lesen")).toBe(false);
    expect(schreiben.has("kontakte:schreiben")).toBe(true);

    const mitBelegen = setzeBereichStufe(schreiben, belege, "belege:anlegen");
    const ohneKontakte = setzeBereichStufe(mitBelegen, kontakte, "aus");
    expect(bereichStufe(ohneKontakte, kontakte)).toBe("aus");
    expect(bereichStufe(ohneKontakte, belege)).toBe("belege:anlegen");
  });

  test("die Matrix zeigt das Lesen, das ein Recht unter „Weitere Rechte“ einschließt, und nennt es", () => {
    const belege = REST_BEREICHE.find((bereich) => bereich.id === "belege")!;
    for (const scope of ["belege:dateien", "belege:bearbeiten", "belege:buchen"] as const) {
      const nur = new Set<TokenScope>([scope]);
      expect(bereichStufe(nur, belege)).toBe("belege:lesen");
      expect(leseHinweis(nur, belege)).toContain(ERWEITERTE_RECHTE.find((recht) => recht.scope === scope)!.label);
      // „Aus“ entzieht es nicht, solange das Recht gewählt ist; ohne den Haken schon
      expect(bereichStufe(setzeBereichStufe(nur, belege, "aus"), belege)).toBe("belege:lesen");
      expect(bereichStufe(setzeScope(nur, scope, false), belege)).toBe("aus");
    }
    // „Hochladen“ bleibt unabhängig wählbar und fällt beim Wechsel auf „Aus“ auf das eingeschlossene Lesen zurück
    const hochladen = setzeBereichStufe(new Set<TokenScope>(["belege:buchen"]), belege, "belege:anlegen");
    expect([...hochladen].sort()).toEqual(["belege:anlegen", "belege:buchen"]);
    expect(bereichStufe(hochladen, belege)).toBe("belege:anlegen");
    const danach = setzeBereichStufe(hochladen, belege, "aus");
    expect([...danach]).toEqual(["belege:buchen"]);
    expect(bereichStufe(danach, belege)).toBe("belege:lesen");
    expect(leseHinweis(new Set<TokenScope>(["belege:lesen"]), belege)).toBeNull();
  });

  test("der Hinweis zählt ein, zwei und drei einschließende Rechte richtig auf (#3872)", () => {
    const belege = REST_BEREICHE.find((bereich) => bereich.id === "belege")!;
    const hinweis = (...scopes: TokenScope[]) => leseHinweis(new Set(scopes), belege);
    expect(hinweis("belege:dateien")).toBe(
      "„Belege herunterladen“ schließt das Lesen unter „Belege“ ein. Zum Entziehen den Haken unter „Weitere Rechte“ entfernen.",
    );
    expect(hinweis("belege:dateien", "belege:buchen")).toBe(
      "„Belege herunterladen“ und „Belege buchen“ schließen das Lesen unter „Belege“ ein. Zum Entziehen beide Haken unter „Weitere Rechte“ entfernen.",
    );
    expect(hinweis("belege:dateien", "belege:bearbeiten", "belege:buchen")).toBe(
      "„Belege herunterladen“, „Belege ändern“ und „Belege buchen“ schließen das Lesen unter „Belege“ ein. Zum Entziehen alle 3 Haken unter „Weitere Rechte“ entfernen.",
    );
  });

  test("das eingeschlossene Lesen in der Oberfläche ist dasselbe wie auf dem Server (hasScope)", () => {
    for (const recht of ERWEITERTE_RECHTE) {
      for (const bereich of [MCP_BEREICH, ...REST_BEREICHE]) {
        const lesen = bereich.stufen[1]!.value as TokenScope;
        expect(bereichStufe(new Set([recht.scope]), bereich), `${recht.scope} und ${lesen}`).toBe(hasScope([recht.scope], lesen) ? lesen : "aus");
      }
    }
  });

  test("wer dem Hinweis folgt, entzieht das Lesen ganz, mit jeder Auswahl in der Matrix und jeder Kombination der Haken", () => {
    const einschliessend = ERWEITERTE_RECHTE.filter((recht) => recht.liest);
    expect(einschliessend.map((recht) => recht.scope).sort()).toEqual([
      "belege:bearbeiten",
      "belege:buchen",
      "belege:dateien",
      "haben:bankabruf",
      "lieferscheine:festschreiben",
      "rechnungen:festschreiben",
      "rechnungen:mahnen",
    ]);
    for (const bereich of [MCP_BEREICH, ...REST_BEREICHE]) {
      const lesen = bereich.stufen[1]!.value as TokenScope;
      const haken = einschliessend.filter((recht) => recht.liest === lesen).map((recht) => recht.scope);
      for (const stufe of bereich.stufen) {
        for (let maske = 1; maske < 2 ** haken.length; maske++) {
          const gewaehlt = haken.filter((_, index) => maske & (2 ** index));
          const fall = `${bereich.label} ${stufe.name}, ${gewaehlt.join(" und ")}`;
          let rechte = setzeBereichStufe(new Set<TokenScope>(gewaehlt), bereich, stufe.value);
          const hinweis = leseHinweis(rechte, bereich)!;
          // Wörtlich folgen: jeden genannten Haken entfernen und nur dann auf „Aus“ stellen, wenn der Hinweis es verlangt
          for (const recht of ERWEITERTE_RECHTE) if (hinweis.includes(`„${recht.label}“`)) rechte = setzeScope(rechte, recht.scope, false);
          // Die eigene Auswahl in der Matrix bleibt ohne die Haken stehen
          expect(bereichStufe(rechte, bereich), fall).toBe(stufe.value);
          expect(hinweis.includes(`„${bereich.label}“ auf „Aus“`), fall).toBe(stufe.value !== "aus");
          if (hinweis.includes("auf „Aus“")) rechte = setzeBereichStufe(rechte, bereich, "aus");
          expect(hasScope([...rechte], lesen), fall).toBe(false);
          expect(leseHinweis(rechte, bereich), fall).toBeNull();
        }
      }
    }
  });

  test("Kurzstatus im Abschnitt „Weitere Rechte“ nennt Inhalte bzw. aktive Rechte", () => {
    expect(erweiterteKurzstatus(new Set())).toBe(UEBERSICHT);
    expect(erweiterteKurzstatus(new Set(["haben:lesen", "kontakte:lesen"]))).toBe(UEBERSICHT);
    expect(erweiterteKurzstatus(new Set(["rechnungen:festschreiben"]))).toBe("1 aktiv: Festschreiben");
    expect(erweiterteKurzstatus(new Set(["rechnungen:festschreiben", "webhooks:verwalten"]))).toBe("2 aktiv: Festschreiben, Webhooks");
    expect(erweiterteKurzstatus(new Set(["belege:bearbeiten", "belege:buchen"]))).toBe("2 aktiv: Belege ändern, Belege buchen");
  });

  test("setzeScope, Zählertext und kompakte Anzeige für TokenZeile", () => {
    const mit = setzeScope(new Set(["haben:lesen"]), "webhooks:verwalten", true);
    expect(mit.has("webhooks:verwalten")).toBe(true);
    const ohne = setzeScope(mit, "haben:lesen", false);
    expect(ohne.has("haben:lesen")).toBe(false);

    expect(rechteZaehlerText(0)).toBe("0 Rechte gewählt");
    expect(rechteZaehlerText(1)).toBe("1 Recht gewählt");
    expect(rechteZaehlerText(3)).toBe("3 Rechte gewählt");

    for (const scope of TOKEN_SCOPES) {
      const label = kurzLabelFuerScope(scope);
      expect(label).not.toMatch(/^API:/);
      expect(label).not.toBe(scope);
    }
    expect(kurzLabelFuerScope("unbekannt:scope")).toBe("unbekannt:scope");
    expect(kurzLabelFuerScope("belege:buchen")).toBe("Belege: Buchen");
  });

  test("rendert ohne natives <select> und ohne Vorlage, mit MCP-Segmented, REST-API und Weitere Rechte", () => {
    const html = renderToStaticMarkup(createElement(TokenAnlegen, { quellen: ["testshop"], busy: false, onCreate: async () => true }));
    expect(html).not.toContain("<select");
    expect(html).not.toContain('name="vorlage"');
    expect(html).toContain("KI-Assistent (MCP)");
    expect(html).toContain("REST-API");
    expect(html).toContain("Weitere Rechte");
    expect(html).toContain(UEBERSICHT);
    expect(html).toContain("1 Recht gewählt");
    expect(html).toContain("Token anlegen");
  });

  test("hält je Bereich der Matrix eine leere Live-Region für die Folge eines Hakens unter „Weitere Rechte“ bereit", () => {
    const html = renderToStaticMarkup(createElement(TokenAnlegen, { quellen: [], busy: false, onCreate: async () => true }));
    expect(html.match(/<div class="field-hint" id="[^"]+" aria-live="polite"><\/div>/g)).toHaveLength([MCP_BEREICH, ...REST_BEREICHE].length);
  });

  test("sperrt rechnungen:festschreiben ohne externe Quellen und gibt es mit Quellen frei", () => {
    const ohneQuellen = renderToStaticMarkup(createElement(TokenAnlegen, { quellen: [], busy: false, onCreate: async () => true }));
    expect(ohneQuellen).toMatch(
      /<div class="checkbox-hinted" data-gesperrt=""><label class="checkbox"><input type="checkbox" disabled=""[^>]*\/><span>Entwürfe festschreiben/,
    );
    expect(ohneQuellen).toContain("Erst wählbar, wenn ein Dienst Entwürfe mit externer Referenz angelegt hat.");

    const mitQuellen = renderToStaticMarkup(createElement(TokenAnlegen, { quellen: ["testshop"], busy: false, onCreate: async () => true }));
    expect(mitQuellen).toMatch(/<div class="checkbox-hinted"><label class="checkbox"><input type="checkbox"[^>]*\/><span>Entwürfe festschreiben/);
    expect(mitQuellen).not.toMatch(/<input type="checkbox" disabled=""[^>]*\/><span>Entwürfe festschreiben/);
    expect(mitQuellen).not.toContain("Erst wählbar, wenn ein Dienst Entwürfe mit externer Referenz angelegt hat.");
  });

  test("sperrt rechnungen:mahnen wie das Festschreiben ohne externe Quellen (#3562)", () => {
    const ohneQuellen = renderToStaticMarkup(createElement(TokenAnlegen, { quellen: [], busy: false, onCreate: async () => true }));
    expect(ohneQuellen).toMatch(/<input type="checkbox" disabled=""[^>]*\/><span>Rechnungen mahnen/);
    const mitQuellen = renderToStaticMarkup(createElement(TokenAnlegen, { quellen: ["testshop"], busy: false, onCreate: async () => true }));
    expect(mitQuellen).not.toMatch(/<input type="checkbox" disabled=""[^>]*\/><span>Rechnungen mahnen/);
  });
});
