import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-router", () => ({
  useRouter: () => ({}),
  Link: ({ children, to, params }: { children: ReactNode; to: string; params?: { id: string } }) =>
    createElement("a", { href: params ? to.replace("$id", params.id) : to }, children),
}));
vi.mock("@tanstack/react-start", async (original) => ({ ...(await original<object>()), useServerFn: (fn: unknown) => fn }));
import { BelegGirocode } from "./-beleg-girocode.tsx";

type Code = Parameters<typeof BelegGirocode>[0]["code"];

const svg = (n: number) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n} ${n}"><path d="M0 0h1v1h-1z"/></svg>`;
const ohne = { amount: 21_563, remittance: "RE-2026/0815", svg: svg(1), skonto: null };
const mit = {
  amount: 21_132,
  remittance: "RE-2026/0815 abzgl. 2,00 Prozent Skonto 4,31 EUR",
  svg: svg(2),
  skonto: { percent: 200, amount: 431, until: "2026-09-22" },
};
const code = (varianten: Code["varianten"], extra: Partial<Code> = {}): Code => ({
  open: 21_563,
  name: "Netzwerk Hosting GmbH",
  iban: "DE02120300000000202051",
  problem: null,
  warning: null,
  problemImKontakt: false,
  problemAmKonto: false,
  varianten,
  bankverbindungen: [],
  ...extra,
});
const render = (c: Code, contactId: string | null = null) =>
  renderToStaticMarkup(createElement(BelegGirocode, { code: c, documentId: "beleg", contactId, rechnungsIban: null }));

describe("Zum Überweisen am Beleg (#1967)", () => {
  it("zeigt den Code über den offenen Betrag mit den Angaben zum Gegenlesen", () => {
    const html = render(code([ohne]));
    expect(html).toContain('<h2 id="beleg-girocode">Zum Überweisen</h2><span class="form-section-kurz">215,63');
    expect(html).toContain(`src="data:image/svg+xml;charset=utf-8,${encodeURIComponent(ohne.svg)}"`);
    expect(html).toContain("DE02 1203 0000 0000 2020 51");
    expect(html).toContain("RE-2026/0815");
    // Ohne Skonto keine Auswahl
    expect(html).not.toContain('type="radio"');
  });

  it("läuft ein Skonto, wählt man zwischen offenem Betrag und Abzug mit Frist; vorgewählt ist der offene Betrag", () => {
    const html = render(code([ohne, mit]));
    expect(html).toContain("Offener Betrag 215,63");
    expect(html).toMatch(/Mit 2\s%\sSkonto bis 22\.09\.2026: 211,32/);
    expect(html).toMatch(/<input type="radio" name="girocode-betrag" checked=""\/>Offener Betrag/);
    expect(html).toContain(encodeURIComponent(ohne.svg));
    expect(html).not.toContain(encodeURIComponent(mit.svg));
  });

  it("ohne Code steht der Grund, ohne Betrag in der Überschrift; der Link zum Kontakt nur, wenn der Kontakt das Problem behebt", () => {
    const ohneIban = code([], { iban: null, problem: "IBAN fehlt: im Kontakt des Lieferanten eintragen", problemImKontakt: true });
    const html = render(ohneIban, "c-1");
    expect(html).toContain("IBAN fehlt: im Kontakt des Lieferanten eintragen.");
    expect(html).toContain('<a href="/kontakte/c-1">Zum Kontakt</a>');
    expect(html).not.toContain("<img");
    expect(html).not.toContain("form-section-kurz");
    // Ohne Kontakt am Beleg kein Link
    expect(render(ohneIban)).not.toContain("<a ");
    // Offene IBAN-Entscheidung (#410), Fremdwährung: Der Kontakt hilft nicht, auch wenn noch keine IBAN gilt
    const entscheiden = code([], { iban: null, problem: "Die E-Rechnung nennt eine andere IBAN als der Kontakt: am Beleg entscheiden, welche gilt" });
    expect(render(entscheiden, "c-1")).not.toContain("Zum Kontakt");
    expect(render(code([], { iban: null, problem: "Rechnung in USD: SEPA überweist nur Euro" }), "c-1")).not.toContain("Zum Kontakt");
  });

  it("mit mehreren Bankverbindungen am Kontakt nennt er die Bezeichnung und bietet eine andere an (#915)", () => {
    const bankverbindung = { iban: "DE02120300000000202051", bic: "", kontoinhaber: "", bezeichnung: "Hausbank", bevorzugt: true, aktiv: true };
    const einzeln = render(code([ohne], { bankverbindungen: [bankverbindung] }));
    expect(einzeln).not.toContain("Hausbank");
    expect(einzeln).not.toContain("Andere Bankverbindung");
    const mehrere = render(
      code([ohne], { bankverbindungen: [bankverbindung, { ...bankverbindung, iban: "DE75512108001245126199", bezeichnung: "Zweitkonto", bevorzugt: false }] }),
    );
    expect(mehrere).toContain("Hausbank");
    expect(mehrere).toContain("Andere Bankverbindung");
  });

  it("sagt neben der IBAN, wenn am Beleg jemand entschieden hat oder die Wahl nicht mehr gilt (#915)", () => {
    const warning = "Die am Beleg gewählte Bankverbindung gilt nicht mehr, es gilt die bevorzugte des Kontakts";
    expect(render(code([ohne], { warning }))).toContain(`${warning}.`);
    expect(render(code([], { warning, problem: "IBAN liegt außerhalb des EWR" }))).toContain(`${warning}.`);
  });

  it("geht an die geltende IBAN keine SEPA-Überweisung, steht neben dem Grund die Auswahl einer anderen (#915)", () => {
    const tuerkei = { iban: "TR330006100519786457841326", bic: "", kontoinhaber: "", bezeichnung: "", bevorzugt: true, aktiv: true };
    const deutsch = { ...tuerkei, iban: "DE75512108001245126199", bezeichnung: "Zweitkonto", bevorzugt: false };
    const grund = {
      iban: tuerkei.iban,
      problemAmKonto: true,
      problem: `IBAN ${tuerkei.iban} liegt außerhalb des EWR: bitte direkt im Online-Banking überweisen`,
    };
    expect(render(code([], { ...grund, bankverbindungen: [tuerkei, deutsch] }))).toContain("Andere Bankverbindung");
    expect(render(code([], { ...grund, bankverbindungen: [tuerkei] }))).not.toContain("Andere Bankverbindung");
    // Fremdwährung: Eine andere Bankverbindung ändert daran nichts
    const usd = { iban: deutsch.iban, problem: "Rechnung in USD: SEPA überweist nur Euro", bankverbindungen: [deutsch, tuerkei] };
    expect(render(code([], usd))).not.toContain("Andere Bankverbindung");
    // Noch nicht entschieden, welche gilt: Das entscheidet der Hinweis oben auf der Seite
    expect(render(code([], { iban: null, problem: "am Beleg entscheiden", bankverbindungen: [tuerkei, deutsch] }))).not.toContain("Andere Bankverbindung");
  });
});
