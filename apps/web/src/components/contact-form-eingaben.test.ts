import { describe, expect, it } from "vitest";
import { kontaktEingaben } from "./contact-form-eingaben.ts";

describe("IBAN aus dem Kontaktformular (#915)", () => {
  const HAUSBANK = "DE89370400440532013000";
  const eingaben = (iban: string | null, bisher?: string | null) => {
    const form = new FormData();
    form.set("isSupplier", "on");
    if (iban !== null) form.set("iban", iban);
    return kontaktEingaben(form, false, [], [], bisher);
  };

  it("ein neuer Kontakt bekommt sie ohne Leerzeichen, auch leer", () => {
    expect(eingaben("de89 3704 0044 0532 0130 00")).toMatchObject({ iban: HAUSBANK });
    expect(eingaben("")).toMatchObject({ iban: "" });
  });

  it("beim Bearbeiten geht sie nur mit, wenn sie sich geändert hat: Ein alter Stand soll keinen Wechsel zurückdrehen", () => {
    expect(eingaben("DE89 3704 0044 0532 0130 00", HAUSBANK)).not.toHaveProperty("iban");
    expect(eingaben("", null)).not.toHaveProperty("iban");
    expect(eingaben("", HAUSBANK)).toMatchObject({ iban: "" });
    expect(eingaben("DE02 1203 0000 0000 2020 51", HAUSBANK)).toMatchObject({ iban: "DE02120300000000202051" });
  });

  it("ohne das Feld (Kontaktseite mit Karte „Bankverbindungen“) bleibt sie unberührt", () => {
    expect(eingaben(null, HAUSBANK)).not.toHaveProperty("iban");
  });
});
