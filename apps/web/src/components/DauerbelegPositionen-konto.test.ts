import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { Betragszeile } from "../lib/betragszeile.ts";
import type { CategoryCombobox } from "./CategoryCombobox.tsx";

/* Wahl des eigenen Kontos an der Position eines Dauerbelegs (#3673): Die Auswahl steht als Attrappe da, geprüft wird, was sie
   anbietet und was eine Wahl in die Zeile schreibt. */

type Auswahl = Parameters<typeof CategoryCombobox>[0];
const auswahl = vi.hoisted(() => ({ props: undefined as unknown }));
vi.mock("./CategoryCombobox.tsx", () => ({
  CategoryCombobox: (props: unknown) => {
    auswahl.props = props;
    return null;
  },
}));
vi.mock("../server/functions/contacts.ts", () => ({ getContactDetail: vi.fn(), saveContact: vi.fn() }));
vi.mock("../server/functions/bankverbindungen.ts", () => ({ getBankverbindungAuswahl: vi.fn() }));
vi.mock("../server/functions/markenprofile.ts", () => ({ getMarkenprofilAuswahl: vi.fn() }));

const { DauerbelegPositionen } = await import("./DauerbelegPositionen.tsx");

/** Rendert eine Telefonposition und gibt ihre Auswahl und die Änderungen an der Zeile zurück */
function position(ownAccountId?: string, category = "telefon") {
  const updateAmount = vi.fn();
  const zeile: Betragszeile = {
    key: 7,
    taxRate: 1900,
    net: "20,00",
    tax: "3,80",
    gross: "23,80",
    taxTouched: false,
    basis: "net",
    category,
    ownAccountId,
  };
  renderToStaticMarkup(
    createElement(DauerbelegPositionen, {
      error: () => undefined,
      categories: [{ value: "telefon", label: "Telefon" }],
      ownAccounts: [
        { id: "mobil", account: "4926", name: "Mobilfunk", parentCategory: "telefon", archived: false },
        { id: "alt", account: "4927", name: "Autotelefon", parentCategory: "telefon", archived: true },
      ],
      amounts: [zeile],
      platzhalter: [],
      parsed: [{ net: 2_000, tax: 380 }],
      nachweis: "ausweis",
      sums: { net: 2_000, tax: 380, gross: 2_380 },
      updateAmount,
      removeAmount: () => {},
      addRate: () => {},
      addFlaeche: () => {},
    }),
  );
  return { ...(auswahl.props as Auswahl), updateAmount };
}

describe("Dauerbeleg: Kategorie oder eigenes Konto wählen (#3673)", () => {
  it("bietet eigene Konten neben der Kategorie an, ein archiviertes nur an der Position, die es schon hat", () => {
    const labels = (ownAccountId?: string) => position(ownAccountId).categories.map((c) => c.label);
    expect(labels()).toEqual(["Telefon", "Mobilfunk (4926)"]);
    expect(labels("alt")).toEqual(["Telefon", "Mobilfunk (4926)", "Autotelefon (4927) (archiviert)"]);
  });

  it("ein gewähltes Konto steht mit seiner Kategorie in der Zeile", () => {
    const { categories, onChoose, updateAmount } = position();
    onChoose(categories.find((c) => c.label === "Mobilfunk (4926)")!.value);
    expect(updateAmount).toHaveBeenCalledExactlyOnceWith(7, { category: "telefon", ownAccountId: "mobil" });
  });

  it("zurück auf die Kategorie ist das Konto weg, und das Formular gilt wieder als ungeändert", () => {
    const { onChoose, updateAmount } = position("mobil");
    onChoose("telefon");
    expect(updateAmount.mock.calls).toStrictEqual([[7, { category: "telefon", ownAccountId: undefined }]]);
  });

  // Aus einer Rechnung mit Privatanteil (#4479): Ohne Namen sähe die Zeile aus, als fehlte ihr die Kategorie
  it("nennt eine Privatentnahme beim Namen und bietet sie an anderen Positionen nicht an", () => {
    const { value, categories } = position(undefined, "privatentnahme");
    expect(categories.find((c) => c.value === value)?.label).toBe("Privatentnahme");
    expect(position().categories.map((c) => c.value)).not.toContain("privatentnahme");
  });
});
