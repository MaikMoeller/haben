import { act, createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { useGewstAngaben } from "./-gewst-angaben.tsx";

vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useRouter: () => ({ invalidate: vi.fn() }),
}));

/* Formular der Angaben zur Gewerbesteuer (#2542, #3638): was beim Speichern ankommt */

beforeAll(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const document = { activeElement: null, addEventListener: () => {}, removeEventListener: () => {} };
  vi.stubGlobal("document", document);
  vi.stubGlobal("window", { event: undefined, document, addEventListener: () => {}, removeEventListener: () => {} });
});
afterAll(() => {
  vi.unstubAllGlobals();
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

type Angaben = NonNullable<Parameters<typeof useGewstAngaben>[1]["angaben"]>;
type Formular = ReactElement<{ children: ReactNode[]; onSubmit: (event: object) => void }>;
type Felder = ReactElement<{ aendern: (feld: string, text: string) => void }>;

const ANGABEN = { hebesatz: 400, verlustvortrag: 100_000, kuerzungen: 5_000, gewstBescheid: 0, messbetragBescheid: 0 };

let hook: ReturnType<typeof useGewstAngaben>;
function Probe({ angaben, speichern, mitMessbetrag }: { angaben: Angaben; speichern: () => Promise<void>; mitMessbetrag: boolean }) {
  hook = useGewstAngaben(2025, { angaben, gespeichert: true }, { speichern, mitMessbetrag, ohneBescheid: "" });
  return null;
}

/** Formular mit `angaben` öffnen, `eingaben` tippen und absenden */
async function speichere(angaben: Angaben, eingaben: Record<string, string> = {}, mitMessbetrag = true) {
  const speichern = vi.fn(async () => {});
  const formular = () => hook.eingabe as Formular;
  const root = createRoot(container);
  await act(async () => root.render(createElement(Probe, { angaben, speichern, mitMessbetrag })));
  const felder = formular().props.children.find((kind): kind is Felder => isValidElement<object>(kind) && "aendern" in kind.props)!;
  for (const [feld, text] of Object.entries(eingaben)) await act(async () => felder.props.aendern(feld, text));
  const { ungespeichert } = hook;
  await act(async () => formular().props.onSubmit({ preventDefault: () => {} }));
  await act(async () => root.unmount());
  return { speichern, ungespeichert };
}

describe("Angaben zur Gewerbesteuer speichern", () => {
  it("lässt ohne Änderung alles, wie es ist, auch Bescheide über 0 €", async () => {
    const { speichern, ungespeichert } = await speichere(ANGABEN);
    expect(ungespeichert).toBe(false);
    expect(speichern).toHaveBeenCalledWith(ANGABEN);
  });

  it("liest die Beträge, leer heißt bei den Bescheiden: keiner da", async () => {
    const { speichern, ungespeichert } = await speichere(ANGABEN, {
      hebesatz: "410",
      verlustvortrag: "",
      kuerzungen: "1.200,50",
      gewstBescheid: "",
      messbetragBescheid: "",
    });
    expect(ungespeichert).toBe(true);
    expect(speichern).toHaveBeenCalledWith({ hebesatz: 410, verlustvortrag: 0, kuerzungen: 120_050, gewstBescheid: null, messbetragBescheid: null });
  });

  it("bemerkt auch eine Änderung nur am Messbetrag", async () => {
    const { speichern, ungespeichert } = await speichere(ANGABEN, { messbetragBescheid: "1.190,00" });
    expect(ungespeichert).toBe(true);
    expect(speichern).toHaveBeenCalledWith({ ...ANGABEN, messbetragBescheid: 119_000 });
  });

  for (const feld of ["hebesatz", "verlustvortrag", "kuerzungen", "gewstBescheid", "messbetragBescheid"])
    it(`speichert nicht mit ungültiger Eingabe in ${feld}`, async () => {
      expect((await speichere(ANGABEN, { [feld]: "abc" })).speichern).not.toHaveBeenCalled();
    });

  it("schickt für die GbR keinen Messbetrag mit", async () => {
    const { messbetragBescheid: _, ...gbr } = ANGABEN;
    expect((await speichere(gbr, {}, false)).speichern).toHaveBeenCalledWith(gbr);
  });
});
