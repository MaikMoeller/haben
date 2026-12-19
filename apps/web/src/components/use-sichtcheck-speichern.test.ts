import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { type DauerbelegValues, leererDauerbeleg } from "../lib/dauerbeleg-werte.ts";
import { type SichtcheckTreffer, useSichtcheckSpeichern } from "./use-sichtcheck-speichern.ts";

/*
 * Sichtcheck vor dem Sperren (#3386): Der Hook entscheidet, ob sofort gespeichert oder erst gefragt wird, und was
 * „Trotzdem speichern“ und „Abbrechen“ tun. Hier direkt am Hook geprüft, ohne das Formular zu rendern.
 */

let stand: ReturnType<typeof useSichtcheckSpeichern>;
function Probe(props: Parameters<typeof useSichtcheckSpeichern>[0]) {
  stand = useSichtcheckSpeichern(props);
  return null;
}

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const document = { activeElement: null, addEventListener: () => {}, removeEventListener: () => {} };
  vi.stubGlobal("document", document);
  vi.stubGlobal("window", { event: undefined, document, addEventListener: () => {}, removeEventListener: () => {} });
});

const container = {
  nodeType: 1,
  nodeName: "DIV",
  tagName: "DIV",
  namespaceURI: "http://www.w3.org/1999/xhtml",
  addEventListener: () => {},
  removeEventListener: () => {},
  ownerDocument: { addEventListener: () => {}, removeEventListener: () => {} },
} as unknown as HTMLElement;

const werte: DauerbelegValues = { ...leererDauerbeleg("2026-12-16"), name: "Büromiete Hafenstraße", supplierName: "Hafen Immobilien" };
const datei = new File(["%PDF-1.4\n%%EOF\n"], "abschlagsplan.pdf", { type: "application/pdf" });
const treffer: SichtcheckTreffer[] = [{ id: "beleg-1", name: "Nordlicht Energie" }];

/** Baut den Hook mit einer steuerbaren `run`-Attrappe auf; `erfolg` sagt, ob `run` gelingt */
async function aufbauen(props: { sichtcheck?: (file: File | null) => Promise<SichtcheckTreffer[]>; erfolg?: boolean }) {
  const onSubmit = vi.fn(async (_werte: DauerbelegValues, _file: File | null) => {});
  const run = vi.fn(async (work: () => Promise<unknown>, _erfolg?: string) => {
    await work();
    return props.erfolg ?? true;
  });
  const root = createRoot(container);
  await act(async () => root.render(createElement(Probe, { run, onSubmit, sichtcheck: props.sichtcheck })));
  return { root, onSubmit, run };
}

describe("Sichtcheck vor dem Speichern (#3386)", () => {
  it("speichert ohne Sichtcheck sofort und fragt nicht", async () => {
    const { root, onSubmit } = await aufbauen({});
    await act(async () => stand.speichern(werte, datei));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith(werte, datei);
    expect(stand.rueckfrage).toBeNull();
    await act(async () => root.unmount());
  });

  it("speichert ohne Treffer sofort und öffnet keine Rückfrage", async () => {
    const sichtcheck = vi.fn(async () => []);
    const { root, onSubmit } = await aufbauen({ sichtcheck });
    await act(async () => stand.speichern(werte, datei));
    expect(sichtcheck).toHaveBeenCalledWith(datei);
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith(werte, datei);
    expect(stand.rueckfrage).toBeNull();
    await act(async () => root.unmount());
  });

  it("öffnet bei Treffern die Rückfrage, speichert erst mit „Trotzdem speichern“ und nicht mit „Abbrechen“", async () => {
    const sichtcheck = vi.fn(async () => treffer);
    const { root, onSubmit } = await aufbauen({ sichtcheck });
    await act(async () => stand.speichern(werte, datei));
    expect(sichtcheck).toHaveBeenCalledWith(datei);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(stand.rueckfrage).toEqual({ werte, file: datei, treffer });
    await act(async () => stand.abbrechen());
    expect(stand.rueckfrage).toBeNull();
    expect(onSubmit).not.toHaveBeenCalled();
    // „Trotzdem speichern“ legt den gehaltenen Stand ab, nicht einen leeren
    await act(async () => stand.speichern(werte, datei));
    await act(async () => stand.bestaetigen());
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith(werte, datei);
    await act(async () => root.unmount());
  });

  it("fragt nicht und speichert nicht, wenn der Sichtcheck scheitert", async () => {
    const sichtcheck = vi.fn(async () => treffer);
    const { root, onSubmit } = await aufbauen({ sichtcheck, erfolg: false });
    await act(async () => stand.speichern(werte, datei));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(stand.rueckfrage).toBeNull();
    await act(async () => root.unmount());
  });

  it("„Trotzdem speichern“ leert die Rückfrage selbst, nicht erst der Dialog", async () => {
    const sichtcheck = vi.fn(async () => treffer);
    const { root, onSubmit } = await aufbauen({ sichtcheck });
    await act(async () => stand.speichern(werte, datei));
    expect(stand.rueckfrage).toEqual({ werte, file: datei, treffer });
    await act(async () => stand.bestaetigen());
    expect(stand.rueckfrage).toBeNull();
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith(werte, datei);
    await act(async () => root.unmount());
  });
});
