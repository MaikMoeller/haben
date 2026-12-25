import type { InvoiceListStatus } from "@haben/core";
import { expect, it } from "vitest";
import { filterRechnungen, profileMitRechnungen } from "./rechnungsliste.ts";

const alle: InvoiceListStatus[] = ["entwurf", "offen", "teilbezahlt", "bezahlt", "ausgebucht", "ueberfaellig", "storniert", "storno", "korrektur"];
const liste = alle.map((listStatus) => ({ listStatus, issueDate: "2026-07-01", markenprofil: null }));

it("gruppiert die Zustände und zeigt Storno und Korrektur nur unter Alle", () => {
  expect(filterRechnungen(liste, {}).treffer).toEqual(liste);
  for (const [status, erwartet] of [
    ["entwurf", ["entwurf"]],
    ["offen", ["offen", "teilbezahlt", "ueberfaellig"]],
    ["ueberfaellig", ["ueberfaellig"]],
    ["erledigt", ["bezahlt", "ausgebucht", "storniert"]],
  ] as const) {
    const { treffer, ueberfaellig } = filterRechnungen(liste, { status });
    expect(treffer.map((r) => r.listStatus)).toEqual(erwartet);
    expect(ueberfaellig).toBe(1);
  }
});

it("nimmt das eingetragene Rechnungsdatum auch bei Entwürfen und zählt nur im gewählten Zeitraum", () => {
  const rechnungen = [...liste, { listStatus: "ueberfaellig" as const, issueDate: "2026-06-30", markenprofil: null }];
  const zeitraum = { von: "2026-07-01", bis: "2026-09-30" };
  expect(filterRechnungen(rechnungen, { ...zeitraum, status: "entwurf" })).toEqual({ treffer: [liste[0]], ueberfaellig: 1 });
  expect(filterRechnungen(rechnungen, { bis: "2026-06-29" })).toEqual({ treffer: [], ueberfaellig: 0 });
});

it("filtert nach Markenprofil (#245); ohne Angabe zählt eine Rechnung zum Standardprofil, eine mit gelöschtem Profil nur unter Alle", () => {
  const vonProfil = (markenprofil: string | null, listStatus: InvoiceListStatus = "ueberfaellig") => ({ listStatus, issueDate: "2026-07-01", markenprofil });
  const [alt, firma, studio, geloescht] = [vonProfil(null), vonProfil("firma"), vonProfil("studio", "bezahlt"), vonProfil("weg")];
  const rechnungen = [alt, firma, studio, geloescht];
  expect(filterRechnungen(rechnungen, {}).treffer).toEqual(rechnungen);
  expect(filterRechnungen(rechnungen, { profil: { id: "firma", isDefault: true } })).toEqual({ treffer: [alt, firma], ueberfaellig: 2 });
  expect(filterRechnungen(rechnungen, { profil: { id: "studio", isDefault: false } })).toEqual({ treffer: [studio], ueberfaellig: 0 });
  expect(filterRechnungen(rechnungen, { profil: { id: "studio", isDefault: false }, status: "offen" }).treffer).toEqual([]);
});

it("bietet nur Markenprofile mit Rechnungen an, das gewählte bleibt", () => {
  const profile = [
    { id: "firma", isDefault: true },
    { id: "studio", isDefault: false },
    { id: "verlag", isDefault: false },
  ];
  const ids = (liste: { markenprofil: string | null }[], gewaehlt?: string) => profileMitRechnungen(profile, liste, gewaehlt).map((p) => p.id);
  expect(ids([{ markenprofil: null }, { markenprofil: "verlag" }])).toEqual(["firma", "verlag"]);
  expect(ids([{ markenprofil: "verlag" }], "studio")).toEqual(["studio", "verlag"]);
});
