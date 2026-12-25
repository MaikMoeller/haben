import { suggestFrequency } from "@haben/core";
import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-router", () => ({ useRouter: () => ({ invalidate: vi.fn() }) }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("../../server/functions/vat.ts", () => ({ saveVatFrequency: vi.fn() }));
import { VatFrequencyCard } from "./VatFrequencyCard.tsx";

type Overview = ComponentProps<typeof VatFrequencyCard>["frequency"];

const karte = (stand: Partial<Overview>) =>
  renderToStaticMarkup(
    createElement(VatFrequencyCard, {
      frequency: { year: 2027, own: [], frequency: "monatlich", inherited: false, previousYearTax: null, taetigkeitAb: null, suggestion: null, ...stand },
    }),
  ).replaceAll("\u00a0", " ");

describe("Voranmeldungszeitraum: Text zum Vorschlag (#3892)", () => {
  // Jede Zeile ein Stand, mit dem Vorschlag aus dem Kern: So stehen hier nur Fälle, die vorkommen
  const ohneVorjahr = "Ohne Buchungen im Vorjahr kein Vorschlag; maßgeblich ist die Steuer";
  const satz4 = "im Gründungsjahr und im Folgejahr monatlich (§ 18 Abs. 2 Satz 4 UStG).";
  it.each([
    // Beginn unbekannt: ab 2027 und bis 2020 Satz 4, dazwischen Satz 6 (Abschn. 18.7 Abs. 5 UStAE)
    [2020, null, null, `${ohneVorjahr} 2019, bei Gründung 2019 oder 2020 gilt monatlich.`],
    [2021, null, null, `${ohneVorjahr} 2020, bei Gründung 2020 auf ein Jahr hochgerechnet, bei Gründung 2021 die voraussichtliche Steuer 2021.`],
    [2026, null, null, `${ohneVorjahr} 2025, bei Gründung 2025 auf ein Jahr hochgerechnet, bei Gründung 2026 die voraussichtliche Steuer 2026.`],
    [2027, null, null, `${ohneVorjahr} 2026, bei Gründung 2026 oder 2027 gilt monatlich.`],
    // Älterer Betrieb (Satz 1 bis 3)
    [2020, 2015, null, `${ohneVorjahr} 2019.`],
    [2026, 2015, null, `${ohneVorjahr} 2025.`],
    [2027, 2015, null, `${ohneVorjahr} 2026.`],
    // Gründung im Vorjahr
    [2020, 2019, null, `Vorschlag: monatlich. Tätigkeit 2019 aufgenommen: ${satz4}`],
    [2026, 2025, null, `${ohneVorjahr} 2025, auf ein Jahr hochgerechnet.`],
    [2027, 2026, null, `Vorschlag: monatlich. Tätigkeit 2026 aufgenommen: ${satz4}`],
    // Gründung im Jahr selbst, auch mit Kosten aus dem Vorjahr
    [2020, 2020, null, `Vorschlag: monatlich. Tätigkeit 2020 aufgenommen: ${satz4}`],
    [2026, 2026, null, "Kein Vorschlag: Im Gründungsjahr 2026 zählt die voraussichtliche Steuer 2026."],
    [2026, 2026, -19_00, "Kein Vorschlag: Im Gründungsjahr 2026 zählt die voraussichtliche Steuer 2026."],
    [2027, 2027, -19_00, `Vorschlag: monatlich. Tätigkeit 2027 aufgenommen: ${satz4}`],
    // Beginn erst nach dem Jahr
    [2026, 2027, null, "Kein Vorschlag: Die Tätigkeit beginnt erst 2027."],
    [2026, 2027, -19_00, "Kein Vorschlag: Die Tätigkeit beginnt erst 2027."],
    [2027, 2028, null, "Kein Vorschlag: Die Tätigkeit beginnt erst 2028."],
  ])("Jahr %s, Tätigkeit ab %s, Steuer des Vorjahres %s: %s", (year, taetigkeitAb, previousYearTax, text) => {
    const suggestion = suggestFrequency({ year, previousYearTax, firstActivity: taetigkeitAb === null ? null : `${taetigkeitAb}-02` });
    expect(karte({ year, taetigkeitAb, previousYearTax, suggestion })).toContain(`>${text}</p>`);
  });

  it("unvollständig: der Hinweis steht als eigener Absatz unter dem Vorschlag", () => {
    const suggestion = {
      frequency: "vierteljaehrlich",
      reason: "Steuer 2026: 3.800 €.",
      unvollstaendig: "Unvollständig: Buchungen erst ab Juli 2026.",
    } as const;
    const html = karte({ previousYearTax: 380_000, taetigkeitAb: 2019, suggestion });
    expect(html).toMatch(/Steuer 2026: 3\.800 €\.<\/p><p[^>]*>Unvollständig: Buchungen erst ab Juli 2026\.<\/p>/);
    expect(karte({ previousYearTax: 380_000, suggestion: { ...suggestion, unvollstaendig: null } })).not.toContain("Unvollständig");
  });
});
