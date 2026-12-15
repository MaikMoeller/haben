import { describe, expect, it } from "vitest";
import { vonHandTexte, vorgewaehltesKonto } from "./von-hand.ts";

describe("vonHandTexte (#2914)", () => {
  it("nennt beim Bankkonto den Kontoauszug", () => {
    expect(vonHandTexte("geschaeft")).toMatchObject({ fundstelle: "Fundstelle auf dem Kontoauszug", beleg: expect.stringMatching(/^Der Kontoauszug/) });
    expect(vonHandTexte("privat").fundstelle).toBe("Fundstelle auf dem Kontoauszug");
  });

  it("nennt beim Zahlungsdienstleister die Kontoübersicht des Anbieters, nicht den Kontoauszug", () => {
    const texte = vonHandTexte("zahlungsdienstleister");
    expect(texte.fundstelle).toBe("Fundstelle in der Kontoübersicht des Anbieters");
    expect(Object.values(texte).join(" ")).not.toMatch(/Kontoauszug|Bank/);
  });
});

describe("vorgewaehltesKonto (#2914)", () => {
  const giro = { id: "giro", purpose: "geschaeft" };
  const tagesgeld = { id: "tagesgeld", purpose: "ruecklage" };
  const broker = { id: "broker", purpose: "zahlungsdienstleister" };

  it("wählt das gewählte Bankkonto, sonst das erste Bankkonto, auch wenn der Dienstleister vorn steht", () => {
    expect(vorgewaehltesKonto([broker, giro, tagesgeld], "tagesgeld")).toBe("tagesgeld");
    expect(vorgewaehltesKonto([broker, giro, tagesgeld], "broker")).toBe("giro");
    expect(vorgewaehltesKonto([broker, giro], null)).toBe("giro");
  });

  it("wählt den Dienstleister nur ohne Bankkonto", () => {
    expect(vorgewaehltesKonto([broker], null)).toBe("broker");
    expect(vorgewaehltesKonto([], null)).toBeUndefined();
  });
});
