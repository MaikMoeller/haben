import { describe, expect, it } from "vitest";
import { standardIbanFuer } from "./BankverbindungField.tsx";

const FIRMA = "DE89370400440532013000";
const NORD = "DE02120300000000202051";
const konten = [{ id: "nord", bezeichnung: "Nord", iban: NORD }];
const profile = [
  { id: "standard", isDefault: true, bankverbindungId: null },
  { id: "studio", isDefault: false, bankverbindungId: "nord" },
];

// „Standard“ im Feld Zahlungskonto steht für das Konto, das ohne Wahl auf den Beleg kommt (#245, draftSeller)
describe("standardIbanFuer", () => {
  it("nennt das Zahlungskonto des gewählten Markenprofils", () => {
    expect(standardIbanFuer(FIRMA, konten, profile, "studio")).toBe(NORD);
  });

  it("nennt ohne Konto am Profil das aus den Firmendaten", () => {
    expect(standardIbanFuer(FIRMA, konten, profile, "standard")).toBe(FIRMA);
  });

  it("nimmt ohne gewähltes Profil das Standardprofil", () => {
    expect(standardIbanFuer(FIRMA, konten, profile, "")).toBe(FIRMA);
    expect(standardIbanFuer(FIRMA, konten, [{ ...profile[0]!, bankverbindungId: "nord" }], "")).toBe(NORD);
  });

  it("nennt die Firmendaten, wenn das Konto des Profils gelöscht ist", () => {
    expect(standardIbanFuer(FIRMA, [], profile, "studio")).toBe(FIRMA);
  });
});
