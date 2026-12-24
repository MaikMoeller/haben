import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testDatabaseUrl } from "../../test-db.ts";
import { AUSZAHLUNG, bankreferenzUmgebung, gutschrift, KENNUNGEN, lastschrift, type Umgebung, zahlung } from "./test-bankreferenz.ts";

/*
 * Grenzen des Geldtransits über die Bankreferenz (#1949): kein fremdes oder doppelt genanntes Gegenstück, nichts ohne Klick,
 * nichts doppelt gebucht. Die Angriffsfälle stammen aus der Sicherheitsprüfung des Beitrags.
 */

describe.skipIf(!testDatabaseUrl)("Geldtransit über die Bankreferenz: was nicht passieren darf (Postgres, #1949)", () => {
  let u: Umgebung;

  beforeAll(async () => {
    u = await bankreferenzUmgebung();
  }, 60_000);

  afterAll(async () => {
    await u?.sql.end();
  });

  it("ein früher ohne Bankreferenz abgerufener Umsatz bekommt sie beim erneuten Abruf nicht, und der Abruf meldet keinen Konflikt", async () => {
    const kennung = KENNUNGEN[0]!;
    await u.stand([gutschrift(kennung, { bankReferenz: undefined })], []);
    expect(await u.abrufen([gutschrift(kennung)])).toMatchObject({ added: 0 });
    expect(await u.sql`select end_to_end_id from bank_transactions`).toEqual([{ end_to_end_id: null }]);
  });

  it("schlägt ein schon zugeordnetes Gegenstück und eines mit offenem Dublettenverdacht nicht vor", async () => {
    const kennung = KENNUNGEN[0]!;
    // Ein Verdacht braucht zwei Importe, die nicht beide Umsätze enthalten
    await u.stand([zahlung(kennung)], [lastschrift(kennung)]);
    await u.abrufen([gutschrift(kennung)]);
    const [umsatz, gegen] = [await u.lastschriftId(kennung), await u.id(`GUT${kennung}`)];
    const [verdacht] = await u.sql<{ id: string }[]>`insert into bank_duplicate_reviews (transaction_id, original_transaction_id)
      values (${gegen}, ${await u.id(`ZAHL${kennung}`)}) returning id`;
    expect((await u.detail(umsatz)).direct).toBeNull();
    expect((await u.liste()).get(umsatz)?.bestaetigung).toBeNull();
    await u.bank.decideDuplicate(u.actor, { id: verdacht!.id, decision: "distinct", requestId: randomUUID() });
    expect((await u.detail(umsatz)).direct?.counterpart).toMatchObject({ id: gegen });

    await u.bank.allocate(u.actor, { kind: "geldtransit", transactionId: gegen, amount: 699 });
    expect((await u.detail(umsatz)).direct).toBeNull();
    expect((await u.liste()).get(umsatz)?.bestaetigung).toBeNull();
  });

  it("gilt auch mit dem Händler als Gegenpartei; der Server prüft die Referenz beim Buchen selbst", async () => {
    const [eins, zwei] = [KENNUNGEN[0]!, KENNUNGEN[1]!];
    await u.stand([gutschrift(eins), gutschrift(zwei)], [lastschrift(eins, { name: "Beispiel GmbH" })]);
    const umsatz = await u.lastschriftId(eins);
    expect((await u.detail(umsatz)).direct?.counterpart).toMatchObject({ id: await u.id(`GUT${eins}`) });
    await expect(u.bank.allocateTransfer(u.actor, { transactionId: umsatz, counterpartId: await u.id(`GUT${zwei}`) })).rejects.toThrow(
      "Auf dem Bankkonto ist nicht der Zahlungsdienstleister die Gegenpartei.",
    );
    await u.bank.allocateTransfer(u.actor, { transactionId: umsatz, counterpartId: await u.id(`GUT${eins}`) });
    expect(await u.sql`select kind, amount::int from allocations order by amount`).toEqual([
      { kind: "geldtransit", amount: -699 },
      { kind: "geldtransit", amount: 699 },
    ]);
  });

  it("nennen zwei Bankumsätze dieselbe Kennung, bietet die Liste keinen zum Bestätigen an", async () => {
    const kennung = KENNUNGEN[0]!;
    await u.stand([gutschrift(kennung)], [lastschrift(kennung), lastschrift(kennung, { tag: "13.11.26" })]);
    const zeilen = [...(await u.liste()).values()].filter((z) => z.amount < 0);
    expect(zeilen.map((z) => z.bestaetigung)).toEqual([null, null]);
  });

  it("nimmt über Betrag und Datum kein Gegenstück, dessen Referenz einen anderen offenen Bankumsatz nennt", async () => {
    const [eins, zwei, drei] = [KENNUNGEN[0]!, KENNUNGEN[1]!, KENNUNGEN[2]!];
    // Zur zweiten Lastschrift fehlt die Bankgutschrift noch; die einzige gehört nach ihrer Referenz zur ersten
    await u.stand([gutschrift(eins)], [lastschrift(eins), lastschrift(zwei, { tag: "11.11.26" })]);
    const gut = await u.id(`GUT${eins}`);
    expect((await u.detail(await u.lastschriftId(eins))).direct?.counterpart).toMatchObject({ id: gut, ueberReferenz: true });
    expect((await u.detail(await u.lastschriftId(zwei))).direct?.counterpart?.id).not.toBe(gut);

    // Vor der Bankreferenz abgerufen (drei): Sie bleibt der Vorschlag, auch wenn die vergebene zeitlich näher liegt
    await u.stand(
      [gutschrift(eins), gutschrift(drei, { bankReferenz: undefined, tag: "2026-11-08" })],
      [lastschrift(eins), lastschrift(zwei, { tag: "11.11.26" })],
    );
    expect((await u.detail(await u.lastschriftId(zwei))).direct?.counterpart).toMatchObject({ id: await u.id(`GUT${drei}`) });
  });

  it("schlägt zu einer Auszahlung, die noch unterwegs ist, nicht den Eingang einer anderen Auszahlung vor", async () => {
    await u.stand(
      [
        { id: "AUS1", code: "T0403", betrag: "-50.00", tag: "2026-11-10", bankReferenz: AUSZAHLUNG },
        { id: "AUS2", code: "T0403", betrag: "-50.00", tag: "2026-11-11", bankReferenz: "12345678901234568" },
      ],
      [{ zweck: `INSTANT TRANSFER EREF: ${AUSZAHLUNG}`, betrag: "50,00", tag: "11.11.26" }],
    );
    const eingang = await u.id("INSTANT TRANSFER");
    expect((await u.detail(await u.id("AUS1"))).direct?.counterpart).toMatchObject({ id: eingang, ueberReferenz: true });
    expect((await u.detail(await u.id("AUS2"))).direct?.counterpart ?? null).toBeNull();
  });

  it("nennen zwei Bankumsätze dieselbe Kennung, bietet die Liste auch dann keinen an, wenn die Suche nur einen zeigt", async () => {
    const kennung = KENNUNGEN[0]!;
    await u.stand([gutschrift(kennung)], [lastschrift(kennung), lastschrift(kennung, { tag: "13.11.26", zweck: `Zweiter Einzug EREF: ${kennung}` })]);
    const konten = await u.bank.listAccounts();
    const gesucht = await u.bank.listTransactions(
      konten.map((k) => k.id),
      "alle",
      "Zweiter Einzug",
    );
    expect(gesucht).toHaveLength(1);
    const { mitHinweisen } = await import("../bank/umsatzauswahl.ts");
    const [zeile] = await mitHinweisen(gesucht, await u.bank.openItems(), await u.bank.ownAccounts(), konten);
    expect(zeile?.bestaetigung).toBeNull();
    await expect(u.bestaetigeVorschlaege(u.actor, [gesucht[0]!.id])).rejects.toThrow("keinen Vorschlag zum Bestätigen");
  });

  it("auf einem Privatkonto bietet die Bankseite nichts an, vom PayPal-Konto aus ist es eine Privateinlage", async () => {
    const kennung = KENNUNGEN[0]!;
    await u.stand([gutschrift(kennung)], [lastschrift(kennung)]);
    await u.sql`update bank_accounts set purpose = 'privat' where iban = 'DE12120300001234567890'`;
    const [umsatz, gut] = [await u.lastschriftId(kennung), await u.id(`GUT${kennung}`)];
    expect((await u.detail(umsatz)).direct).toBeNull();
    expect((await u.liste()).get(umsatz)?.bestaetigung).toBeNull();
    expect((await u.detail(gut)).direct?.counterpart).toMatchObject({ id: umsatz, ueberReferenz: true, privat: true });
    await u.bank.allocateTransfer(u.actor, { transactionId: gut, counterpartId: umsatz });
    const salden = await u.salden();
    expect(salden).toMatchObject({ "1360": 0, "1361": 699 });
    expect(salden).not.toHaveProperty("1200");
  });

  it("schlägt vom PayPal-Konto aus keinen Bankumsatz vor, der als privat gekennzeichnet ist", async () => {
    const kennung = KENNUNGEN[0]!;
    await u.stand([gutschrift(kennung)], [lastschrift(kennung)]);
    await u.sql`update bank_accounts set purpose = 'privat' where iban = 'DE12120300001234567890'`;
    await u.sql`insert into bank_private_marks (transaction_id) values (${await u.lastschriftId(kennung)})`;
    expect((await u.detail(await u.id(`GUT${kennung}`))).direct).toBeNull();
  });

  it("zwei Bankumsätze auf verschiedenen Konten mit derselben Kennung: auch die Ansicht eines Kontos bietet keinen an", async () => {
    const kennung = KENNUNGEN[0]!;
    await u.stand([gutschrift(kennung)], [lastschrift(kennung, { zweck: `Eins EREF: ${kennung}` })]);
    await u.auszug([lastschrift(kennung, { zweck: `Zwei EREF: ${kennung}` })], "DE89370400440532013000");
    const eins = await u.id("Eins EREF");
    const { bankAccountId } = (await u.detail(eins)).transaction;
    expect((await u.liste({ konto: bankAccountId })).get(eins)?.bestaetigung).toBeNull();
    await expect(u.bestaetigeVorschlaege(u.actor, [eins])).rejects.toThrow("keinen Vorschlag zum Bestätigen");
    // Auch das PayPal-Konto kann sich nicht entscheiden
    expect((await u.liste()).get(await u.id(`GUT${kennung}`))?.bestaetigung).toBeNull();
    // Über Betrag und Datum bleibt der Vorschlag am Umsatz wie bisher: Die Gutschrift gehört keinem nachweislich anderen
    expect((await u.detail(eins)).direct?.counterpart).toMatchObject({ id: await u.id(`GUT${kennung}`) });
    expect((await u.detail(eins)).direct?.counterpart).not.toHaveProperty("ueberReferenz");
  });

  it("eine Bankzeile mit zwei Kennungen und je passendem PayPal-Umsatz: auch das PayPal-Konto bietet das Paar nicht an", async () => {
    const [eins, zwei] = [KENNUNGEN[0]!, KENNUNGEN[1]!];
    await u.stand([gutschrift(eins), gutschrift(zwei)], [{ zweck: `Doppelt EREF: ${eins} EREF: ${zwei}`, betrag: "-6,99" }]);
    expect((await u.detail(await u.id("Doppelt EREF"))).direct?.counterpart ?? null).not.toHaveProperty("ueberReferenz");
    // Die Liste zeigt durch die Suche nur einen der beiden PayPal-Umsätze
    const gutschriftEins = await u.id(`GUT${eins}`);
    expect((await u.liste({ suche: `GUT${eins}` })).get(gutschriftEins)?.bestaetigung).toBeNull();
    expect((await u.detail(gutschriftEins)).direct).toBeNull();
  });

  it("ein privates Gegenkonto bleibt in der Detailansicht, die Liste des PayPal-Kontos bietet es nicht zum Bestätigen an", async () => {
    const kennung = KENNUNGEN[0]!;
    await u.stand([gutschrift(kennung)], [lastschrift(kennung)]);
    await u.sql`update bank_accounts set purpose = 'privat' where iban = 'DE12120300001234567890'`;
    expect((await u.liste()).get(await u.id(`GUT${kennung}`))?.bestaetigung).toBeNull();
  });

  it("bucht ohne Klick nichts, auch mit eingeschalteter Automatik", async () => {
    await u.stand(
      [gutschrift(KENNUNGEN[0]!), { id: "AUS1", code: "T0403", betrag: "-50.00", bankReferenz: AUSZAHLUNG }],
      [lastschrift(KENNUNGEN[0]!), { zweck: `INSTANT TRANSFER EREF: ${AUSZAHLUNG}`, betrag: "50,00" }],
    );
    await u.sql`update bank_accounts set auto_allocation_enabled = true`;
    const { automatischZuordnen } = await import("../bank/auto-zuordnung.ts");
    expect(await automatischZuordnen()).toEqual({ gebucht: 0, fehler: [] });
    expect(await u.zuordnungen()).toBe(0);
  });

  it("fremde Überweisung mit derselben Kennung: falsche Richtung oder falscher Betrag ergibt weder Vorschlag noch Buchung", async () => {
    const kennung = KENNUNGEN[0]!;
    const name = "Fremde Person";
    await u.stand(
      [gutschrift(kennung)],
      [
        { name, zweck: `Gruss EREF: ${kennung} eins`, betrag: "6,99" },
        { name, zweck: `Gruss EREF: ${kennung} zwei`, betrag: "-7,00" },
      ],
    );
    for (const zeile of (await u.liste()).values()) expect(zeile.bestaetigung).toBeNull();
    for (const zweck of ["eins", "zwei"])
      await expect(
        u.bank.allocateTransfer(u.actor, { transactionId: await u.id(`${kennung} ${zweck}`), counterpartId: await u.id(`GUT${kennung}`) }),
      ).rejects.toThrow();
    expect(await u.zuordnungen()).toBe(0);
  });

  it("vier gleichzeitige Bestätigungen derselben Zeile buchen einmal", async () => {
    await u.stand([gutschrift(KENNUNGEN[0]!)], [lastschrift(KENNUNGEN[0]!)]);
    const umsatz = await u.lastschriftId(KENNUNGEN[0]!);
    const ergebnisse = await Promise.allSettled(Array.from({ length: 4 }, () => u.bestaetigeVorschlaege(u.actor, [umsatz])));
    expect(ergebnisse.filter((e) => e.status === "fulfilled")).toHaveLength(1);
    expect(await u.zuordnungen()).toBe(2);
  });

  it("gemeinsames Bestätigen bucht alles oder nichts", async () => {
    await u.stand([gutschrift(KENNUNGEN[0]!)], [lastschrift(KENNUNGEN[0]!), lastschrift(KENNUNGEN[1]!)]);
    const beide = [await u.lastschriftId(KENNUNGEN[0]!), await u.lastschriftId(KENNUNGEN[1]!)];
    await expect(u.bestaetigeVorschlaege(u.actor, beide)).rejects.toThrow("keinen Vorschlag");
    expect(await u.zuordnungen()).toBe(0);
  });

  it("eine unbrauchbare Kennung von PayPal wird gespeichert, ergibt aber keinen Treffer; eine geänderte ersetzt die erste nicht", async () => {
    const kennung = KENNUNGEN[0]!;
    const unbrauchbar = `=HYPERLINK("x") ${"1".repeat(200)}`;
    await u.stand([gutschrift(kennung, { bankReferenz: unbrauchbar })], [lastschrift(kennung)]);
    expect((await u.liste()).get(await u.lastschriftId(kennung))?.bestaetigung).toBeNull();
    expect(await u.abrufen([gutschrift(kennung)])).toMatchObject({ added: 0 });
    expect(await u.sql`select end_to_end_id from bank_transactions where amount > 0`).toEqual([{ end_to_end_id: unbrauchbar }]);
  });

  it("zwei PayPal-Konten: Die Kennung führt ins richtige, auch wenn sie an zwei Stellen der Bankzeile steht", async () => {
    const [eins, zwei] = [KENNUNGEN[0]!, KENNUNGEN[1]!];
    await u.stand([gutschrift(eins), gutschrift(zwei)], [lastschrift(eins, { kundenreferenz: eins })]);
    const { id: zweites } = await u.bank.createProviderAccount(u.actor, { name: "PayPal zwei", provider: "paypal" });
    expect(zweites).toBeTruthy();
    const umsatz = await u.lastschriftId(eins);
    expect((await u.detail(umsatz)).direct?.counterpart).toMatchObject({ id: await u.id(`GUT${eins}`), ueberReferenz: true, kontoName: "PayPal" });
    expect((await u.liste()).get(umsatz)?.bestaetigung?.text).toBe("Geldtransit mit PayPal");
  });
});
