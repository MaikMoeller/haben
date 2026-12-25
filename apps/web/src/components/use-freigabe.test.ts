import { type AnyRouter, createMemoryHistory, createRootRoute, createRouter } from "@tanstack/react-router";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { LaufDaten } from "../lib/freigabe.ts";
import { useFreigabe } from "./use-freigabe.ts";

/*
 * Zustand der Seite „Entwürfe freigeben“ (#2638) mit echtem Router: Was dasteht, sobald die Knöpfe wieder frei sind, muss
 * zum geprüften Stand gehören. Hier direkt am Hook geprüft, ohne die Seite zu rendern.
 */

type Paket = { data: { ids: string[]; entwuerfe: { id: string }[]; senden: boolean } };
const server = vi.hoisted(() => ({ betrag: 100, mailBereit: true, erreichbar: true, freigegeben: [] as string[][], waehrend: () => {} }));
const entwuerfe = () => {
  const offen = Array.from({ length: 7 }, (_, i) => `r${i}`).filter((id) => !server.freigegeben.flat().includes(id));
  return offen.map((id) => ({ id, kunde: "Nora Beispiel", kennung: id, net: server.betrag, tax: 0, gross: server.betrag, zahlungsart: "ueberweisung" }));
};
// Der Router selbst ist echt; ohne DOM lässt sich nur sein Provider nicht rendern
const app = vi.hoisted(() => ({ router: null as AnyRouter | null }));
vi.mock("@tanstack/react-router", async (echt) => ({ ...(await echt<object>()), useRouter: () => app.router }));
vi.mock("@tanstack/react-start", async (echt) => ({ ...(await echt<object>()), useServerFn: (aufruf: unknown) => aufruf }));
vi.mock("../server/functions/entwuerfe-freigeben.ts", () => ({
  getFreigabe: async () => {
    if (!server.erreichbar) throw new TypeError("Failed to fetch");
  },
  checkFreigabe: async ({ data }: Paket) => {
    server.waehrend();
    return data.ids.map((id) => ({ id, version: `stand-${server.betrag}`, grund: null, mailGrund: null }));
  },
  runFreigabe: async ({ data }: Paket) => {
    server.waehrend();
    server.freigegeben.push(data.entwuerfe.map((e) => e.id));
    return data.entwuerfe.map(({ id }) => ({ id, nummer: id, fehler: null, versand: data.senden ? { status: "gesendet" } : null }));
  },
  resendFreigabe: async () => [],
}));

type Stand = ReturnType<typeof useFreigabe>;
/** Jedes gezeichnete Bild, das letzte ist der jetzige Stand */
const bilder: Stand[] = [];
const jetzt = () => bilder.at(-1)!;
const freieBilder = () => bilder.filter((b) => b.fortschritt === null);

const lauscher = { addEventListener: () => {}, removeEventListener: () => {} };
beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const document = { activeElement: null, ...lauscher };
  vi.stubGlobal("document", document);
  const window = { event: undefined, document, scrollTo: () => {}, origin: "http://localhost", ...lauscher };
  vi.stubGlobal("window", window);
  vi.stubGlobal("self", window);
});

beforeEach(() => {
  bilder.length = 0;
  Object.assign(server, { betrag: 100, mailBereit: true, erreichbar: true, freigegeben: [], waehrend: () => {} });
});

const laden = async () => {
  const daten = { lauf: { quelle: "abo", datum: "2026-09-01", entwuerfe: entwuerfe(), ohneMail: [] } as unknown as LaufDaten, mailBereit: server.mailBereit };
  // Wie über das Netz: Das Neuladen ist nicht sofort fertig
  await new Promise((fertig) => setTimeout(fertig, 5));
  return daten;
};

function Probe() {
  const { lauf, mailBereit } = app.router!.state.matches.at(-1)!.loaderData as Awaited<ReturnType<typeof laden>>;
  bilder.push(useFreigabe(lauf, mailBereit));
  return null;
}

async function aufbauen() {
  const routeTree = createRootRoute({ loader: laden });
  app.router = createRouter({ routeTree, history: createMemoryHistory(), isServer: false, origin: "http://localhost" });
  await app.router.load();
  const container = { nodeType: 1, nodeName: "DIV", tagName: "DIV", namespaceURI: "http://www.w3.org/1999/xhtml", ...lauscher, ownerDocument: lauscher };
  const root = createRoot(container as unknown as HTMLElement);
  await act(async () => root.render(createElement(Probe)));
  return { [Symbol.asyncDispose]: async () => act(async () => root.unmount()) };
}

describe("useFreigabe", () => {
  it("gibt die Knöpfe erst mit den Beträgen des geprüften Stands frei", async () => {
    await using _ = await aufbauen();
    server.betrag = 200;
    await act(async () => jetzt().onPruefen());
    const geprueft = freieBilder().filter((b) => b.geprueft);
    expect(geprueft.length).toBeGreaterThan(0);
    expect(new Set(geprueft.flatMap((b) => b.waehlbar.map((e) => `${e.gross} ${e.version}`)))).toEqual(new Set(["200 stand-200"]));
  });

  it("verwirft die Prüfung, wenn die Beträge dazu nicht neu geladen sind", async () => {
    await using _ = await aufbauen();
    Object.assign(server, { betrag: 200, erreichbar: false });
    await act(async () => jetzt().onPruefen());
    expect(jetzt()).toMatchObject({ geprueft: false, fortschritt: null, notice: { tone: "danger" } });
    expect(jetzt().notice?.text).toContain("Lade die Seite neu");
  });

  it("hält nach dem laufenden Paket an und zeigt danach nur noch die übrigen Entwürfe", async () => {
    await using _ = await aufbauen();
    await act(async () => jetzt().onPruefen());
    server.waehrend = () => jetzt().anhalten();
    await act(async () => jetzt().onFreigeben());
    expect(server.freigegeben).toEqual([["r0", "r1", "r2", "r3", "r4"]]);
    expect(jetzt()).toMatchObject({ geprueft: false, notice: { tone: "ok", text: "5 Rechnungen festgeschrieben. 5 per E-Mail gesendet. Angehalten." } });
    expect(jetzt().ergebnis).toHaveLength(5);
  });

  it("sendet nicht, wenn der E-Mail-Zugang inzwischen weg ist", async () => {
    await using _ = await aufbauen();
    expect(jetzt().senden).toBe(true);
    server.mailBereit = false;
    await act(async () => jetzt().onPruefen());
    expect(jetzt().senden).toBe(false);
  });
});
