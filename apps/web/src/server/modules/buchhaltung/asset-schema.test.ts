import { describe, expect, it } from "vitest";
import { assetInputSchema, assetUpdateSchema } from "./asset-schema.ts";

const anlage = {
  name: "Test",
  kind: "edv",
  method: "linear",
  acquisitionDate: "2026-05-01",
  cost: 90_000,
  usefulLifeMonths: 36,
  openingDate: "2026-05-01",
  openingBookValue: 90_000,
  disposalDate: null,
  note: "",
};

const bis = "Wähle einen Tag bis zum 31.12.2100.";

describe("Datum einer Anlage bis Ende 2100 (#3804)", () => {
  it.each(["acquisitionDate", "openingDate", "disposalDate"] as const)("meldet ein späteres Jahr am Feld %s", (feld) => {
    const fehler = (tag: string) => assetInputSchema.safeParse({ ...anlage, [feld]: tag }).error?.issues.map((i) => [i.path, i.message]);
    expect(fehler("2100-12-31")).toBeUndefined();
    expect(fehler("2101-01-01")).toEqual([[[feld], bis]]);
    expect(fehler("9999-05-01")).toEqual([[[feld], bis]]);
  });

  it("nimmt beim Ändern das gespeicherte Datum an, denn an einer Anlage aus einem Beleg ist es gesperrt", () => {
    const eingabe = { name: "Neu", acquisitionDate: "2206-05-01", openingDate: "2206-05-01" };
    expect(assetUpdateSchema.parse(eingabe)).toEqual(eingabe);
    expect(assetUpdateSchema.safeParse({ name: "Neu", disposalDate: "9999-05-01" }).error?.issues[0]?.message).toBe(bis);
    expect(assetUpdateSchema.safeParse({ name: "Neu", acquisitionDate: "2026-02-30" }).success).toBe(false);
  });
});
