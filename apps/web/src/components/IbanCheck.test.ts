import type { IbanAbgleich, KontaktBankverbindung } from "@haben/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-router", () => ({ useRouter: () => ({}) }));
vi.mock("@tanstack/react-start", async (original) => ({ ...(await original<object>()), useServerFn: (fn: unknown) => fn }));
import { IbanCheck } from "./IbanCheck.tsx";

const HAUSBANK = "DE75512108001245126199";
const ZWEITE = "DE02120300000000202051";
const FREMD = "DE44500105175407324931";

const bank = (iban: string, extra: Partial<KontaktBankverbindung> = {}): KontaktBankverbindung => ({
  iban,
  bic: "",
  kontoinhaber: "",
  bezeichnung: "",
  bevorzugt: false,
  aktiv: true,
  ...extra,
});
const lieferant = {
  id: "kontakt",
  version: 1,
  name: "Netzwerk Hosting GmbH",
  bankverbindungen: [bank(HAUSBANK, { bezeichnung: "Hausbank", bevorzugt: true }), bank(ZWEITE, { bezeichnung: "Zweitkonto" })],
};
const html = (check: IbanAbgleich, extra: Partial<Parameters<typeof IbanCheck>[0]> = {}) =>
  renderToStaticMarkup(createElement(IbanCheck, { documentId: "beleg", check, lieferant, inhaber: true, booked: true, ...extra }));

const abweichend: IbanAbgleich = { art: "abweichend", kontaktIban: HAUSBANK, rechnungsIban: FREMD, entscheidung: null };
const neu: IbanAbgleich = { art: "ungeprueft", rechnungsIban: FREMD, entscheidung: null };

describe("IBAN der E-Rechnung am Beleg (#410, #915)", () => {
  it("bekannt: nennt die Bankverbindung mit ihrer Bezeichnung, ohne Prüfhinweis und ohne Knöpfe", () => {
    const seite = html({ art: "gleich", rechnungsIban: ZWEITE });
    expect(seite).toContain("im Kontakt bekannt");
    expect(seite).toContain("Zweitkonto");
    expect(seite).toContain("DE02 1203 0000 0000 2020 51");
    expect(seite).not.toMatch(/Bankverbindung prüfen|<button/);
  });

  it("bekannt, aber am Beleg dagegen entschieden: sagt, wohin er stattdessen geht", () => {
    const entscheidung = { kontaktIban: HAUSBANK, rechnungsIban: ZWEITE, wahl: "kontakt" as const, am: new Date("2026-09-02T08:00:00Z"), von: "Max Muster" };
    const seite = (entfallen: boolean) => html({ art: "gleich", rechnungsIban: ZWEITE, dagegen: { iban: HAUSBANK, entscheidung, entfallen } });
    expect(seite(false)).toMatch(/Dieser Beleg geht trotzdem an.*DE75 5121 0800 1245 1261 99.*Entschieden von Max Muster/);
    expect(seite(false)).not.toContain("nicht mehr gilt");
    expect(seite(true)).toContain("weil die am Beleg gewählte nicht mehr gilt");
  });

  it("abweichend: stellt der IBAN der Rechnung alle bekannten des Kontakts gegenüber", () => {
    const seite = html(abweichend);
    expect(seite).toContain("Bankverbindung prüfen");
    for (const iban of ["DE44 5001 0517 5407 3249 31", "DE75 5121 0800 1245 1261 99", "DE02 1203 0000 0000 2020 51"]) expect(seite).toContain(iban);
    expect(seite).toContain("Hausbank, bevorzugt");
    expect(seite).toContain("Im Kontakt speichern");
  });

  it("abweichend: eine deaktivierte zählt nicht als bekannt, der Hinweis sagt es", () => {
    const seite = html(abweichend, { lieferant: { ...lieferant, bankverbindungen: [lieferant.bankverbindungen[0]!, bank(FREMD, { aktiv: false })] } });
    expect(seite).toContain("im Kontakt des Lieferanten deaktiviert");
    expect(seite.match(/DE44 5001/g)).toHaveLength(1);
  });

  it("neu: bestätigen nur für diesen Beleg oder im Kontakt speichern", () => {
    const seite = html(neu, { lieferant: { ...lieferant, bankverbindungen: [] } });
    expect(seite).toContain("noch nicht bestätigt");
    expect(seite).toContain("Nur für diesen Beleg übernehmen");
    expect(seite).toContain("Im Kontakt speichern");
  });

  it("vor dem Buchen lässt sich nur im Kontakt speichern, für andere als den Inhaber nichts", () => {
    expect(html(abweichend, { booked: false }).match(/<button/g)).toHaveLength(1);
    expect(html(neu, { booked: false }).match(/<button/g)).toHaveLength(1);
    expect(html(abweichend, { inhaber: false })).not.toContain("<button");
    expect(html(neu, { inhaber: false })).not.toContain("<button");
  });

  it("im Kontakt deaktiviert: keine Freigabe nur für den Beleg, nur „Im Kontakt speichern“ macht sie wieder gültig", () => {
    const aus = bank(FREMD, { aktiv: false });
    for (const [check, bankverbindungen] of [
      [abweichend, [lieferant.bankverbindungen[0]!, aus]],
      [neu, [aus]],
    ] as const) {
      const seite = html(check, { lieferant: { ...lieferant, bankverbindungen: [...bankverbindungen] } });
      expect(seite).toContain("deaktiviert");
      expect(seite).toContain("Im Kontakt speichern");
      expect(seite).not.toMatch(/nur für diesen Beleg(?: übernehmen)?<\/button>/i);
    }
  });

  it("ohne Kontakt oder mit einer Kontonummer, die keine IBAN ist, gibt es nichts zu speichern", () => {
    expect(html(neu, { lieferant: null })).not.toContain("Im Kontakt speichern");
    expect(html({ ...neu, rechnungsIban: "1234567890" })).not.toContain("Im Kontakt speichern");
  });
});
