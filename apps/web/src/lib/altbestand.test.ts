import { describe, expect, it } from "vitest";
import { SOURCE_OPTIONS } from "../components/archiv/Migration.tsx";
import { LEGACY_SOURCE } from "./altbestand.ts";

describe("Anzeigename von Lexware Office (#4657)", () => {
  it("nennt im Archiv den heutigen Produktnamen", () => {
    expect(LEGACY_SOURCE.lexoffice).toEqual({ name: "Lexware Office", product: "Lexware Office" });
  });

  it("nennt den alten Namen bei der Wahl der Quelle", () => {
    expect(SOURCE_OPTIONS.find((o) => o.value === "lexoffice")?.label).toBe("Lexware Office (vormals Lexoffice)");
  });
});
