import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

const VERBINDUNG = "11111111-1111-4111-8111-111111111111";
const START = new Date("2026-12-01T10:00:00Z");
const ENDE = new Date("2026-12-01T10:05:00Z");

describe.skipIf(!testDatabaseUrl)("Abrufprotokoll (Postgres)", () => {
  let protokoll: typeof import("./index.ts");
  let sql: postgres.Sql;

  beforeAll(async () => {
    sql = await setupTestDb();
    protokoll = await import("./index.ts");
  }, 60_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate abruf_laeufe, audit_log, audit_chain restart identity cascade`;
  });

  it("schreibt eine Zeile, bereinigt Zugangsdaten und steht im Audit-Log", async () => {
    await protokoll.schreibeAbrufLauf("test-user", {
      anbieter: "stripe",
      verbindungId: VERBINDUNG,
      verbindungName: "Shop DE",
      ausloeser: "hand",
      gestartetAm: START,
      beendetAm: ENDE,
      ergebnis: "fehler",
      meldung: "Stripe: Authorization: Bearer rk_live_abcdefgh1234 abgelehnt",
    });
    const [row] = await sql`select * from abruf_laeufe`;
    expect(row).toMatchObject({ anbieter: "stripe", verbindung_name: "Shop DE", ausloeser: "hand", ergebnis: "fehler" });
    expect(row!.meldung).toContain("[entfernt]");
    expect(row!.meldung).not.toContain("abcdefgh1234");
    const audit = await sql`select action from audit_log where table_name = 'abruf_laeufe' and row_id = ${String(row!.id)}`;
    expect(audit.map((a) => a.action)).toEqual(["INSERT"]);
  });

  it("lässt sich weder ändern noch löschen noch leeren", async () => {
    await protokoll.schreibeAbrufLauf("test-user", {
      anbieter: "bank",
      verbindungId: VERBINDUNG,
      verbindungName: "Sparkasse · FinTS",
      ausloeser: "zeitplan",
      gestartetAm: START,
      beendetAm: ENDE,
      ergebnis: "nichts_neu",
    });
    await expect(sql`update abruf_laeufe set ergebnis = 'ok'`).rejects.toThrow(/nur ergänzt/);
    await expect(sql`delete from abruf_laeufe`).rejects.toThrow(/nur ergänzt/);
    await expect(sql`truncate abruf_laeufe`).rejects.toThrow(/nicht geleert/);
  });

  it("liest gefiltert, begrenzt und merkt sich den letzten Lauf", async () => {
    const anlegen = (anbieter: "bank" | "etsy" | "wechselkurse", ergebnis: "ok" | "fehler", tag: number) =>
      protokoll.schreibeAbrufLauf("test-user", {
        anbieter,
        ...(anbieter === "wechselkurse" ? {} : { verbindungId: VERBINDUNG, verbindungName: anbieter === "bank" ? "Sparkasse" : "Etsy" }),
        ausloeser: "zeitplan",
        gestartetAm: new Date(Date.UTC(2026, 11, tag, 6)),
        beendetAm: new Date(Date.UTC(2026, 11, tag, 6, 1)),
        ergebnis,
        ...(ergebnis === "fehler" ? { meldung: "kaputt" } : anbieter === "wechselkurse" ? { neueKurse: 2 } : { neueUmsaetze: 2 }),
      });
    await anlegen("bank", "fehler", 1);
    await anlegen("etsy", "ok", 2);
    await anlegen("wechselkurse", "ok", 3);

    const seite = await protokoll.listAbrufLaeufe({ limit: 2 });
    expect(seite.gesamt).toBe(3);
    expect(seite.eintraege).toHaveLength(2);
    expect(seite.eintraege[0]?.anbieter).toBe("wechselkurse");
    expect(seite.hatMehr).toBe(true);
    expect(seite.letzter).toMatchObject({ anbieter: "wechselkurse", ergebnis: "ok" });

    const gefiltert = await protokoll.listAbrufLaeufe({ anbieter: "bank", ergebnis: "fehler" });
    expect(gefiltert.gesamt).toBe(1);
    expect(gefiltert.hatMehr).toBe(false);
    expect(gefiltert.eintraege[0]?.meldung).toBe("kaputt");

    const zweite = await protokoll.listAbrufLaeufe({ limit: 2, before: seite.eintraege.at(-1)!.id });
    expect(zweite.eintraege).toHaveLength(1);
    expect(zweite.eintraege[0]?.anbieter).toBe("bank");
    expect(zweite.gesamt).toBe(3);
    expect(zweite.hatMehr).toBe(false);

    // Ein Lauf im Hintergrund wächst in `gesamt`, darf „Mehr anzeigen“ aber nicht wieder öffnen (#2989)
    await anlegen("bank", "ok", 4);
    const nochmal = await protokoll.listAbrufLaeufe({ limit: 2, before: zweite.eintraege.at(-1)!.id });
    expect(nochmal.eintraege).toHaveLength(0);
    expect(nochmal.gesamt).toBe(4);
    expect(nochmal.hatMehr).toBe(false);

    const zeitraum = await protokoll.listAbrufLaeufe({ von: "2026-12-02", bis: "2026-12-02" });
    expect(zeitraum.gesamt).toBe(1);
    expect(zeitraum.eintraege[0]?.anbieter).toBe("etsy");
  });

  it("filtert den Tag in deutscher Zeit, nicht in UTC (#2874)", async () => {
    // 01.12. 23:30 UTC ist in Berlin schon der 02.12.
    await protokoll.schreibeAbrufLauf("test-user", {
      anbieter: "bank",
      verbindungId: VERBINDUNG,
      verbindungName: "Sparkasse",
      ausloeser: "hand",
      gestartetAm: new Date("2026-12-01T23:30:00Z"),
      beendetAm: new Date("2026-12-01T23:31:00Z"),
      ergebnis: "ok",
      neueUmsaetze: 1,
    });
    expect((await protokoll.listAbrufLaeufe({ von: "2026-12-02", bis: "2026-12-02" })).gesamt).toBe(1);
    expect((await protokoll.listAbrufLaeufe({ von: "2026-12-01", bis: "2026-12-01" })).gesamt).toBe(0);
  });

  it("schreibt auch bei einer Ausnahme einen Fehler und reicht sie weiter", async () => {
    await expect(
      protokoll.mitAbrufprotokoll(
        "test-user",
        { anbieter: "bank", verbindungId: VERBINDUNG, verbindungName: "Sparkasse", ausloeser: "zeitplan" },
        async () => {
          throw new Error("kaputt");
        },
        () => ({ ergebnis: "ok" }),
      ),
    ).rejects.toThrow("kaputt");
    const [row] = await sql`select ergebnis, meldung from abruf_laeufe`;
    expect(row).toMatchObject({ ergebnis: "fehler", meldung: "kaputt" });
  });

  it("nennt die Konten, die ein Lauf nicht geholt hat, auch nach einer Ausnahme; ein gelungener nennt keine (#4221)", async () => {
    const konten = [
      { kontoId: "a", kontoName: "Geschäftskonto" },
      { kontoId: "b", kontoName: "Rücklagen" },
    ];
    const geholt = { art: "konto" as const, ...konten[0]!, von: null, bis: null, neu: 1 };
    const stamm = { anbieter: "bank" as const, verbindungId: VERBINDUNG, verbindungName: "Testbank", ausloeser: "hand" as const, konten };
    for (const ergebnis of ["teilweise", "ok"] as const) {
      await protokoll.mitAbrufprotokoll(
        "test-user",
        stamm,
        async () => 1,
        () => ({ ergebnis, bezug: [geholt] }),
      );
    }
    const kaputt = async () => {
      throw new Error("Netz weg");
    };
    await expect(protokoll.mitAbrufprotokoll("test-user", stamm, kaputt, () => ({ ergebnis: "ok" }))).rejects.toThrow("Netz weg");
    const offen = konten.map((k) => ({ art: "konto_offen", ...k }));
    expect((await sql`select bezug from abruf_laeufe order by id`).map((l) => l.bezug)).toEqual([[geholt, offen[1]], [geholt], offen]);
  });

  it("bereinigt typische Schlüssel und kürzt lange Texte", () => {
    expect(protokoll.bereinigeMeldung("Bearer abcdefghij")).toBe("Bearer [entfernt]");
    expect(protokoll.bereinigeMeldung("api_key=sk_live_12345678")).toContain("[entfernt]");
    expect(protokoll.bereinigeMeldung("https://example.test?access_token=geheim&x=1")).not.toContain("geheim");
    expect(protokoll.bereinigeMeldung("x".repeat(5000))).toHaveLength(protokoll.MELDUNG_MAX);
  });

  it("bereinigt Geheimnisse aus JSON-Antworten und Anbieterformen", () => {
    const faelle: [string, string][] = [
      ['{"error":"invalid_request","client_secret":"EL-9a8b7c6d5e4f3a2b1c0d"}', "EL-9a8b7c6d5e4f3a2b1c0d"],
      ['{"error":"invalid_request","api_key":"1234567890abcdef1234567890abcdef"}', "1234567890abcdef1234567890abcdef"],
      ["Authorization: token abcdefghijklmnopqrstuvwxyz", "abcdefghijklmnopqrstuvwxyz"],
      ["secret_key=s3cr3t-key-abcdef", "s3cr3t-key-abcdef"],
      ["Vivid lehnt den Schlüssel vivid_sk_v1_live_7f3a9c2e1b4d4a5f9c8e7d6a5b4c3d2e ab.", "vivid_sk_v1_live_7f3a9c2e1b4d4a5f9c8e7d6a5b4c3d2e"],
      ['{"message":"Atzr|IwEBIabcdefghijklmnopqrstuvwxyz0123456789 is invalid"}', "Atzr|IwEBIabcdefghijklmnopqrstuvwxyz0123456789"],
      ["PIN 12345678 falsch, TAN 987654 verbraucht.", "12345678"],
    ];
    for (const [text, geheimnis] of faelle) expect(protokoll.bereinigeMeldung(text), text).not.toContain(geheimnis);
    expect(protokoll.bereinigeMeldung("PIN 12345678 falsch, TAN 987654 verbraucht.")).not.toContain("987654");
  });

  it("bewertet Umsätze und Kurse", () => {
    expect(protokoll.bewerteUmsatzlauf({ neu: 0, fehler: false, unvollstaendig: false }).ergebnis).toBe("nichts_neu");
    expect(protokoll.bewerteUmsatzlauf({ neu: 2, fehler: false, unvollstaendig: false }).ergebnis).toBe("ok");
    expect(protokoll.bewerteUmsatzlauf({ neu: 2, fehler: true, unvollstaendig: false }).ergebnis).toBe("teilweise");
    expect(protokoll.bewerteUmsatzlauf({ neu: 0, fehler: true, unvollstaendig: false }).ergebnis).toBe("fehler");
    expect(protokoll.bewerteUmsatzlauf({ neu: 0, fehler: false, unvollstaendig: true }).ergebnis).toBe("teilweise");
    expect(protokoll.bewerteKurslauf({ neu: 2, geaendert: 1 })).toMatchObject({ ergebnis: "ok", neueKurse: 2, geaenderteKurse: 1 });
    expect(protokoll.bewerteKurslauf({ neu: 0, geaendert: 0 }).ergebnis).toBe("nichts_neu");
  });
});
