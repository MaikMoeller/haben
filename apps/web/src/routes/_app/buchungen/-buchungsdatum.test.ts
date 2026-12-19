import { describe, expect, it } from "vitest";
import { formatDate } from "../../../lib/format.ts";
import { buchungsdatumFehler, eroeffnungstag } from "./-buchungsdatum.ts";

const heute = "2026-11-20";

describe("buchungsdatumFehler", () => {
  it("verlangt ein Datum", () => {
    expect(buchungsdatumFehler("", heute, "umbuchung", 1)).toBe("Wähle das Datum.");
  });

  it("lässt heute und frühere Tage zu, keinen Tag in der Zukunft", () => {
    expect(buchungsdatumFehler(heute, heute, "umbuchung", 1)).toBeNull();
    expect(buchungsdatumFehler("2026-03-15", heute, "umbuchung", 1)).toBeNull();
    expect(buchungsdatumFehler("2026-11-21", heute, "umbuchung", 1)).toBe(`Wähle einen Tag bis ${formatDate(heute)}.`);
  });

  it("verlangt ein Datum, wenn nach dem Leeren des Felds die Eröffnungsbuchung gewählt ist", () => {
    // Ein Feld, das vor der Wahl der Eröffnungsbuchung schon unvollständig war, bleibt unvollständig (eroeffnungstag)
    expect(buchungsdatumFehler("-01-01", heute, "eroeffnung", 1)).toBe("Wähle das Datum.");
  });

  it("verlangt bei einer Eröffnungsbuchung den 1. Januar, die Zukunft geht vor", () => {
    expect(buchungsdatumFehler("2026-01-01", heute, "eroeffnung", 1)).toBeNull();
    expect(buchungsdatumFehler("2026-02-01", heute, "eroeffnung", 1)).toBe("Eine Eröffnungsbuchung steht am 1. Januar; wähle den 1. Januar des Jahres.");
    expect(buchungsdatumFehler("2027-01-01", heute, "eroeffnung", 1)).toBe(`Wähle einen Tag bis ${formatDate(heute)}.`);
  });

  it("verlangt bei Beginn Oktober den 1. Oktober (#2880)", () => {
    expect(buchungsdatumFehler("2025-10-01", heute, "eroeffnung", 10)).toBeNull();
    expect(buchungsdatumFehler("2026-01-01", heute, "eroeffnung", 10)).toBe("Eine Eröffnungsbuchung steht am 1. Oktober; wähle den 1. Oktober des Jahres.");
  });
});

describe("eroeffnungstag", () => {
  it("setzt den ersten Tag des Wirtschaftsjahres, in dem der Tag liegt", () => {
    expect(eroeffnungstag("2026-05-12", 1)).toBe("2026-01-01");
    expect(eroeffnungstag("2026-05-12", 10)).toBe("2025-10-01");
    expect(eroeffnungstag("2026-10-12", 10)).toBe("2026-10-01");
  });

  it("lässt ein leeres oder unvollständiges Feld, wie es ist", () => {
    expect(eroeffnungstag("", 10)).toBe("");
    expect(eroeffnungstag("2026-1", 1)).toBe("2026-1");
  });
});
