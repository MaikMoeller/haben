import { describe, expect, it, vi } from "vitest";
import { testDatabaseUrl } from "../../test-db.ts";
import { today } from "../../today.ts";
import { ACTOR, bankabrufTest, IBAN_EB, IBAN_FINTS, NEU } from "./test-bankabruf.ts";

/*
 * Was den Zugang bei der Bank schützt, wenn ein KI-Assistent abruft (#3886): nie neben einem Schritt der Person, nicht in
 * einer Schleife, und nichts Geheimes in der Antwort.
 */

describe.skipIf(!testDatabaseUrl)("KI-Assistent: Schutz beim Bankabruf (Postgres, #3886)", () => {
  const t = bankabrufTest();
  const { aufruf, eb, ebVerbinden, eine, fintsStatus, fintsVerbinden, fintsZugang, gesternAbgerufen, kontoId, umsaetze } = t;

  /** Anmeldungen bei der FinTS-Bank */
  const anmeldungen = () => t.testbank.zustand.anfragen.filter((a) => a.segmente.includes("HKIDN")).length;

  /** Hält die Bank an, bis `waehrenddessen` fertig ist: So lange spricht `schritt` mit ihr */
  async function waehrend<T>(schritt: () => Promise<T>, waehrenddessen: () => Promise<void>): Promise<T> {
    // let: den Auflöser gibt erst das Promise heraus
    let weiter = () => {};
    t.leitung.zustand.frei = new Promise<void>((resolve) => {
      weiter = resolve;
    });
    const ergebnis = schritt();
    try {
      await vi.waitFor(() => expect(t.leitung.zustand.gehalten).toBe(1), { timeout: 10_000 });
      await waehrenddessen();
    } finally {
      weiter();
      t.leitung.zustand.frei = Promise.resolve();
    }
    return ergebnis;
  }

  const beschaeftigt = async () => {
    expect(await eine()).toMatchObject({ abgerufen: false, neu: 0, meldung: expect.stringContaining("Über FinTS läuft in Haben gerade") });
    expect(t.leitung.zustand.gehalten).toBe(1);
  };

  describe("meldet sich nicht neben der Person bei der FinTS-Bank an", () => {
    it("solange im Browser eine TAN-Abfrage offen ist; sie bleibt gültig", async () => {
      const id = await fintsVerbinden();
      umsaetze[IBAN_FINTS]!.push(NEU);
      t.testbank.zustand.scaBeiUmsaetzen = true;
      const tan = await t.bank.fintsAbrufen(ACTOR, id, today());
      if (tan.art !== "tan") throw new Error("TAN erwartet");
      expect(await fintsStatus()).toBe("aktiv");

      const anfragen = t.testbank.zustand.anfragen.length;
      expect(await eine()).toMatchObject({ abgerufen: false, meldung: expect.stringContaining("Über FinTS läuft in Haben gerade") });
      expect(t.testbank.zustand.anfragen).toHaveLength(anfragen);

      t.testbank.zustand.freigegeben = true;
      expect(await t.bank.fintsFortsetzen(ACTOR, tan.vorgang, {})).toMatchObject({ art: "fertig", ok: true, neu: 1 });
    });

    it("solange die Bank die Freigabe einer TAN-Abfrage prüft", async () => {
      const id = await fintsVerbinden();
      umsaetze[IBAN_FINTS]!.push(NEU);
      t.testbank.zustand.scaBeiUmsaetzen = true;
      const tan = await t.bank.fintsAbrufen(ACTOR, id, today());
      if (tan.art !== "tan") throw new Error("TAN erwartet");
      t.testbank.zustand.freigegeben = true;
      expect(await waehrend(() => t.bank.fintsFortsetzen(ACTOR, tan.vorgang, {}), beschaeftigt)).toMatchObject({ art: "fertig", ok: true, neu: 1 });
    });

    it("solange „Jetzt abrufen“ noch läuft", async () => {
      const id = await fintsVerbinden();
      const vorher = anmeldungen();
      expect(await waehrend(() => t.bank.fintsAbrufen(ACTOR, id, today()), beschaeftigt)).toMatchObject({ art: "fertig", ok: true });
      expect(anmeldungen()).toBe(vorher + 1);
    });

    it("solange der tägliche Abruf läuft", async () => {
      await fintsVerbinden();
      const vorher = anmeldungen();
      await waehrend(() => t.bank.runDueFintsSyncs(new Date()), beschaeftigt);
      expect(anmeldungen()).toBe(vorher + 1);
    });

    it("solange sie den Zugang einrichtet", async () => {
      await fintsVerbinden();
      const schritt = await waehrend(() => t.bank.fintsVerbinden(ACTOR, fintsZugang(), today()), beschaeftigt);
      if (schritt.art !== "verfahren") throw new Error("Verfahren erwartet");
      t.bank.fintsVerwerfen(ACTOR, schritt.vorgang);
    });

    it("gleich nach einer abgebrochenen TAN-Abfrage: erst, wenn die Freigabe in der App der Bank abgelaufen ist", async () => {
      const id = await fintsVerbinden();
      t.testbank.zustand.scaBeiUmsaetzen = true;
      const tan = await t.bank.fintsAbrufen(ACTOR, id, today());
      if (tan.art !== "tan") throw new Error("TAN erwartet");
      t.bank.fintsVerwerfen(ACTOR, tan.vorgang);

      const vorher = anmeldungen();
      expect(await eine()).toMatchObject({ abgerufen: false, meldung: expect.stringContaining("in zehn Minuten") });
      expect(anmeldungen()).toBe(vorher);
      expect(t.bank.fintsVorgangOffen(Date.now() + 10 * 60_000)).toBe(false);
    });
  });

  describe("fragt eine Bank nicht in einer Schleife", () => {
    it("FinTS: nach einer Ablehnung der Bank gar nicht mehr, damit sie den Zugang nicht sperrt", async () => {
      await fintsVerbinden();
      await t.sql`update fints_connections set status = 'fehler', last_error = 'PIN ungültig.'`;
      const anfragen = t.testbank.zustand.anfragen.length;
      expect(await eine()).toMatchObject({ abgerufen: false, meldung: expect.stringContaining("„Zugang ändern“") });
      expect(t.testbank.zustand.anfragen).toHaveLength(anfragen);
    });

    it("erst nach zehn Minuten wieder, auch nach einem gescheiterten Abruf", async () => {
      await fintsVerbinden();
      t.testbank.zustand.nichtErreichbar = true;
      expect(await eine()).toMatchObject({ abgerufen: false, meldung: expect.stringMatching(/503/) });
      t.testbank.zustand.nichtErreichbar = false;
      const anfragen = t.testbank.zustand.anfragen.length;
      expect(await eine()).toMatchObject({ abgerufen: false, meldung: expect.stringContaining("keine 10 Minuten her") });
      expect(t.testbank.zustand.anfragen).toHaveLength(anfragen);

      await gesternAbgerufen();
      expect(await eine()).toMatchObject({ abgerufen: true });
      expect(await eine()).toMatchObject({ abgerufen: false, meldung: expect.stringContaining("keine 10 Minuten her") });
    });

    it("Enable Banking: höchstens bis zum dritten Abruf in 24 Stunden, der vierte bleibt dem täglichen", async () => {
      const verbindungId = await ebVerbinden();
      const lauf = (vorStunden: number) =>
        t.sql`insert into abruf_laeufe (anbieter, verbindung_id, verbindung_name, ausloeser, gestartet_am, beendet_am, ergebnis)
          values ('bank', ${verbindungId}, 'Beispielbank', 'hand', now() - make_interval(hours => ${vorStunden}), now(), 'ok')`;
      await lauf(25);
      await lauf(3);
      await lauf(2);
      expect(await eine()).toMatchObject({ abgerufen: true });

      await gesternAbgerufen();
      await lauf(3);
      await lauf(2);
      await lauf(1);
      const { abrufe } = eb.zustand;
      expect(await eine()).toMatchObject({ abgerufen: false, meldung: expect.stringContaining("In den letzten 24 Stunden gab es schon 3 Abrufe") });
      expect(eb.zustand.abrufe).toBe(abrufe);
    });

    it("lehnt einen zweiten Aufruf ab, solange der erste läuft", async () => {
      await fintsVerbinden();
      const antworten = await Promise.all([aufruf(), aufruf()]);
      expect(antworten.map((a) => a.fehler).filter(Boolean)).toEqual([expect.stringContaining("ruft gerade schon Umsätze ab")]);
      expect(await t.sql`select count(*)::int as n from abruf_laeufe`).toEqual([{ n: 1 }]);
    });
  });

  describe("gibt nichts weiter, was nur in Haben stehen soll", () => {
    it("FinTS: statt des Satzes der Bank zu einer abgelehnten PIN den eigenen", async () => {
      await fintsVerbinden();
      const { fintsGeheimnisLesen, fintsGeheimnisVerschluesseln } = await import("../bank/fints-geheim.ts");
      const [zugang] = await t.sql<{ ciphertext: Buffer }[]>`select ciphertext from fints_connections`;
      const falsch = fintsGeheimnisVerschluesseln({ ...fintsGeheimnisLesen(zugang!.ciphertext), pin: "99999" });
      await t.sql`update fints_connections set ciphertext = ${falsch}`;
      const { meldung, abgerufen } = await eine();
      expect(abgerufen).toBe(false);
      expect(meldung).toContain("„Zugang ändern“");
      expect(meldung).not.toContain("PIN ungültig");
    });

    it("Enable Banking: Zugangsdaten in einer Fehlermeldung fallen weg, eine lange wird gekürzt", async () => {
      await ebVerbinden();
      Object.assign(eb.zustand, { status: 500, meldung: `Authorization: Bearer eyJhbGciOiJSUzI1NiJ9.GEHEIM access_token=GEHEIM ${"x".repeat(50_000)}` });
      const { meldung } = await eine();
      expect(meldung).toContain("[entfernt]");
      expect(meldung).not.toContain("GEHEIM");
      expect(meldung.length).toBeLessThanOrEqual(4000);
    });

    it("ein ausgeschlossenes Konto: weder Name noch Kennung, und es lässt sich nicht wählen", async () => {
      await ebVerbinden();
      await fintsVerbinden();
      const id = await kontoId(IBAN_EB);
      await t.bank.excludeAccount(ACTOR, id);
      const { antwort } = await aufruf();
      expect(JSON.stringify(antwort)).not.toContain(id);
      expect(antwort!.verbindungen.flatMap((v) => v.konten)).toHaveLength(1);
      expect((await aufruf({ kontoId: id })).fehler).toContain("Dieses Konto hat keine Verbindung");
    });
  });
});
