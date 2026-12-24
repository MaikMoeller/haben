import { createElement, type ComponentType, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ data: {} as Record<string, unknown>, aufrufe: [] as unknown[], fehler: {} as Record<string, string | null> }));

// Die Seite heißt Server Functions über useServerFn und zieht Kontakte für die Lieferantensuche nach
vi.mock("../../../server/functions/dauerbelege.ts", () => ({
  getDauerbelegForm: (aufruf: unknown) => {
    state.aufrufe.push(aufruf);
    return Promise.resolve(state.data);
  },
  pruefeVorlagegrundlagen: {},
  saveDauerbeleg: {},
}));
vi.mock("../../../server/functions/contacts.ts", () => ({ getContactDetail: vi.fn(), saveContact: vi.fn() }));
vi.mock("../../../server/functions/company.ts", () => ({ getKontaktVorgaben: vi.fn() }));
vi.mock("../../../server/functions/bankverbindungen.ts", () => ({ getBankverbindungAuswahl: vi.fn() }));
vi.mock("../../../server/functions/markenprofile.ts", () => ({ getMarkenprofilAuswahl: vi.fn() }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: () => async () => ({ id: "vorlage-1" }) }));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: unknown) => ({ options, useLoaderData: () => state.data, useRouteContext: () => ({ rechtsform: "gmbh" }) }),
  Link: ({ children, to, params, ...rest }: { children?: ReactNode; to: string; params?: { id?: string } }) =>
    createElement("a", { href: to.replace("$id", params?.id ?? ""), ...rest }, children),
  useNavigate: () => async () => {},
  useRouter: () => ({ invalidate: async () => {} }),
}));

// Die Fehler je Feld, wie das Formular sie beim Speichern prüft
vi.mock("../../../lib/use-submit-check.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../../lib/use-submit-check.ts")>();
  const useSubmitCheck: typeof original.useSubmitCheck = (fehler, ...rest) => {
    state.fehler = fehler as Record<string, string | null>;
    return original.useSubmitCheck(fehler, ...rest);
  };
  return { ...original, useSubmitCheck };
});

import { Route } from "./neu.tsx";

/*
 * „Als Vorlage anlegen“ (#3298): Die Route bekommt `?beleg=<id>`, der Loader holt die Vorbelegung aus dem Beleg. Eine
 * ungültige oder unpassende id darf die Seite nicht scheitern lassen — dann steht das leere Formular da.
 */
describe("Dauerbeleg-Formular aus einem Beleg vorbelegen (#3298)", () => {
  const optionen = Route.options as unknown as {
    validateSearch: { parse: (wert: unknown) => unknown };
    loaderDeps: (ctx: { search: { beleg?: string } }) => { beleg: string | null };
    loader: (ctx: { deps: { beleg: string | null } }) => Promise<unknown>;
    component: ComponentType;
  };
  const belegId = "0b1c2d3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e";

  function angaben(vorlage: unknown = null) {
    return {
      suppliers: [],
      categories: [{ value: "sonstiges", label: "Sonstiges" }],
      kostenstellen: [],
      kleinunternehmer: false,
      today: "2026-12-16",
      vorlage,
    };
  }

  function vorbelegung() {
    return {
      belegId,
      datei: { href: `/api/beleg/${belegId}?download`, name: "abschlagsplan.pdf", groesse: "2 KB" },
      hinweis: null as string | null,
      initial: {
        name: "Abschlag Nordlicht Energie",
        supplierName: "Nordlicht Energie",
        supplierUstId: "DE 111 222 333",
        supplierContactId: null,
        reference: "",
        payment: "bank",
        amounts: [{ taxRate: 1900, net: 12100, tax: 2299, category: "sonstiges", description: "Abschlag Strom" }],
        taxShown: true,
        kleinbetrag: false,
        note: "",
        recurrence: "P1M",
        nextDate: "2027-01-01",
        anchorDay: 1,
        startDate: "2027-01-01",
        endDate: null,
        dueDays: 0,
      },
    };
  }

  const rendern = () => renderToStaticMarkup(createElement(optionen.component));

  beforeEach(() => {
    state.data = angaben();
    state.aufrufe = [];
  });

  it("nimmt ?beleg=<id> an und scheitert nicht an ungültigen Werten", () => {
    expect(optionen.validateSearch.parse({ beleg: belegId })).toEqual({ beleg: belegId });
    expect(optionen.validateSearch.parse({})).toEqual({});
    expect(optionen.validateSearch.parse({ beleg: "quatsch" })).toEqual({ beleg: "quatsch" });
    // Der Router liest eine Zahl aus der Adresse als Zahl; sie darf die Suche nicht sprengen
    expect(optionen.validateSearch.parse({ beleg: 123 })).toEqual({ beleg: "123" });
  });

  it("weist eine Kennung über 200 Zeichen nicht mit Suchfehler ab, sondern gibt sie leer durch", async () => {
    // Eine zu lange Kennung ist so ungültig wie „quatsch“: die Suche scheitert nicht, der Loader bekommt sie, der Server
    // erkennt keine UUID und liefert keine Vorbelegung — das leere Formular (#3298)
    const lang = "a".repeat(201);
    expect(optionen.validateSearch.parse({ beleg: lang })).toEqual({ beleg: lang });
    expect(optionen.loaderDeps({ search: { beleg: lang } })).toEqual({ beleg: lang });
    await optionen.loader({ deps: { beleg: lang } });
    expect(state.aufrufe).toEqual([{ data: { beleg: lang } }]);
  });

  it("reicht beleg an die Server Function und gibt ihn ohne Adresse als null weiter", async () => {
    expect(optionen.loaderDeps({ search: { beleg: belegId } })).toEqual({ beleg: belegId });
    expect(optionen.loaderDeps({ search: {} })).toEqual({ beleg: null });
    await optionen.loader({ deps: { beleg: belegId } });
    await optionen.loader({ deps: { beleg: null } });
    expect(state.aufrufe).toEqual([{ data: { beleg: belegId } }, { data: { beleg: null } }]);
  });

  it("belegt das Formular mit den Werten und der Datei des Belegs vor", () => {
    state.data = angaben(vorbelegung());
    const markup = rendern();
    expect(markup).toContain("Abschlag Nordlicht Energie");
    expect(markup).toContain("Nordlicht Energie");
    expect(markup).toContain("121,00");
    expect(markup).toContain("22,99");
    expect(markup).toContain("abschlagsplan.pdf");
    expect(markup).toContain(`/api/beleg/${belegId}?download`);
    expect(markup).toContain(`/belege/${belegId}`);
    expect(markup).toContain("In Vorlage übernommen");
    // Kein Hochladen: Die Datei steht fest, und der Beleg wird danach „In Vorlage übernommen“
    expect(markup).not.toContain('type="file"');
  });

  it("nennt den Grund, wenn der Beleg einen Steuersatz hat, den Dauerbelege nicht kennen (#2805)", () => {
    state.data = angaben({ ...vorbelegung(), hinweis: "Dauerbelege kennen nur 19, 7 und 0 %, der Beleg weist 20 % aus." });
    expect(rendern()).toMatch(/<div class="banner"[^>]*>.*der Beleg weist 20 % aus\./);
    state.data = angaben({ ...vorbelegung(), hinweis: null });
    expect(rendern()).not.toContain('class="banner"');
  });

  it("verlangt dann einen Steuersatz: Mit der vorgegebenen Null entstünde eine Vorlage ohne Vorsteuer (#2805)", () => {
    const { initial, ...rest } = vorbelegung();
    const leer = { ...initial, amounts: [{ taxRate: 0, net: 0, tax: 0, category: "sonstiges", description: "" }] };
    const satzfehler = () =>
      Object.entries(state.fehler)
        .filter(([feld, text]) => feld.startsWith("satz-") && text !== null)
        .map(([, text]) => text);
    state.data = angaben({ ...rest, initial: leer, hinweis: "Dauerbelege kennen nur 19, 7 und 0 %, der Beleg weist 20 % aus." });
    rendern();
    expect(satzfehler()).toEqual(["Wähle den Satz oder oben „Nicht ausgewiesen“."]);
    state.data = angaben({ ...rest, initial: leer, hinweis: null });
    rendern();
    expect(satzfehler()).toEqual([]);
  });

  it("zeigt ohne passende Vorlage das leere Formular", () => {
    const markup = rendern();
    expect(markup).toContain("Neuer Dauerbeleg");
    expect(markup).toContain('name="name" value=""');
    expect(markup).not.toContain("Abschlag Nordlicht Energie");
    expect(markup).not.toContain("Vorbelegt aus dem");
    expect(markup).toContain('type="file"');
  });
});
