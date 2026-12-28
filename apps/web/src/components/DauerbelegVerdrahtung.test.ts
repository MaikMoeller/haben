import type { ReactElement, ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

// Die Auswahl im Nachbarfeld zieht die Server Functions und damit die Umgebungsprüfung nach; hier wird nichts davon gebraucht
vi.mock("../server/functions/contacts.ts", () => ({ getContactDetail: vi.fn(), saveContact: vi.fn() }));
vi.mock("../server/functions/bankverbindungen.ts", () => ({ getBankverbindungAuswahl: vi.fn() }));
vi.mock("../server/functions/markenprofile.ts", () => ({ getMarkenprofilAuswahl: vi.fn() }));

import { AnkertagFeld, DauerbelegTermine, type DauerbelegState } from "./DauerbelegTeile.tsx";

/* Formular-Verdrahtung des Vertragsbeginns („gilt ab“): Der erste Termin zieht ihn beim Anlegen mit (#3274) */

const zustand: DauerbelegState = {
  name: "Testvorlage Miete",
  supplierName: "Beispielimmobilien",
  supplierUstId: "",
  supplierContactId: null,
  reference: "",
  payment: "bank",
  note: "",
  recurrence: "P1M",
  nextDate: "2026-09-01",
  anchorDay: "01",
  anchorDayManuell: false,
  startDate: "2026-09-01",
  endDate: "",
  dueDays: "3",
  laufzeit: { minTermEnd: "", renewalMonths: "", noticeCount: "", noticeUnit: "M" },
};

/** Alle Elemente des Baums, den DauerbelegTermine zurückgibt, ohne ihn zu rendern */
function elemente(node: ReactNode): ReactElement<Record<string, unknown>>[] {
  if (!node || typeof node !== "object" || !("props" in node)) return [];
  const el = node as ReactElement<{ children?: ReactNode }>;
  return [el as ReactElement<Record<string, unknown>>, ...[el.props.children].flat(Infinity).flatMap((kind) => elemente(kind as ReactNode))];
}

/** Ändert im Baum das Feld für den ersten/nächsten Termin und liefert den Patch, den das Formular setzt */
function terminAendern(felder: Partial<DauerbelegState>, isNew: boolean, neuerTermin: string): Partial<DauerbelegState> {
  const set = vi.fn();
  const baum = DauerbelegTermine({
    v: { ...zustand, ...felder },
    set,
    error: () => undefined,
    isNew,
    onTerminUngueltig: () => {},
    onEndeUngueltig: () => {},
    onStartUngueltig: () => {},
  });
  const feld = elemente(baum).find((el) => el.props.label === (isNew ? "Erster Beleg am" : "Nächster Beleg am"));
  if (!feld) throw new Error("Terminfeld fehlt");
  const datum = (feld.props.children as (control: object) => ReactElement<{ onChange: (wert: string) => void }>)({});
  datum.props.onChange(neuerTermin);
  expect(set).toHaveBeenCalledTimes(1);
  const [patch] = set.mock.calls[0] as [Partial<DauerbelegState>];
  return patch;
}

describe("Formular: erster Termin zieht den Vertragsbeginn mit (#3274)", () => {
  it("beim Anlegen zieht der unveränderte Vertragsbeginn mit dem neuen ersten Termin", () => {
    expect(terminAendern({ nextDate: "2026-09-01", startDate: "2026-09-01" }, true, "2026-10-01")).toEqual({
      nextDate: "2026-10-01",
      startDate: "2026-10-01",
      anchorDay: "01",
    });
  });

  it("ein selbst geänderter Vertragsbeginn bleibt stehen", () => {
    expect(terminAendern({ nextDate: "2026-09-01", startDate: "2026-03-01" }, true, "2026-10-01")).toEqual({
      nextDate: "2026-10-01",
      startDate: "2026-03-01",
      anchorDay: "01",
    });
  });

  it("ein geleerter Vertragsbeginn bleibt leer", () => {
    expect(terminAendern({ nextDate: "2026-09-01", startDate: "" }, true, "2026-10-01")).toEqual({
      nextDate: "2026-10-01",
      startDate: "",
      anchorDay: "01",
    });
  });

  it("beim Ändern einer gespeicherten Vorlage zieht der Vertragsbeginn nicht mit", () => {
    const patch = terminAendern({ nextDate: "2026-09-01", startDate: "2026-09-01" }, false, "2026-10-01");
    expect(patch).toEqual({ nextDate: "2026-10-01", anchorDay: "01" });
    expect(patch).not.toHaveProperty("startDate");
  });
});

/** Ändert im Feld „Ankertag“ und liefert den Patch, den das Formular setzt */
function ankerAendern(felder: Partial<DauerbelegState>, wert: string): Partial<DauerbelegState> {
  const set = vi.fn();
  const baum = AnkertagFeld({
    v: { ...zustand, ...felder },
    set,
    error: () => undefined,
  });
  const feld = elemente(baum).find((el) => el.props.label === "Ankertag");
  if (!feld) throw new Error("Ankertagfeld fehlt");
  const eingabe = (feld.props.children as (control: object) => ReactElement<{ onChange: (event: { target: { value: string } }) => void }>)({});
  eingabe.props.onChange({ target: { value: wert } });
  expect(set).toHaveBeenCalledTimes(1);
  const [patch] = set.mock.calls[0] as [Partial<DauerbelegState>];
  return patch;
}

describe("Formular: Ankertag folgt dem Termin, solange er nicht von Hand geändert wurde (#3390)", () => {
  it("ein unberührter Ankertag folgt dem neuen Termin", () => {
    expect(terminAendern({ nextDate: "2026-09-01", anchorDay: "01", anchorDayManuell: false }, false, "2026-10-20")).toEqual({
      nextDate: "2026-10-20",
      anchorDay: "20",
    });
  });

  it("ein gespeicherter Ankertag 31 folgt dem neuen Termin, solange niemand das Feld angefasst hat", () => {
    expect(terminAendern({ nextDate: "2027-02-28", anchorDay: "31", anchorDayManuell: false }, false, "2027-03-15")).toEqual({
      nextDate: "2027-03-15",
      anchorDay: "15",
    });
  });

  it("ein von Hand geänderter Ankertag bleibt, auch wenn der Termin sich ändert", () => {
    expect(terminAendern({ nextDate: "2026-10-20", anchorDay: "18", anchorDayManuell: true }, false, "2026-11-05")).toEqual({
      nextDate: "2026-11-05",
      anchorDay: "18",
    });
  });

  it("eine Eingabe im Ankertagfeld setzt den Wert und merkt sich die Änderung von Hand", () => {
    expect(ankerAendern({ anchorDay: "01", anchorDayManuell: false }, "18")).toEqual({ anchorDay: "18", anchorDayManuell: true });
  });

  it("bei Wochen-Intervall gibt es kein Ankertagfeld", () => {
    const baum = DauerbelegTermine({
      v: { ...zustand, recurrence: "P1W" },
      set: () => {},
      error: () => undefined,
      isNew: true,
      onTerminUngueltig: () => {},
      onEndeUngueltig: () => {},
      onStartUngueltig: () => {},
    });
    expect(elemente(baum).find((el) => el.props.label === "Ankertag")).toBeUndefined();
  });
});
