import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

/* Übernahme einer fremden Rechnung zurücknehmen (#3969): Hinweise der Rückfrage, Knopf und Kopf der Seite */

const leer = vi.hoisted(() => () => null);
vi.mock("@tanstack/react-router", () => ({
  useRouter: leer,
  Link: ({ children, to, params }: { children: ReactNode; to: string; params?: { quartal?: string; id?: string } }) =>
    createElement("a", { href: to.replace("$quartal", params?.quartal ?? "").replace("$id", params?.id ?? "") }, children),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: leer }));
vi.mock("../../../server/functions/fremdrechnung-ruecknahme.ts", () => ({ getRuecknahmeFolgen: leer, withdrawForeignInvoiceFn: leer }));

const { ruecknahmeHinweise, wirkungAlsFakten, UebernahmeZuruecknehmen, UebernahmeZurueckgenommen } = await import("./-uebernahme-zuruecknehmen.tsx");

const juni = { year: 2026, month: 6, umsatzsteuer: -1_900, vorsteuer: 0 };
const quartal3 = { year: 2026, month: 43 };
const invoice = { id: "a1", number: "EX-17", documentType: "rechnung", gross: 11_900, buyer: { name: "Falsch GmbH" } };
const detail = (uebernahme: object | null) => ({ invoice, uebernahme, dunnings: [] }) as never;

describe("Hinweise vor der Rücknahme", () => {
  it("sagt ohne abgegebene Meldung und ohne Mahnung nichts", () => {
    expect(ruecknahmeHinweise({ voranmeldungen: [], zm: [] }, false)).toEqual([]);
  });
  it("nennt bei der Voranmeldung, wann sie wieder stimmt und wann nicht", () => {
    const [text, ...rest] = ruecknahmeHinweise({ voranmeldungen: [juni], zm: [] }, false);
    expect(rest).toEqual([]);
    expect(text).toContain("Juni 2026");
    expect(text).toContain("War nur der Kunde falsch");
    expect(text).toContain(
      "prüfe sie nach der neuen Übernahme: Zu wenig gemeldete Steuer musst du dann unverzüglich berichtigen (§ 153 Abs. 1 AO), zu viel gemeldete kannst du",
    );
  });
  it("zeigt je abgegebener Voranmeldung, wie sich die Steuer ändert", () => {
    const zeilen = wirkungAlsFakten([juni, { ...juni, month: 7, umsatzsteuer: 0 }]);
    expect(zeilen.map((z) => z.label)).toEqual(["Voranmeldung Juni 2026", "Voranmeldung Juli 2026"]);
    expect(zeilen[0]!.value).toMatch(/19,00.*Umsatzsteuer/);
    expect(zeilen[1]!.value).toBe("Steuer unverändert");
  });
  it("spricht bei mehreren Zeiträumen in der Mehrzahl", () => {
    const texte = ruecknahmeHinweise({ voranmeldungen: [juni, { ...juni, month: 7 }], zm: [quartal3, { year: 2026, month: 44 }] }, false);
    expect(texte[0]).toMatch(/^Die abgegebenen Zusammenfassenden Meldungen .* nennen/);
    expect(texte[1]).toMatch(/^Die Voranmeldungen .* sind schon abgegeben/);
  });
  it("nennt die ZM zuerst, samt Frist, und die Mahnung zuletzt", () => {
    const texte = ruecknahmeHinweise({ voranmeldungen: [juni], zm: [quartal3] }, true);
    expect(texte).toHaveLength(3);
    expect(texte[0]).toMatch(/Zusammenfassende Meldung.*2026.*innerhalb eines Monats/);
    expect(texte[2]).toContain("Mahnung");
  });
});

describe("Knopf unter „Korrigieren“", () => {
  const knopf = (uebernahme: object | null) =>
    renderToStaticMarkup(createElement(UebernahmeZuruecknehmen, { data: detail(uebernahme), action: { busy: false, run: leer } as never }));
  it("fehlt an eigenen und an zurückgenommenen Rechnungen", () => {
    expect(knopf(null)).toBe("");
    expect(knopf({ zurueckgenommen: { am: new Date(), grund: "", wartet: true, zm: [] }, problem: null })).toBe("");
  });
  it("ist gesperrt, solange etwas dagegen spricht, und sagt warum", () => {
    const html = knopf({ zurueckgenommen: null, problem: "Der Rechnung ist eine Zahlung zugeordnet." });
    expect(html).toMatch(/<button[^>]*disabled/);
    expect(html).toContain("Der Rechnung ist eine Zahlung zugeordnet.");
    expect(knopf({ zurueckgenommen: null, problem: null })).not.toMatch(/<button[^>]*disabled=""[^>]*>Übernahme/);
  });
});

describe("Kopf der zurückgenommenen Rechnung", () => {
  const kopf = (stand: object, inhaber = true) =>
    renderToStaticMarkup(
      createElement(UebernahmeZurueckgenommen, {
        data: detail({ zurueckgenommen: { am: new Date("2026-10-06T10:00:00Z"), grund: "", wartet: false, neu: null, zm: [], ...stand }, problem: null }),
        inhaber,
      }),
    );
  it("nennt Tag und Grund und wo die Datei wartet", () => {
    const html = kopf({ grund: "falscher Kunde", wartet: true });
    expect(html).toContain("zurückgenommen am 06.10.2026 (falscher Kunde).");
    expect(html).toContain("wartet wieder unter „Zu übernehmen“");
  });
  it("führt nach der neuen Übernahme zur neuen Rechnung, statt weiter zum Übernehmen aufzufordern", () => {
    const html = kopf({ neu: { id: "b2", number: "EX-17" } });
    expect(html).toContain('Neu übernommen als <a href="/rechnungen/b2">Rechnung EX-17</a>');
    expect(html).not.toContain("Neu übernehmen");
  });
  it("zeigt der Steuerberatung keinen Weg, den nur der Inhaber gehen kann", () => {
    expect(kopf({ wartet: true }, false)).not.toContain("Zu übernehmen");
  });
  it("führt zur ZM, solange sie den alten Kunden nennt", () => {
    expect(kopf({ zm: [quartal3] })).toContain('href="/umsatzsteuer/zm/2026-Q3"');
    expect(kopf({})).not.toContain("Zusammenfassende");
    expect(kopf({ zm: [quartal3] }, false)).not.toContain("href");
  });
});
