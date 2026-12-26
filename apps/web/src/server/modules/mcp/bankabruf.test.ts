import { describe, expect, it } from "vitest";
import { leeren, testDatabaseUrl } from "../../test-db.ts";
import { today } from "../../today.ts";
import { ACTOR, bankabrufTest, fakeStripe, IBAN_EB, IBAN_FINTS, NEU, type Scope } from "./test-bankabruf.ts";

/*
 * Bankabruf über den KI-Assistenten (#3886, Stufe 2) gegen eine nachgebaute FinTS-Bank und ein nachgebautes Enable Banking:
 * dasselbe Ergebnis wie „Jetzt abrufen“, nur mit eigenem Recht. Was den Zugang bei der Bank schützt, steht in
 * bankabruf-schutz.test.ts.
 */

describe.skipIf(!testDatabaseUrl)("KI-Assistent: Bankabruf (Postgres, #3886)", () => {
  const t = bankabrufTest();
  const { aufruf, eb, ebVerbinden, eine, fintsStatus, fintsVerbinden, gesternAbgerufen, kontoId, rpc, token, umsaetze, vivid, zeilen } = t;

  it("zeigt und erlaubt den Abruf nur mit haben:bankabruf", async () => {
    await fintsVerbinden();
    const anfragen = t.testbank.zustand.anfragen.length;
    for (const scopes of [["haben:lesen"], ["haben:lesen", "haben:entwuerfe"], ["rechnungen:entwuerfe", "haben:lesen"]] satisfies Scope[][]) {
      const ohne = (await token(scopes)).token;
      const liste = (await rpc(ohne, "tools/list")).result!.tools as { name: string }[];
      expect(liste.map((t) => t.name)).not.toContain("bankumsaetze_abrufen");
      expect((await aufruf({}, ohne)).antwort).toBeNull();
    }
    expect(t.testbank.zustand.anfragen).toHaveLength(anfragen);

    const mit = (await rpc(t.bearer, "tools/list")).result!.tools as { name: string; annotations: object; inputSchema: { properties: object } }[];
    const werkzeug = mit.find((t) => t.name === "bankumsaetze_abrufen")!;
    expect(werkzeug.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, openWorldHint: true });
    // Kein Feld, in das ein Assistent PIN, TAN oder Zugangsdaten schreiben könnte
    expect(Object.keys(werkzeug.inputSchema.properties)).toEqual(["kontoId"]);
    expect((await aufruf({ tan: "123456" })).fehler).not.toBeNull();
    // Das Recht liest mit, legt aber keine Entwürfe an
    expect(mit.map((t) => t.name)).toContain("bankumsaetze_ohne_zuordnung");
    expect(mit.map((t) => t.name).filter((name) => name.includes("entwurf"))).toEqual([]);
  });

  it("FinTS: holt dieselben Umsätze wie „Jetzt abrufen“ und steht mit dem Token in den Protokollen", async () => {
    const vonHand = await fintsVerbinden();
    umsaetze[IBAN_FINTS]!.push(NEU);
    expect(await t.bank.fintsAbrufen(ACTOR, vonHand, today())).toMatchObject({ art: "fertig", ok: true, neu: 1 });
    const erwartet = await zeilen();
    expect(erwartet).toHaveLength(2);

    await leeren(t.sql)`truncate bank_transactions, bank_imports, fints_connections, bank_accounts cascade`;
    umsaetze[IBAN_FINTS]!.pop();
    await fintsVerbinden();
    umsaetze[IBAN_FINTS]!.push(NEU);
    const konto = await kontoId(IBAN_FINTS);
    expect(await eine()).toEqual({
      verbindung: "Testbank",
      weg: "FinTS",
      konten: [expect.any(String)],
      abgerufen: true,
      neu: 1,
      meldung: "1 neuer Umsatz.",
      hinweise: [],
      link: `http://localhost:3000/bank?konto=${konto}`,
    });
    expect(await zeilen()).toEqual(erwartet);

    expect(await t.sql`select ausloeser, ergebnis, neue_umsaetze from abruf_laeufe`).toEqual([{ ausloeser: "hand", ergebnis: "ok", neue_umsaetze: 1 }]);
    const [eintrag] = await t.sql<{ actor: string }[]>`select actor from audit_log where table_name = 'bank_transactions' order by id desc limit 1`;
    expect(eintrag!.actor).toMatch(/^api:[0-9a-f-]{36}:Claude Code$/);
    expect(await t.sql`select tool, ok from mcp_calls`).toEqual([{ tool: "bankumsaetze_abrufen", ok: true }]);
  });

  it("FinTS: verlangt die Bank eine TAN, nennt er Grund und Link, fragt die Bank nicht noch einmal, und Haben macht weiter", async () => {
    const id = await fintsVerbinden();
    umsaetze[IBAN_FINTS]!.push(NEU);
    t.testbank.zustand.scaBeiUmsaetzen = true;
    const erst = await eine();
    expect(erst).toMatchObject({ abgerufen: false, neu: 0, link: `http://localhost:3000/bank?konto=${await kontoId(IBAN_FINTS)}` });
    expect(erst.meldung).toContain("Die Bank verlangt eine TAN");
    expect(await fintsStatus()).toBe("tan");

    // Auch nach dem Mindestabstand
    await gesternAbgerufen();
    const anfragen = t.testbank.zustand.anfragen.length;
    expect(await eine()).toMatchObject({ abgerufen: false, meldung: expect.stringContaining("Die Bank verlangt eine TAN") });
    expect(t.testbank.zustand.anfragen).toHaveLength(anfragen);

    t.testbank.zustand.freigegeben = true;
    const tan = await t.bank.fintsAbrufen(ACTOR, id, today());
    if (tan.art !== "tan") throw new Error("TAN erwartet");
    expect(await t.bank.fintsFortsetzen(ACTOR, tan.vorgang, {})).toMatchObject({ art: "fertig", ok: true, neu: 1 });
  });

  it("Enable Banking: ruft ab wie „Jetzt abrufen“ und meldet eine abgelaufene Zustimmung mit Link", async () => {
    await ebVerbinden();
    const konto = await kontoId(IBAN_EB);
    const vorher = await zeilen();
    expect(vorher).toHaveLength(1);
    expect(await eine()).toMatchObject({ verbindung: "Beispielbank", weg: "Enable Banking", abgerufen: true, neu: 0, meldung: "0 neue Umsätze." });
    expect(await zeilen()).toEqual(vorher);

    await gesternAbgerufen();
    eb.zustand.status = 401;
    expect(await eine()).toMatchObject({
      abgerufen: false,
      meldung: expect.stringContaining("Zustimmung ist vermutlich abgelaufen"),
      link: `http://localhost:3000/bank?konto=${konto}`,
    });
    const { abrufe } = eb.zustand;
    expect(await eine()).toMatchObject({ abgerufen: false, meldung: expect.stringContaining("„Neu anmelden“") });
    expect(eb.zustand.abrufe).toBe(abrufe);
  });

  it("Enable Banking: ein gescheitertes Verbinden heißt nicht abgelaufene Zustimmung", async () => {
    await ebVerbinden();
    await t.sql`update bank_connections set status = 'fehler', last_error = 'Abgebrochen', accounts = '[]'::jsonb`;
    const { meldung, abgerufen } = await eine();
    expect(abgerufen).toBe(false);
    expect(meldung).toMatch(/Verbinden .* nicht geklappt.*„Neu anmelden“/);
    expect(meldung).not.toContain("Zustimmung");
  });

  it("Vivid: ruft ab wie „Jetzt abrufen“ und versucht es mit einem abgelehnten Schlüssel nicht weiter", async () => {
    await t.bank.vividVerbinden(ACTOR, { apiKey: "vivid_sk_v1_testschluessel" });
    const vonHand = await zeilen();
    expect(vonHand).toHaveLength(1);
    await leeren(t.sql)`truncate bank_transactions, bank_imports cascade`;
    await gesternAbgerufen();
    expect(await eine()).toMatchObject({ verbindung: "Vivid", weg: "Vivid Business API", abgerufen: true, neu: 1, meldung: "1 neuer Umsatz." });
    expect(await zeilen()).toEqual(vonHand);

    await gesternAbgerufen();
    vivid.zustand.abgelehnt = true;
    expect(await eine()).toMatchObject({ abgerufen: false, neu: 0 });
    await gesternAbgerufen();
    const { abrufe } = vivid.zustand;
    expect(await eine()).toMatchObject({ abgerufen: false, meldung: expect.stringContaining("neuen") });
    expect(vivid.zustand.abrufe).toBe(abrufe);
  });

  it("Zahlungsdienstleister: ruft Stripe ab und nennt den Grund, wenn der Anbieter den Schlüssel ablehnt", async () => {
    const psp = await import("../zahlungsdienstleister/index.ts");
    const stripe = fakeStripe();
    psp.setStripeClientFactory(() => stripe.client);
    await psp.speichereVerbindung(ACTOR, { provider: "stripe", name: "Stripe", eingabe: { apiKey: "rk_live_abcdefghijklmnop" }, fetchFrom: "2019-01-01" });
    const erst = await eine();
    expect(erst).toMatchObject({ verbindung: "Stripe", weg: "Zahlungsdienstleister", abgerufen: true });
    expect(await t.sql`select count(*)::int as n from bank_transactions`).toEqual([{ n: erst.neu }]);
    expect(erst.neu).toBeGreaterThan(0);

    await gesternAbgerufen();
    stripe.zustand.abgelehnt = true;
    const { abgerufen, neu, meldung } = await eine();
    expect({ abgerufen, neu }).toEqual({ abgerufen: false, neu: 0 });
    // Dieselbe Meldung, die Haben an der Verbindung zeigt
    expect(await t.sql`select last_error from psp_connections`).toEqual([{ last_error: meldung }]);
    expect(meldung).toContain("401");
  });

  it("ruft ohne kontoId alle Verbindungen ab, FinTS zuletzt, mit kontoId nur die eine; ein Fehler hält die übrigen nicht auf", async () => {
    await ebVerbinden();
    await fintsVerbinden();
    umsaetze[IBAN_FINTS]!.push(NEU);
    eb.zustand.status = 500;
    const { antwort } = await aufruf();
    expect(antwort!.neu).toBe(1);
    expect(antwort!.verbindungen.map((v) => [v.weg, v.abgerufen])).toEqual([
      ["Enable Banking", false],
      ["FinTS", true],
    ]);

    await gesternAbgerufen();
    expect(await eine({ kontoId: await kontoId(IBAN_FINTS) })).toMatchObject({ weg: "FinTS", abgerufen: true });
    expect(eb.zustand.abrufe).toBe(0);
  });

  it("ruft ein stillgelegtes Konto nicht ab und meldet es nicht als abgerufen", async () => {
    await fintsVerbinden();
    const id = await kontoId(IBAN_FINTS);
    await t.sql`update bank_accounts set closed_on = ${today()} where id = ${id}`;
    const anfragen = t.testbank.zustand.anfragen.length;
    expect((await aufruf({ kontoId: id })).fehler).toContain("Dieses Konto hat keine Verbindung");
    expect((await aufruf()).fehler).toContain("Haben hat keine Verbindung");
    expect(t.testbank.zustand.anfragen).toHaveLength(anfragen);
  });

  it("erklärt dem Assistenten in der Anleitung, was er mit diesem Recht darf", async () => {
    const { result } = await rpc(t.bearer, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "Test", version: "1" } });
    expect(result!.instructions).toContain("startet den Abruf");
    expect(result!.instructions).not.toMatch(/kann nur lesen|legt Entwürfe/);
  });

  it("sagt, wenn es nichts abzurufen gibt", async () => {
    expect((await aufruf()).fehler).toContain("Haben hat keine Verbindung");
    const [konto] = await t.sql<{ id: string }[]>`insert into bank_accounts (name, iban) values ('Sparbuch', 'DE75512108001245126199') returning id`;
    const { fehler } = await aufruf({ kontoId: konto!.id });
    expect(fehler).toContain("Dieses Konto hat keine Verbindung");
    expect(fehler).toContain(`http://localhost:3000/bank?konto=${konto!.id}`);
    // Bei Google Play, App Store und SumUp gibt es keinen Dateiimport (#3940)
    expect(fehler).not.toContain("importieren");
  });
});
