import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { land } from "../lib/land.ts";
import { ContactForm } from "./ContactForm.tsx";
import { anschriftWerte, anschriftZeile } from "./DeliveryAddressFields.tsx";
import { EMPTY_DETAILS, OutgoingTaxFields } from "./OutgoingTaxFields.tsx";
import { postanschriftFehler } from "./firma/Stammdaten.tsx";
import { firmaDaten } from "./firma/firma-daten.ts";
import { useSteuerangaben } from "./firma/steuerangaben.ts";

vi.mock("../lib/land.ts", async () => {
  const { LAND_DE } = await import("@haben/core");
  return {
    land: {
      ...LAND_DE,
      inland: "NL",
      firmenPlz: { muster: /^(\d{4})?$/, meldung: "PLZ hat vier Ziffern" },
      eigeneUstId: {
        muster: /^Test\d$/,
        meldung: "Kennung hat die Form Test1",
        beispiel: "Test1",
        formatieren: vi.fn((wert: string) => wert.trim().replace(/^test/i, "Test")),
        fehler: (wert: string) => (wert === "Test1" ? null : "Die Testkennung wurde vom Länderpaket abgelehnt"),
      },
    },
  };
});

// Das Formular selbst rendert mit seinen echten Feldern. Navigation und Serveraufrufe brauchen hier keinen Server.
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useBlocker: () => ({ status: "idle" }),
  useNavigate: () => vi.fn(),
  useRouter: () => ({}),
}));
vi.mock("@tanstack/react-start", async (original) => ({
  ...(await original<typeof import("@tanstack/react-start")>()),
  useServerFn: () => vi.fn(),
}));
vi.mock("../server/functions/contacts.ts", () => ({ saveContact: vi.fn(), findContactsByUstIdFn: vi.fn() }));

const company = { ustId: "", steuernummer: "", bundesland: null, finanzamt: "" } as Parameters<typeof useSteuerangaben>[0];

type UstIdFeld = ReturnType<ReturnType<typeof useSteuerangaben>["felder"]>["ustId"];

function SteuerangabenProbe({ gespeichert = "", erfasse }: { gespeichert?: string; erfasse: (feld: UstIdFeld) => void }) {
  const feld = useSteuerangaben({ ...company, ustId: gespeichert }).felder(() => undefined).ustId;
  erfasse(feld);
  return null;
}

describe("Ländervorgaben in den Formularen", () => {
  it.each([
    ["NL", true],
    ["FR", false],
  ])("prüft den bestätigten Leistungsort %s gegen das Installationsland NL", (country, fehler) => {
    const html = renderToStaticMarkup(
      createElement(OutgoingTaxFields, {
        treatment: "eu_sonstige",
        details: { ...EMPTY_DETAILS, foreignPlace: { country, noForeignVat: true } },
        exemptionReason: "",
        kleinunternehmer: false,
        onTreatmentChange: () => {},
        onDetailsChange: () => {},
        onReasonChange: () => {},
      }),
    );
    expect(html.includes("den tatsächlichen Leistungsort im EU-Ausland")).toBe(fehler);
  });

  it("setzt bei einem neuen Kontakt NL voraus und übernimmt ein ausdrücklich vorgegebenes DE", () => {
    const formular = (land?: string) =>
      renderToStaticMarkup(createElement(ContactForm, { contact: null, onCancel: () => {}, ...(land ? { prefill: { land } } : {}) }));
    expect(formular()).toContain('name="land" value="NL"');
    expect(formular("DE")).toContain('name="land" value="DE"');
  });

  it("nimmt die Vorgabe nur für eine neue Lieferanschrift", () => {
    expect(anschriftWerte(null).land).toBe("NL");
    expect(anschriftWerte({ land: "DE" }).land).toBe("DE");
  });

  it("nennt das Land in der Anschriftzeile nur außerhalb des Inlands", () => {
    const anschrift = { strasse: "Voorbeeldstraat 3", plz: "1012 AB", ort: "Amsterdam" };
    expect(anschriftZeile(anschriftWerte(anschrift))).toBe("Voorbeeldstraat 3, 1012 AB Amsterdam");
    expect(anschriftZeile(anschriftWerte({ ...anschrift, land: "DE" }))).toContain("Deutschland");
  });

  it("prüft die Postanschrift mit der Firmen-PLZ-Regel des Landes", () => {
    const anschrift = { adresszusatz: "", strasse: "Postfach 9", ort: "Testort", plz: " 1234 " };
    expect(postanschriftFehler(anschrift)).toEqual({ "postanschrift-strasse": null, "postanschrift-plz": null });
    expect(postanschriftFehler({ ...anschrift, plz: "10115" })["postanschrift-plz"]).toBe("PLZ hat vier Ziffern.");
  });

  it("verwendet den UID-Formatierer des Landes bei der Eingabe und beim Speichern", () => {
    let onBlur: (() => void) | undefined;
    renderToStaticMarkup(
      createElement(SteuerangabenProbe, {
        erfasse: (feld) => {
          onBlur = () => feld.onWert(" test1 ", { formatieren: true, verlassen: true });
        },
      }),
    );
    onBlur!();
    expect(land.eigeneUstId.formatieren).toHaveBeenCalledWith(" test1 ");

    const form = new FormData();
    form.set("ustId", " test1 ");
    const daten = firmaDaten({
      form,
      company,
      rechtsform: "einzelunternehmen",
      skonto: [],
      fees: { "1": "", "2": "", "3": "" },
      privatanteile: { telefon: "", internet: "" },
    });
    expect(daten.ustId).toBe("Test1");
  });

  it("zeigt den Landesfehler erst beim Verlassen einer geänderten UID und schützt den gespeicherten Wert", async () => {
    // Wie in use-action.test.ts: echter React-Zustand, ohne DOM-Ausgabe.
    const document = { activeElement: null, addEventListener: () => {}, removeEventListener: () => {} };
    const container = {
      nodeType: 1,
      nodeName: "DIV",
      tagName: "DIV",
      namespaceURI: "http://www.w3.org/1999/xhtml",
      addEventListener: () => {},
      removeEventListener: () => {},
      ownerDocument: document,
    } as unknown as HTMLElement;
    vi.stubGlobal("document", document);
    vi.stubGlobal("window", { event: undefined, document, addEventListener: () => {}, removeEventListener: () => {} });
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const root = createRoot(container);
    try {
      let feld!: UstIdFeld;
      const erfasse = (aktuell: UstIdFeld) => {
        feld = aktuell;
      };
      const rendern = async (gespeichert: string) =>
        act(async () => root.render(createElement(SteuerangabenProbe, { key: gespeichert, gespeichert, erfasse })));
      const eingabe = async (wert: string, verlassen: boolean) => act(async () => feld.onWert(wert, { formatieren: verlassen, verlassen }));

      await rendern("Test2");
      await eingabe("Test2", true);
      expect(feld).toMatchObject({ wert: "Test2", fehler: undefined });

      await rendern("");
      expect(land.eigeneUstId.muster.test("Test2")).toBe(true);
      await eingabe("Test1", true);
      expect(feld).toMatchObject({ wert: "Test1", fehler: undefined });
      await eingabe("Test2", false);
      expect(feld).toMatchObject({ wert: "Test2", fehler: undefined });
      await eingabe("Test2", true);
      expect(feld).toMatchObject({ wert: "Test2", fehler: "Die Testkennung wurde vom Länderpaket abgelehnt" });
    } finally {
      await act(async () => root.unmount());
      vi.unstubAllGlobals();
    }
  });
});
