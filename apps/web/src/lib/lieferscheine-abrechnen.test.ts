import { describe, expect, it } from "vitest";
import { abrechenbareKunden, auswahlFehler } from "./lieferscheine-abrechnen.ts";

describe("abrechenbareKunden", () => {
  it("nennt jeden Kunden einmal mit der Zahl seiner offenen Lieferscheine", () => {
    const note = (contactId: string, customer: string) => ({ contactId, customer });
    expect(abrechenbareKunden([note("a", "Alpenblick AG"), note("a", "Alpenblick AG"), note("b", "Nordwerk GmbH")])).toEqual([
      { value: "a", label: "Alpenblick AG", description: "2 offene Lieferscheine" },
      { value: "b", label: "Nordwerk GmbH", description: "1 offener Lieferschein" },
    ]);
    expect(abrechenbareKunden([])).toEqual([]);
  });
});

it("nennt, was an der Auswahl fehlt", () => {
  expect(auswahlFehler(0)).toBe("Wähle mindestens einen Lieferschein.");
  expect(auswahlFehler(50)).toBeNull();
  expect(auswahlFehler(51)).toBe("Eine Rechnung nimmt höchstens 50 Lieferscheine auf; gewählt sind 51.");
});
