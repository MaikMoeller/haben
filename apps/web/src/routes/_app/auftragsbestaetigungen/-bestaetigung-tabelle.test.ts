import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";

/* Spalte „Lieferstand“ in der Liste der Auftragsbestätigungen, auch bei ausgeblendeten Lieferscheinen (#2712) */

const ausgeblendet = vi.hoisted(() => new Set<string>());
vi.mock("@tanstack/react-router", () => ({ Link: ({ children }: { children: unknown }) => createElement("a", null, children as never) }));
vi.mock("../../../lib/use-bereich.ts", () => ({ useBereichAktiv: (bereich: string) => !ausgeblendet.has(bereich) }));
vi.mock("../../../components/ZeilenAktionen.tsx", () => ({ ZeilenAktionen: () => null }));

const { ConfirmationTable } = await import("./-bestaetigung-tabelle.tsx");

const zeile = (number: string, delivery: string, felder = {}) => ({
  id: number,
  number,
  customer: "Muster GmbH",
  issueDate: "2026-10-02",
  gross: 119_000,
  currency: "EUR",
  externalSource: null,
  externalId: null,
  delivery,
  ...felder,
});
/** Kopf und Zeilen als Text */
const liste = (...rows: ReturnType<typeof zeile>[]) =>
  renderToStaticMarkup(createElement(ConfirmationTable, { rows } as unknown as Parameters<typeof ConfirmationTable>[0]))
    .split('class="doc-wrap"')
    .map((teil) => teil.replace(/<[^>]*>/g, " "));

beforeEach(() => ausgeblendet.clear());

it("nennt den Lieferstand jeder Bestätigung", () => {
  const [kopf, offen, teil, ganz] = liste(zeile("AB-1", "none"), zeile("AB-2", "partial"), zeile("AB-3", "complete"));
  expect(kopf).toContain("Lieferstand");
  expect(offen).toContain("Nicht geliefert");
  expect(teil).toContain("Teilgeliefert");
  expect(ganz).toMatch(/ Geliefert/);
});

it("nennt ein Storno des ganzen Auftrags und des Rests (#4707)", () => {
  const [, ganz, rest] = liste(zeile("AB-1", "cancelled"), zeile("AB-2", "restCancelled"));
  expect(ganz).toContain("Storniert");
  expect(rest).toContain("Rest storniert");
});

it("zeigt ihn bei ausgeblendeten Lieferscheinen nur, wo schon geliefert ist", () => {
  ausgeblendet.add("/lieferscheine");
  const [kopf, offen, teil] = liste(zeile("AB-1", "none"), zeile("AB-2", "partial"));
  expect(kopf).toContain("Lieferstand");
  expect(offen).not.toContain("geliefert");
  expect(teil).toContain("Teilgeliefert");
  expect(liste(zeile("AB-1", "none"))[0]).not.toContain("Lieferstand");
});

it("kennzeichnet, was schon per E-Mail hinausging (#4386)", () => {
  const [, gesendet, offen] = liste(zeile("AB-1", "none", { mailed: true }), zeile("AB-2", "none", { mailed: false }));
  expect(gesendet).toContain("per E-Mail versendet");
  expect(offen).not.toContain("per E-Mail versendet");
});
