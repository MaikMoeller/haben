import { describe, expect, it } from "vitest";
import { kostenNachWechsel, kostenstellenDesProfils } from "./marken-kostenstellen.ts";

const vorgabe = (defaultKost1Id: string | null, defaultKost2Id: string | null = null) => ({ defaultKost1Id, defaultKost2Id });
/** Kostenstellen eines Profils, beide aktiv */
const marke = (kost1: string | null, kost2: string | null = null) => ({ ...vorgabe(kost1, kost2), gewaehlteKost1Id: kost1, gewaehlteKost2Id: kost2 });
const KEINE = marke(null);
const FIRMA = { id: "firma", isDefault: true, ...KEINE };
const STUDIO = { id: "studio", isDefault: false, ...marke("kost-studio", "team-studio") };
const profile = [FIRMA, STUDIO];

describe("Kostenstellen des Markenprofils (#245)", () => {
  it("kommen vom gewählten Profil, ohne Wahl vom Standardprofil, und fehlen ohne Profile", () => {
    expect(kostenstellenDesProfils(profile, "studio")).toEqual(marke("kost-studio", "team-studio"));
    expect(kostenstellenDesProfils(profile, null)).toEqual(KEINE);
    expect(kostenstellenDesProfils(profile, "")).toEqual(KEINE);
    expect(kostenstellenDesProfils([{ ...FIRMA, ...marke(null, "team-firma") }, STUDIO], "")).toEqual(marke(null, "team-firma"));
    expect(kostenstellenDesProfils([], "studio")).toEqual(KEINE);
  });

  it("gelten nicht für eine Anzahlung, wohl aber für Teilleistung und Schlussrechnung", () => {
    expect(kostenstellenDesProfils(profile, "studio", { variant: "abschlag", advanceType: "anzahlung" })).toEqual(KEINE);
    // Ohne Angabe ist ein Abschlag eine Anzahlung (draftValues)
    expect(kostenstellenDesProfils(profile, "studio", { variant: "abschlag" })).toEqual(KEINE);
    for (const art of [{ variant: "abschlag", advanceType: "teilleistung" } as const, { variant: "schluss", advanceType: "anzahlung" } as const]) {
      expect(kostenstellenDesProfils(profile, "studio", art)).toEqual(marke("kost-studio", "team-studio"));
    }
  });

  it("wechseln mit dem Profil samt den Positionen, die ihm folgten, hin und zurück", () => {
    const ohne = { ...vorgabe(null), lines: [{ kost1Id: null, kost2Id: null }, {}, { kost1Id: "projekt", kost2Id: null }] };
    const studio = {
      ...vorgabe("kost-studio", "team-studio"),
      lines: [{ kost1Id: "kost-studio", kost2Id: "team-studio" }, {}, { kost1Id: "projekt", kost2Id: "team-studio" }],
    };
    expect(kostenNachWechsel(ohne, KEINE, STUDIO)).toEqual(studio);
    expect(kostenNachWechsel(studio, STUDIO, KEINE)).toEqual(ohne);
  });

  it("lassen eine selbst gewählte Vorgabe und eine bewusst leere Position stehen", () => {
    const verlag = marke("kost-verlag");
    const eigen = { ...vorgabe("projekt"), lines: [{ kost1Id: "projekt" }, { kost1Id: null }] };
    expect(kostenNachWechsel(eigen, marke("kost-studio"), verlag)).toEqual(eigen);
    expect(kostenNachWechsel(eigen, KEINE, verlag)).toEqual(eigen);
    const bewusstOhne = { ...vorgabe("kost-studio"), lines: [{ kost1Id: null }] };
    expect(kostenNachWechsel(bewusstOhne, marke("kost-studio"), verlag)).toEqual({ ...vorgabe("kost-verlag"), lines: [{ kost1Id: null }] });
  });

  it("wechseln an einer Position der bisherigen Marke auch, wenn die Vorgabe für neue Positionen eine eigene ist", () => {
    const rechnung = { ...vorgabe("projekt"), lines: [{ kost1Id: "kost-studio" }, { kost1Id: "projekt" }] };
    expect(kostenNachWechsel(rechnung, marke("kost-studio"), marke("kost-verlag"))).toEqual({
      ...vorgabe("projekt"),
      lines: [{ kost1Id: "kost-verlag" }, { kost1Id: "projekt" }],
    });
  });

  it("wechseln je Feld für sich: Eine eigene KOST1, etwa ein Fahrzeug, hält die KOST2 der Marke nicht auf", () => {
    const rechnung = { ...vorgabe("fahrzeug", "team-studio"), lines: [{ kost1Id: "fahrzeug", kost2Id: "team-studio" }] };
    expect(kostenNachWechsel(rechnung, marke(null, "team-studio"), marke(null, "team-verlag"))).toEqual({
      ...vorgabe("fahrzeug", "team-verlag"),
      lines: [{ kost1Id: "fahrzeug", kost2Id: "team-verlag" }],
    });
  });

  it("nehmen auch eine inzwischen archivierte der bisherigen Marke mit; bleibt die Wahl gleich, bleibt sie stehen", () => {
    const archiviert = { ...marke("kost-studio"), defaultKost1Id: null };
    const verlag = marke("kost-verlag");
    const vorher = { ...vorgabe("kost-studio"), lines: [{ kost1Id: "kost-studio" }, { kost1Id: null }] };
    expect(kostenNachWechsel(vorher, archiviert, verlag)).toEqual({ ...vorgabe("kost-verlag"), lines: [{ kost1Id: "kost-verlag" }, { kost1Id: null }] });
    expect(kostenNachWechsel(vorher, archiviert, archiviert)).toEqual(vorher);
    const danachAngelegt = { ...vorgabe(null), lines: [{ kost1Id: null }] };
    expect(kostenNachWechsel(danachAngelegt, archiviert, verlag)).toEqual({ ...vorgabe("kost-verlag"), lines: [{ kost1Id: "kost-verlag" }] });
  });
});
