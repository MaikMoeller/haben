import { describe, expect, it } from "vitest";
import { batteryIssue, batteryOffered } from "./private-use.ts";

/*
 * TDD-Review Runde 2 #3139 (#3132): Seit Elektroautos ihre eigene Grenze 2019 haben, gilt die Grenze 2023 nur noch für
 * Plug-in-Hybride. Alle Tests „ab 2023“ nehmen ein Elektroauto, das schon an 2019 scheitert. Den Abschlag gibt es nur
 * „bei Anschaffung vor dem 1. Januar 2023“ (§ 6 Abs. 1 Nr. 4 Satz 2 Nr. 1 EStG; BMF vom 05.11.2021 Rdnr. 7 Satz 1).
 */
describe("Batterieabschlag: Grenze 2023 für Plug-in-Hybride (Review Runde 2)", () => {
  it("ein nicht begünstigter Plug-in-Hybrid mit 1 % bekommt ihn bis Ende 2022, ab 2023 nicht mehr, auch gebraucht", () => {
    expect(batteryOffered("hybrid", 100, "2022-12-31")).toBe(true);
    expect(batteryOffered("hybrid", 100, "2023-01-01")).toBe(false);
    expect(batteryOffered("hybrid", 100, "2023-06-01")).toBe(false);
    // Gebraucht im März 2023 gekauft, Erstzulassung 2022: Das Zod-Schema nimmt das Jahr an, nur batteryIssue hält ihn auf
    const gebraucht = {
      listPrice: 4_500_000,
      drive: "hybrid" as const,
      rate: 100 as const,
      vat: true,
      battery: { capacity: 9_800, firstRegistrationYear: 2022 },
    };
    expect(batteryIssue(gebraucht, "2022-11-15")).toBeNull();
    expect(batteryIssue(gebraucht, "2023-03-01")).toBe(
      "Batterieabschlag nur mit 1 % für Elektroautos, angeschafft vor 2019, und Plug-in-Hybride, angeschafft vor 2023",
    );
  });
});
