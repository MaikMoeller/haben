import { describe, expect, it } from "vitest";
import { vonHandTexte, vorgewaehltesKonto } from "./von-hand.ts";

describe("vonHandTexte (#2914)", () => {
  it("nennt beim Bankkonto den Kontoauszug", () => {
    expect(vonHandTexte({ provider: null })).toMatchObject({ fundstelle: "Fundstelle auf dem Kontoauszug", beleg: expect.stringMatching(/^Der Kontoauszug/) });
  });

  it("nennt bei einem Zahlungsdienstleister, auch als Privatkonto (#2864), die Kontoübersicht des Anbieters, nicht den Kontoauszug", () => {
    const texte = vonHandTexte({ provider: "paypal" });
    expect(texte.fundstelle).toBe("Fundstelle in der Kontoübersicht des Anbieters");
    expect(Object.values(texte).join(" ")).not.toMatch(/Kontoauszug|Bank/);
  });
});

describe("vorgewaehltesKonto (#2914)", () => {
  const giro = { id: "giro", purpose: "geschaeft", provider: null };
  const tagesgeld = { id: "tagesgeld", purpose: "ruecklage", provider: null };
  const broker = { id: "broker", purpose: "zahlungsdienstleister", provider: "sonstige" };

  it("wählt das gewählte Bankkonto, sonst das erste Bankkonto, auch wenn der Dienstleister vorn steht", () => {
    expect(vorgewaehltesKonto([broker, giro, tagesgeld], "tagesgeld")).toBe("tagesgeld");
    expect(vorgewaehltesKonto([broker, giro, tagesgeld], "broker")).toBe("giro");
    expect(vorgewaehltesKonto([broker, giro], null)).toBe("giro");
  });

  it("wählt den Dienstleister nur ohne Bankkonto", () => {
    expect(vorgewaehltesKonto([broker], null)).toBe("broker");
    expect(vorgewaehltesKonto([], null)).toBeUndefined();
  });

  it("zählt ein Privatkonto bei einem Zahlungsdienstleister nicht als Bankkonto (#2864)", () => {
    const paypal = { id: "paypal", purpose: "privat", provider: "paypal" };
    expect(vorgewaehltesKonto([paypal, giro], "paypal")).toBe("giro");
    expect(vorgewaehltesKonto([paypal], null)).toBe("paypal");
  });

  it("wählt die Kreditkarte nicht vor, auch wenn sie nach dem Namen vorn steht (#2615)", () => {
    const amex = { id: "amex", purpose: "kreditkarte", provider: null };
    expect(vorgewaehltesKonto([amex, giro], "amex")).toBe("giro");
    expect(vorgewaehltesKonto([amex, giro], null)).toBe("giro");
    expect(vorgewaehltesKonto([amex, broker], null)).toBe("amex");
  });
});
