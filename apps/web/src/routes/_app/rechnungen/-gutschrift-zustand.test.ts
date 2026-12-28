import { describe, expect, it } from "vitest";
import { selfBillingErrors } from "./-gutschrift-zustand.ts";

const TODAY = "2026-08-20";
const fields = {
  contactId: "c",
  taxNumber: "",
  smallBusiness: false,
  serviceFrom: "2026-08-01",
  serviceTo: "2026-08-15",
  paymentTermDays: "14",
  category: "fremdleistung",
  priceMode: "netto",
  intro: "",
  note: "",
} as const;
const messages = (patch: Partial<Parameters<typeof selfBillingErrors>[0]>, ustId = "DE129273398") =>
  Object.entries(selfBillingErrors({ ...fields, ...patch }, { ustId }, TODAY)).flatMap(([key, text]) => (text ? [key] : []));

describe("Prüfung des Formulars „Neue Gutschrift“ (#1208)", () => {
  it("nimmt vollständige Angaben an, die Steuernummer fehlt nur ohne USt-IdNr. am Kontakt", () => {
    expect(messages({})).toEqual([]);
    expect(messages({}, "")).toEqual(["taxNumber"]);
    expect(messages({}, "ATU12345678")).toEqual(["taxNumber"]);
    expect(messages({ taxNumber: "20/123/45678" }, "")).toEqual([]);
  });

  it("meldet jede fehlende oder unmögliche Angabe an ihrem Feld", () => {
    expect(messages({ contactId: "", category: "" })).toEqual(["contact", "category"]);
    expect(messages({ serviceFrom: "2026-08-16" })).toEqual(["serviceFrom"]);
    expect(messages({ serviceFrom: "", serviceTo: "2026-08-21" })).toEqual(["serviceTo"]);
    expect(messages({ serviceTo: "", serviceFrom: "" })).toEqual(["serviceTo"]);
    for (const paymentTermDays of ["", "-1", "366", "1,5"]) expect(messages({ paymentTermDays }), paymentTermDays).toEqual(["paymentTermDays"]);
  });
});
