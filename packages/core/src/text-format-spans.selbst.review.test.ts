// Befunde der Selbstprüfung zu #2102: Fußzeile wie literalSpans, Pflichtangabe in Backticks
import { describe, expect, it } from "vitest";
import { customFooter, footerIssues, footerValues } from "./footer-template.ts";

const values = footerValues({
  name: "Studio Nord",
  strasse: "Musterweg 1",
  plz: "20095",
  ort: "Hamburg",
  email: "post@example.org",
  steuernummer: "12/345/67890",
});
const alignment = { alignValues: true };

describe("Selbstprüfung zu #2102", () => {
  it("liest einen Bereich hinter Pfad und \\| in der Fußzeile wie literalSpans, ein geschützter Strich trennt nie", () => {
    expect(customFooter(["a/b\\|`x\\|y`"], values, alignment)).toEqual([["a/b|x\\|y"]]);
  });

  it("Pflichtangabe in Backticks steht auf dem Beleg (Gegenprobe, schon grün)", () => {
    expect(footerIssues(["`{steuernummer}`"])).toEqual([]);
    expect(customFooter(["St.-Nr.: | `{steuernummer}`"], values, alignment)).toEqual([["St.-Nr.: 12/345/67890"]]);
  });
});
