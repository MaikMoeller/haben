import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testDatabaseUrl } from "../../test-db.ts";
import { mitKontierung } from "../belege/test-kontierung.ts";
import { AUSZAHLUNG, bankreferenzUmgebung, gutschrift, KENNUNGEN, lastschrift, type Umgebung, zahlung } from "./test-bankreferenz.ts";

/*
 * Geldtransit über die gemeinsame Referenz (#1949): PayPal nennt an der Bankgutschrift und an der Auszahlung die Kennung,
 * unter der die Bank den Umsatz führt (`bank_reference_id`). Was der Vorschlag nicht tun darf, steht in
 * paypal-bankreferenz-schutz.test.ts.
 */

const VARIANTEN = [
  ["SKR03", "ist", { "1200": -2097, "1360": 0, "1361": 2097 }],
  ["SKR04", "soll", { "1800": -2097, "1460": 0, "1461": 2097 }],
] as const;

describe.skipIf(!testDatabaseUrl)("Geldtransit über die Bankreferenz von PayPal (Postgres, #1949)", () => {
  let u: Umgebung;

  beforeAll(async () => {
    u = await bankreferenzUmgebung();
  }, 60_000);

  afterAll(async () => {
    await u?.sql.end();
  });

  /** Gebuchter Beleg der Beispiel GmbH über 6,99 € */
  const belegBuchen = async (nummer: string, documentDate = "2026-11-10") => {
    const documents = await import("../belege/documents.ts");
    const { id: beleg } = await documents.uploadDocument(u.actor, {
      bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...new TextEncoder().encode(nummer)]),
      filename: "beleg.jpg",
    });
    const angaben = { supplierName: "Beispiel GmbH", supplierUstId: "", invoiceNumber: nummer, documentDate, dueDate: null };
    await documents.updateDocument(
      u.actor,
      beleg,
      mitKontierung({ ...angaben, category: "software", payment: "bank", note: "", amounts: [{ taxRate: 1900, net: 587, tax: 112 }] }),
    );
    await documents.bookDocument(u.actor, beleg);
    return beleg;
  };

  it.each(VARIANTEN)("%s, %s: gleich hohe Lastschriften bekommen je ihr eigenes Gegenstück und lassen sich gemeinsam bestätigen", async (kr, art, salden) => {
    await u.stand(
      KENNUNGEN.flatMap((k) => [zahlung(k), gutschrift(k)]),
      KENNUNGEN.toReversed().map((k) => lastschrift(k)),
      [kr, art],
    );
    const zeilen = await u.liste();
    const ids: string[] = [];
    for (const kennung of KENNUNGEN) {
      const [von, zu] = [await u.lastschriftId(kennung), await u.id(`GUT${kennung}`)];
      ids.push(von);
      expect((await u.detail(von)).direct).toMatchObject({
        kind: "geldtransit",
        reasons: [`Dieselbe Referenz wie der Umsatz auf dem Konto PayPal: ${kennung}`],
        counterpart: { id: zu, kontoName: "PayPal", ueberReferenz: true, belegDort: true },
      });
      // Von der Seite des PayPal-Kontos aus dasselbe Paar, auch in der Liste; der Hinweis zum Beleg steht nur an der Lastschrift
      expect(zeilen.get(zu)).toMatchObject({ hint: "vorschlag", bestaetigung: { text: "Geldtransit mit Girokonto", transfer: { counterpartId: von } } });
      expect((await u.detail(zu)).direct?.counterpart).not.toHaveProperty("belegDort");
      expect((await u.detail(zu)).direct).toMatchObject({ kind: "geldtransit", counterpart: { id: von, ueberReferenz: true } });
      expect(zeilen.get(von)).toMatchObject({
        hint: "vorschlag",
        suggestion: null,
        bestaetigung: { text: "Geldtransit mit PayPal", transfer: { transactionId: von, counterpartId: zu } },
      });
    }
    expect(await u.bestaetigeVorschlaege(u.actor, ids)).toBe(6);
    expect(await u.salden()).toEqual(salden);
    // Offen bleiben nur die Zahlungen an den Händler im PayPal-Konto
    expect([...(await u.liste()).values()].filter((z) => z.open !== 0).map((z) => z.amount)).toEqual([-699, -699, -699]);
  });

  it("verbindet die Auszahlung aufs Bankkonto von beiden Seiten, auch mehr als fünf Tage auseinander", async () => {
    await u.stand(
      [
        { id: "AUS1", code: "T0403", betrag: "-50.00", tag: "2026-11-03", bankReferenz: AUSZAHLUNG },
        { id: "AUS2", code: "T0403", betrag: "-50.00", tag: "2026-11-11", bankReferenz: "12345678901234568" },
      ],
      [{ zweck: `INSTANT TRANSFER EREF: ${AUSZAHLUNG}`, betrag: "50,00" }],
    );
    const eingang = await u.id("INSTANT TRANSFER");
    // Über Betrag und Datum wäre es AUS2 vom Vortag
    expect((await u.detail(eingang)).direct?.counterpart).toMatchObject({ id: await u.id("AUS1") });
    // Zu einer Auszahlung gibt es keinen Beleg eines Einkaufs, also auch keinen Hinweis darauf
    expect((await u.detail(eingang)).direct?.counterpart).not.toHaveProperty("belegDort");
    expect((await u.detail(await u.id("AUS1"))).direct?.counterpart).toMatchObject({ id: eingang });
  });

  it("liest die Kennung auch aus der Kundenreferenz des Kontoauszugs", async () => {
    await u.stand(
      [gutschrift(KENNUNGEN[0]!), gutschrift(KENNUNGEN[1]!)],
      [{ zweck: "Einkauf Kundenreferenz", betrag: "-6,99", kundenreferenz: KENNUNGEN[1]! }],
    );
    expect((await u.detail(await u.id("Einkauf Kundenreferenz"))).direct?.counterpart).toMatchObject({
      id: await u.id(`GUT${KENNUNGEN[1]}`),
      ueberReferenz: true,
    });
  });

  it("ohne Treffer bleibt der Vorschlag über Betrag und Datum, und die Liste bietet nichts zum Bestätigen an", async () => {
    const [eins, zwei] = [KENNUNGEN[0]!, KENNUNGEN[1]!];
    // Die Bank nennt eine Kennung, zu der es im PayPal-Konto nichts gibt; eine Zeile kam ohne Bankreferenz
    await u.stand([gutschrift(eins, { bankReferenz: undefined })], [lastschrift(zwei)]);
    const umsatz = await u.lastschriftId(zwei);
    const { direct } = await u.detail(umsatz);
    expect(direct).toMatchObject({
      reasons: ["Gegenpartei ist dein Zahlungsdienstleister PayPal"],
      counterpart: { id: await u.id(`GUT${eins}`) },
    });
    expect(direct?.counterpart).not.toHaveProperty("ueberReferenz");
    expect((await u.liste()).get(umsatz)).toMatchObject({ bestaetigung: null });
  });

  it("geht vor dem Beleg über denselben Betrag: Der Aufwand gehört zur Zahlung im PayPal-Konto", async () => {
    const kennung = KENNUNGEN[0]!;
    await u.stand([gutschrift(kennung), zahlung(kennung)], []);
    const beleg = await belegBuchen("B-2026-7");
    await u.auszug([lastschrift(kennung)]);

    const umsatz = await u.lastschriftId(kennung);
    expect(await u.detail(umsatz)).toMatchObject({ suggestions: [], dauerbelege: [], direct: { kind: "geldtransit" } });
    // Von Hand bleibt der Beleg wählbar
    expect((await u.detail(umsatz)).candidates.map((c) => c.id)).toContain(beleg);
    const zeilen = await u.liste();
    expect(zeilen.get(umsatz)?.bestaetigung?.text).toBe("Geldtransit mit PayPal");
    // Der Beleg steht dort, wo er hingehört
    expect(zeilen.get(await u.id(`ZAHL${kennung}`))?.bestaetigung?.text).toBe("Beleg B-2026-7");
  });

  it("geht vor dem Ausgleich einer Kreditkarte (#521), den Haben nur am Text erkennt; der Ausgleich selbst bleibt", async () => {
    const mit = KENNUNGEN[0]!;
    const name = "Kreditkarten-Etui Beispiel GmbH";
    await u.stand([gutschrift(mit)], [lastschrift(mit, { name }), { name: "Musterbank", zweck: "Kreditkartenabrechnung November", betrag: "-6,99" }]);
    const karte = await u.bank.createAccount(u.actor, { name: "Firmenkarte", purpose: "kreditkarte" });
    // Der Eingang auf der Karte liegt am Tag der Lastschrift, die Bankgutschrift bei PayPal zwei Tage davor
    await u.sql`insert into bank_transactions (bank_account_id, import_id, booking_date, amount, counterparty_name, purpose, dedup_hash)
      select ${karte.id}, import_id, '2026-11-12', 699, '', 'Ausgleich Kreditkarte', 'karte' from bank_transactions limit 1`;
    const umsatz = await u.lastschriftId(mit);
    expect((await u.detail(umsatz)).direct?.counterpart).toMatchObject({ id: await u.id(`GUT${mit}`), kontoName: "PayPal", ueberReferenz: true });
    expect((await u.liste()).get(umsatz)?.bestaetigung?.text).toBe("Geldtransit mit PayPal");
    const abrechnung = (await u.detail(await u.id("Kreditkartenabrechnung"))).direct;
    expect(abrechnung).toMatchObject({ kind: "geldtransit", counterpart: { id: await u.id("Ausgleich Kreditkarte"), kontoName: "Firmenkarte" } });
    expect(abrechnung?.counterpart).not.toHaveProperty("ueberReferenz");
  });

  it("schlägt an der Karte keine Lastschrift vor, die über die Referenz zu PayPal gehört, auch wenn ihr Text eine Kreditkarte nennt", async () => {
    const mit = KENNUNGEN[0]!;
    await u.stand(
      [gutschrift(mit)],
      [
        lastschrift(mit, { zweck: `Ihr Einkauf bei Kreditkarten-Etui GmbH EREF: ${mit}` }),
        { name: "Musterbank", zweck: "Kreditkartenabrechnung November", betrag: "-6,99", tag: "14.11.26" },
      ],
    );
    const karte = await u.bank.createAccount(u.actor, { name: "Firmenkarte", purpose: "kreditkarte" });
    await u.sql`insert into bank_transactions (bank_account_id, import_id, booking_date, amount, counterparty_name, purpose, dedup_hash)
      select ${karte.id}, import_id, '2026-11-12', 699, '', 'Ausgleich Kreditkarte', 'karte' from bank_transactions limit 1`;
    // Die Lastschrift liegt am selben Tag wie der Eingang auf der Karte, die Abrechnung zwei Tage später
    expect((await u.detail(await u.id("Ausgleich Kreditkarte"))).direct?.counterpart).toMatchObject({ id: await u.id("Kreditkartenabrechnung") });
  });

  it("belegt keinen Beleg (#3739): Eine Lastschrift ohne Treffer bekommt ihn, auch wenn die mit Treffer näher am Belegdatum liegt", async () => {
    const [mit, ohne] = [KENNUNGEN[0]!, KENNUNGEN[1]!];
    await u.stand([gutschrift(mit)], [lastschrift(mit), lastschrift(ohne, { tag: "13.11.26" })]);
    const beleg = await belegBuchen("B-2026-9", "2026-11-12");
    const andere = await u.lastschriftId(ohne);
    expect((await u.liste()).get(andere)?.bestaetigung?.text).toBe("Beleg B-2026-9");
    // Dasselbe, wenn die Liste durch die Suche nur diesen Umsatz zeigt
    expect((await u.liste({ suche: ohne })).get(andere)?.bestaetigung?.text).toBe("Beleg B-2026-9");
    expect((await u.detail(andere)).suggestions.map((s) => s.item.id)).toEqual([beleg]);
  });

  it("gleich hohe Einkäufe mit Belegen vom Tag der Abbuchung: Belege an die Zahlungen, Geldtransit an die Lastschriften, in einem Schritt", async () => {
    await u.stand(
      KENNUNGEN.flatMap((k) => [zahlung(k), gutschrift(k)]),
      KENNUNGEN.map((k) => lastschrift(k)),
    );
    // Vom Datum her passen die Belege besser zu den Lastschriften (12.11.) als zu den Zahlungen bei PayPal (10.11.)
    for (const nummer of ["B-1", "B-2", "B-3"]) await belegBuchen(nummer, "2026-11-12");
    const zeilen = await u.liste();
    const lastschriften = await Promise.all(KENNUNGEN.map(u.lastschriftId));
    const zahlungen = await Promise.all(KENNUNGEN.map((k) => u.id(`ZAHL${k}`)));
    expect(lastschriften.map((l) => zeilen.get(l)?.bestaetigung?.text)).toEqual(Array(3).fill("Geldtransit mit PayPal"));
    expect(zahlungen.map((z) => zeilen.get(z)?.bestaetigung?.text).sort()).toEqual(["Beleg B-1", "Beleg B-2", "Beleg B-3"]);
    for (const z of zahlungen) expect((await u.detail(z)).suggestions[0]?.item.number).toBe(zeilen.get(z)?.suggestion?.number);

    expect(await u.bestaetigeVorschlaege(u.actor, [...lastschriften, ...zahlungen])).toBe(9);
    expect(await u.salden()).toEqual({ "1200": -2097, "1360": 0, "1361": 0, "1576": 336, "1600": 0, "4964": 1761 });
    expect([...(await u.liste()).values()].filter((z) => z.open !== 0)).toEqual([]);
  });

  it("geht vor der gelernten Kategorie des Händlers, in der Liste und am Umsatz", async () => {
    const name = "Beispiel GmbH";
    const [mit, ohne] = [KENNUNGEN[0]!, KENNUNGEN[1]!];
    await u.stand(
      [gutschrift(mit)],
      [
        { name, zweck: "Einkauf eins", betrag: "-5,00" },
        { name, zweck: "Einkauf zwei", betrag: "-5,00" },
        lastschrift(mit, { name }),
        lastschrift(ohne, { name }),
      ],
    );
    for (const zweck of ["Einkauf eins", "Einkauf zwei"])
      await u.bank.allocate(u.actor, {
        kind: "kategorie",
        transactionId: await u.id(zweck),
        amount: -500,
        kategorie: { kategorie: "software", steuersatz: 0 },
      });
    const zeilen = await u.liste();
    // Ohne gemeinsame Referenz bleibt das Gelernte der Vorschlag
    expect(zeilen.get(await u.lastschriftId(ohne))?.bestaetigung).toMatchObject({ input: { kind: "kategorie" } });
    expect(zeilen.get(await u.lastschriftId(mit))?.bestaetigung?.text).toBe("Geldtransit mit PayPal");
    expect((await u.detail(await u.lastschriftId(mit))).direct).toMatchObject({ kind: "geldtransit" });
  });

  it("Beleg an der Zahlung im PayPal-Konto und Geldtransit an der Lastschrift: Der Aufwand steht einmal im Journal", async () => {
    const kennung = KENNUNGEN[0]!;
    await u.stand([gutschrift(kennung), zahlung(kennung)], [lastschrift(kennung)]);
    const beleg = await belegBuchen("B-2026-8");
    await u.bestaetigeVorschlaege(u.actor, [await u.lastschriftId(kennung)]);
    await u.bank.allocate(u.actor, { kind: "document", transactionId: await u.id(`ZAHL${kennung}`), documentId: beleg, amount: -699 });
    expect(await u.salden()).toEqual({
      "1200": -699,
      "1360": 0,
      "1361": 0,
      "1576": 112,
      "1600": 0,
      "4964": 587,
    });
  });

  it("schlägt neben dem Treffer auch keinen Dauerbeleg vor, ohne Treffer schon", async () => {
    const [mit, ohne] = [KENNUNGEN[0]!, KENNUNGEN[1]!];
    await u.stand([gutschrift(mit)], [lastschrift(mit), lastschrift(ohne)]);
    const { createDauerbeleg } = await import("../belege/dauerbelege.ts");
    const { runDueDauerbelege } = await import("../belege/dauerbelege-lauf.ts");
    await createDauerbeleg(
      u.actor,
      {
        name: "Abo Beispiel",
        supplierName: "Beispiel GmbH",
        supplierUstId: "DE 811 907 980",
        reference: "ABO-7",
        payment: "bank",
        amounts: [{ category: "software", taxRate: 1900, net: 587, tax: 112 }],
        taxShown: true,
        note: "",
        recurrence: "P1M",
        nextDate: "2026-11-10",
        endDate: null,
        dueDays: 3,
      },
      { bytes: new TextEncoder().encode("%PDF-1.4\n% Abo\n%%EOF\n"), filename: "abo.pdf" },
    );
    expect(await runDueDauerbelege("2026-11-10")).toEqual({ created: 1, errors: [] });
    expect((await u.detail(await u.lastschriftId(ohne))).dauerbelege).toHaveLength(1);
    expect((await u.detail(await u.lastschriftId(mit))).dauerbelege).toEqual([]);
  });
});
