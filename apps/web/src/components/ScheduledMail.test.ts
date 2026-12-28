import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ScheduledMail } from "../server/modules/rechnungen/index.ts";

vi.mock("../server/functions/invoice-mail.ts", () => ({ cancelPlannedMail: () => undefined }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@tanstack/react-router", () => ({ useRouter: () => ({ invalidate: () => undefined }) }));

const { isOpen, ScheduledMailEntry, seenAfterSend, seenInForm, seenMail } = await import("./ScheduledMail.tsx");

const mail = (overrides: Partial<ScheduledMail> = {}): ScheduledMail => ({
  id: "geplant",
  status: "planned",
  note: null,
  label: "12.05., 8 Uhr",
  to: "einkauf@nordwerk.example",
  schedulerOff: false,
  ...overrides,
});
const html = (scheduled: ScheduledMail, readOnly = false) =>
  renderToStaticMarkup(createElement(ScheduledMailEntry, { kind: "rechnung", id: "r", scheduled, readOnly, onEdit: () => {}, onCancelled: () => {} }));

const HINWEIS = "Dieser Server sendet geplante E-Mails nicht";

describe("Geplanter Versand am Beleg (#4062)", () => {
  it("nennt Termin und Empfänger, mit Ändern und Zurücknehmen", () => {
    const geplant = html(mail());
    expect(geplant).toContain("Geplant für 12.05., 8 Uhr");
    expect(geplant).toContain("An einkauf@nordwerk.example");
    // „Abbrechen“ behielte in der Rückfrage den Versand; der Knopf davor darf nicht genauso heißen
    expect(geplant).toContain(">Versand zurücknehmen</button>");
    expect(geplant).not.toContain(HINWEIS);
    expect(geplant).toContain(">Ändern</button>");
  });

  it("zeigt der Steuerberatung den Termin ohne Knöpfe, ebenso während des Versands", () => {
    expect(html(mail(), true)).toContain("Geplant für 12.05., 8 Uhr");
    expect(html(mail(), true)).not.toContain("<button");
    expect(html(mail({ status: "sending" }))).toContain("Wird gesendet");
    expect(html(mail({ status: "sending" }))).not.toContain("<button");
  });

  it("warnt, wenn dieser Server nicht sendet, solange die E-Mail noch auf den Termin wartet", () => {
    expect(html(mail({ schedulerOff: true }))).toContain(HINWEIS);
    expect(html(mail({ schedulerOff: true }), true)).toContain(HINWEIS);
    for (const status of ["failed", "unresolved", "dropped"] as const) expect(html(mail({ schedulerOff: true, status, note: "Grund" }))).not.toContain(HINWEIS);
  });

  it("nennt, warum ein Versand scheiterte oder entfiel", () => {
    const gescheitert = html(mail({ status: "failed", note: "Postfach voll" }));
    expect(gescheitert).toContain("Postfach voll");
    expect(gescheitert).toContain("Nicht gesendet");
    expect(gescheitert).toContain(">Meldung verwerfen</button>");
    expect(gescheitert).toContain(">Neu senden</button>");
    // Vielleicht ist sie doch hinausgegangen: „Nicht gesendet“ lüde zum zweiten Senden ein
    const ungeklaert = html(mail({ status: "unresolved", note: "Ob die E-Mail hinausging, ist ungeklärt." }));
    expect(ungeklaert).toContain("Ungeklärt");
    expect(ungeklaert).not.toContain("Nicht gesendet");
    expect(ungeklaert).toContain(">Neu senden</button>");
    const entfallen = html(mail({ status: "dropped", note: "Die Rechnung ist storniert mit 2026-002." }));
    expect(entfallen).toContain("Der für 12.05., 8 Uhr geplante Versand ist entfallen: Die Rechnung ist storniert mit 2026-002.");
    expect(entfallen).not.toContain("<button");
  });

  it("lässt sich das Dokument nicht mehr senden, bleibt nur Verwerfen", () => {
    const eintrag = createElement(ScheduledMailEntry, {
      kind: "angebot",
      id: "a",
      scheduled: mail({ status: "unresolved", note: "Ungeklärt." }),
      onEdit: undefined,
      onCancelled: () => {},
    });
    const ersetzt = renderToStaticMarkup(eintrag);
    expect(ersetzt).toContain(">Meldung verwerfen</button>");
    expect(ersetzt).not.toContain("Neu senden");
  });

  it("ersetzt den Knopf zum Senden nur, solange etwas offen ist", () => {
    expect([mail(), mail({ status: "sending" }), mail({ status: "failed" }), mail({ status: "unresolved" })].every(isOpen)).toBe(true);
    expect(isOpen(mail({ status: "dropped" }))).toBe(false);
    expect(isOpen(null)).toBe(false);
  });

  it("nennt dem Server den gezeigten Eintrag, auch ob er schon als ungeklärt dastand", () => {
    expect(seenMail(mail())).toEqual({ id: "geplant", unresolved: false });
    expect(seenMail(mail({ status: "unresolved" }))).toEqual({ id: "geplant", unresolved: true });
    // Ein entfallener ist nicht mehr offen: „Angebot senden“ muss danach gehen
    expect([seenMail(mail({ status: "dropped" })), seenMail(null)]).toEqual([null, null]);
  });

  it("kennt erst das Formular den geplanten Versand, meldet es ihn, ohne eine Warnung zu behaupten", () => {
    const seite = { id: "geplant", unresolved: true };
    expect(seenInForm(null, { id: "formular" })).toEqual({ id: "formular", unresolved: false });
    expect(seenInForm(seite, { id: "formular" })).toBe(seite);
    expect([seenInForm(null, null), seenInForm(null, undefined)]).toEqual([null, null]);
  });

  it("weiß nach der Meldung „Ungeklärt“ davon, nach einem gescheiterten Versand nicht", () => {
    const seen = { id: "geplant", unresolved: false };
    expect(seenAfterSend(seen, { unresolved: true })).toEqual({ id: "geplant", unresolved: true });
    expect(seenAfterSend(seen, {})).toBe(seen);
    expect(seenAfterSend(null, { unresolved: true })).toBeNull();
  });
});
