import { type Kontenrahmen, ZINS_PRIVAT_ELTERN, type ZinsPrivatEltern } from "@haben/core";
import { parseDatevBuchungsstapel } from "@haben/import";
import { describe, expect, it } from "vitest";
import { testDatabaseUrl } from "../../test-db.ts";
import { actor, firma, grundstand, ohneAbweichung, umgebung, umsatz } from "../auswertungen/test-korrektur-ausbuchung.ts";

/*
 * Eigene Zins- und Privatkonten im Bankabgleich (#3593): EÜR, Entnahmen und Einlagen sind dieselben wie auf dem eingebauten Konto, im
 * Journal und im DATEV-Stapel steht die eigene Nummer. Alle Daten sind erfunden.
 */

const NUMMERN: Record<ZinsPrivatEltern, Record<Kontenrahmen, string>> = {
  zinsenKurzfristig: { SKR03: "2118", SKR04: "7318" },
  zinsenLangfristig: { SKR03: "2121", SKR04: "7321" },
  zinsertraege: { SKR03: "2651", SKR04: "7101" },
  privatentnahmen: { SKR03: "1801", SKR04: "2101" },
  privateinlagen: { SKR03: "1891", SKR04: "2181" },
};
const ELTERN = Object.keys(NUMMERN) as ZinsPrivatEltern[];

const DIREKT = [
  { kind: "privat", amount: -500_01, eltern: "privatentnahmen" },
  { kind: "privat", amount: -33_33, eltern: "privatentnahmen" },
  { kind: "privat", amount: 200_02, eltern: "privateinlagen" },
  { kind: "zinsertrag", amount: 12_03, eltern: "zinsertraege" },
  { kind: "verzugszinsGezahlt", amount: -7_04, eltern: "zinsenKurzfristig" },
] as const;

const DARLEHEN = { name: "Hausbank", lender: "bank", purpose: "betrieb", openingBalance: 25_000_00, openingDate: "2026-01-01" } as const;

describe.skipIf(!testDatabaseUrl)("Eigene Zins- und Privatkonten (Postgres, #3593)", () => {
  const u = umgebung();

  async function konto(eltern: ZinsPrivatEltern, nummer = NUMMERN[eltern][u.kr]) {
    const { createOwnAccount } = await import("../eigene-konten/index.ts");
    return createOwnAccount(actor, { account: nummer, name: `Eigenes ${eltern}`, parentCategory: eltern });
  }

  const leeren = () => u.sql`delete from loans`;

  const gegenkonten = async () =>
    (
      await u.sql<{ account: string }[]>`select l.account from journal_lines l join journal_entries e on e.id = l.entry_id
        where e.source_type = 'allocation' and l.account not in ('1200', '1800') order by e.date, e.created_at, l.account`
    ).map((z) => z.account);

  /** Alle Buchungsarten und zwei Darlehen buchen, danach lesen, was erklärt und exportiert wird */
  async function buchen(eigene: boolean) {
    const ids = new Map<ZinsPrivatEltern, string>();
    if (eigene) for (const eltern of ELTERN) ids.set(eltern, await konto(eltern));
    for (const { kind, amount, eltern } of DIREKT) {
      await u.bank.allocate(actor, { kind, transactionId: await umsatz(u, amount), amount, ownAccountId: ids.get(eltern) });
    }
    for (const [i, { term, eltern }] of (
      [
        { term: "bis1", eltern: "zinsenKurzfristig" },
        { term: "ohne", eltern: "zinsenLangfristig" },
      ] as const
    ).entries()) {
      const loanId = await u.bank.createLoan(actor, { ...DARLEHEN, name: `Darlehen ${i}`, term, interestOwnAccountId: ids.get(eltern) });
      const transactionId = await umsatz(u, -1000_00 - i);
      await u.bank.allocateSplit(actor, {
        transactionId,
        parts: [
          { kind: "darlehen", amount: -800_00, darlehen: { loanId, part: "tilgung" } },
          { kind: "darlehen", amount: -200_00 - i, darlehen: { loanId, part: "zins" } },
        ],
      });
    }
    // Wie jede andere Direktbuchung geht die Entnahme auch als Teil einer Aufteilung
    await u.bank.allocateSplit(actor, {
      transactionId: await umsatz(u, -60_00),
      parts: [
        { kind: "gebuehren", amount: -10_00 },
        { kind: "privat", amount: -50_00, ownAccountId: ids.get("privatentnahmen") },
      ],
    });
    const { privateMovements } = await import("../jahreserklaerung/entnahmen-einlagen.ts");
    const { einnahmen, ausgaben } = await u.reports.euerForYear(2026);
    const stapel = parseDatevBuchungsstapel((await u.reports.datevExport(2026)).bytes);
    await ohneAbweichung(u);
    // Grundlage von Bilanz, E-Bilanz und Körperschaftsteuer
    const { ledgerRange, saldenliste } = await import("../buchhaltung/ledger.ts");
    const salden = await saldenliste(ledgerRange({ beginnMonat: 1 }, 2026), { aufgeloest: true });
    return {
      salden: salden.map((z) => [z.account, z.saldo]),
      euer: { einnahmen, ausgaben },
      privat: await privateMovements(2026),
      // Am selben Tag gebucht ist die Reihenfolge im Stapel nicht fest
      stapel: stapel.bookings.map((b) => [b.amount, b.account, b.contraAccount, b.buKey] as const).toSorted((a, b) => a[0] - b[0]),
    };
  }

  it.each([
    { kontenrahmen: "SKR03", versteuerung: "ist" },
    { kontenrahmen: "SKR04", versteuerung: "soll" },
  ] as const)("$kontenrahmen, $versteuerung: nur die Kontonummer ist eine andere", async (variante) => {
    const einrichten = async () => {
      await leeren();
      await firma(u, variante);
      await u.sql`update company set datev_berater_nr = '29098', datev_mandant_nr = '55003'`;
    };
    await einrichten();
    const ohne = await buchen(false);
    await grundstand(u);
    await einrichten();
    const mit = await buchen(true);
    expect(mit.privat).toEqual({ entnahmen: 583_34, einlagen: 200_02 });
    expect(mit.privat).toEqual(ohne.privat);
    expect(mit.euer).toEqual(ohne.euer);
    expect(mit.salden).toEqual(ohne.salden);
    const kr = variante.kontenrahmen;
    const eigen = (nummer: string) => NUMMERN[ELTERN.find((eltern) => ZINS_PRIVAT_ELTERN[eltern][kr] === nummer) ?? "zinsertraege"][kr];
    const eingebaut = new Set<string>(ELTERN.map((eltern) => ZINS_PRIVAT_ELTERN[eltern][kr]));
    // 1800 ist in SKR04 die Bank und kein Elternkonto
    const uebersetzt = (nummer: string) => (eingebaut.has(nummer) ? eigen(nummer) : nummer);
    expect(mit.stapel).toEqual(ohne.stapel.map(([betrag, k, gegen, bu]) => [betrag, uebersetzt(k), uebersetzt(gegen), bu]));
    expect(mit.stapel).not.toEqual(ohne.stapel);
  });

  // Körperschaft- und Gewerbesteuer lösen eigene Konten selbst auf und brauchen für die Hinzurechnung die gebuchte Nummer
  it.each(["SKR03", "SKR04"] as const)("%s, GmbH: Steuern und Hinzurechnung der Zinsen wie auf den eingebauten Konten", async (kontenrahmen) => {
    const steuern = async (eigene: boolean) => {
      await grundstand(u);
      await firma(u, { kontenrahmen, versteuerung: "soll", rechtsform: "gmbh" });
      for (const [kind, amount, eltern] of [
        ["zinsertrag", 500_000_01, "zinsertraege"],
        ["verzugszinsGezahlt", -300_000_00, "zinsenKurzfristig"],
      ] as const) {
        const ownAccountId = eigene ? await konto(eltern) : null;
        await u.bank.allocate(actor, { kind, transactionId: await umsatz(u, amount), amount, ownAccountId });
      }
      const { kapgSteuernJahr, saveKapgAngaben } = await import("../koerperschaft/index.ts");
      await saveKapgAngaben(actor, 2026, { hebesatz: 400, verlustvortragKst: 0, verlustvortragGewst: 0 });
      return (await kapgSteuernJahr(2026))!.steuern;
    };
    const ohne = await steuern(false);
    expect(await steuern(true)).toEqual(ohne);
    // Ein Viertel der 100.000 € über dem Freibetrag von 200.000 € (§ 8 Nr. 1 GewStG)
    expect(ohne?.hinzurechnungGewst).toBe(25_000_00);
  });

  const betriebe = (betriebJeKennung = new Map<string, string>()) => ({
    rueckfall: "b",
    betriebJeKennung,
    betriebJeAnlage: new Map(),
    gewerbebetrieb: null,
    gewerbesteuerZinsen: new Set<string>(),
  });

  it.each(["SKR03", "SKR04"] as const)("%s: Entnahmen und Einlagen je Betrieb zählen eigene Konten mit", async (kontenrahmen) => {
    await firma(u, { kontenrahmen, versteuerung: "ist" });
    const [ausgang, eingang] = [await konto("privatentnahmen"), await konto("privateinlagen")];
    await u.bank.allocate(actor, { kind: "privat", transactionId: await umsatz(u, -70_00), amount: -70_00, ownAccountId: ausgang });
    await u.bank.allocate(actor, { kind: "privat", transactionId: await umsatz(u, 30_00), amount: 30_00, ownAccountId: eingang });
    const { privateMovementsJeBetrieb } = await import("../jahreserklaerung/entnahmen-einlagen.ts");
    const summen = await privateMovementsJeBetrieb(2026, betriebe());
    expect([...summen]).toEqual([["b", { entnahmen: 70_00, einlagen: 30_00 }]]);
  });

  // Die Einlage einer privat bezahlten Ausgabe folgt deren KOST1, auch wenn die Ausgabe auf einem eigenen Konto steht
  it("eine Einlage folgt dem Betrieb der Ausgabe auf einem eigenen Aufwandskonto", async () => {
    await firma(u, { kontenrahmen: "SKR03", versteuerung: "ist" });
    await u.sql`update bank_accounts set purpose = 'privat'`;
    const { createOwnAccount } = await import("../eigene-konten/index.ts");
    const { createCostCenter } = await import("../kostenstellen/index.ts");
    const ownAccountId = await createOwnAccount(actor, { account: "4926", name: "Mobilfunk", parentCategory: "telefon" });
    const kost1Id = await createCostCenter(actor, { dimension: "kost1", code: "100", name: "Werkstatt" });
    await u.bank.allocate(actor, {
      kind: "kategorie",
      transactionId: await umsatz(u, -20_00),
      amount: -20_00,
      kategorie: { kategorie: "telefon", steuersatz: 0, ownAccountId },
      kost1Id,
    });
    const { privateMovementsJeBetrieb } = await import("../jahreserklaerung/entnahmen-einlagen.ts");
    expect([...(await privateMovementsJeBetrieb(2026, betriebe(new Map([["100", "a"]]))))]).toEqual([["a", { entnahmen: 0, einlagen: 20_00 }]]);
  });

  it("lehnt ab, was nicht zu Buchungsart, Richtung oder Rechtsform passt", async () => {
    await firma(u, { kontenrahmen: "SKR03", versteuerung: "soll" });
    const [entnahme, zins] = [await konto("privatentnahmen"), await konto("zinsenKurzfristig")];
    const buche = async (kind: "privat" | "gebuehren" | "geldtransit" | "zinsertrag", amount: number, ownAccountId: string) =>
      u.bank.allocate(actor, { kind, transactionId: await umsatz(u, amount), amount, ownAccountId });
    await expect(buche("privat", 10_00, entnahme)).rejects.toThrow("Die Elternkategorie des eigenen Kontos passt nicht");
    await expect(buche("zinsertrag", 10_00, zins)).rejects.toThrow("Die Elternkategorie des eigenen Kontos passt nicht");
    await expect(buche("gebuehren", -10_00, zins)).rejects.toThrow("Für diese Buchungsart gibt es kein eigenes Konto.");
    await expect(buche("geldtransit", -10_00, entnahme)).rejects.toThrow("Für diese Buchungsart gibt es kein eigenes Konto.");
    const { setOwnAccountArchived } = await import("../eigene-konten/index.ts");
    await setOwnAccountArchived(actor, entnahme, true);
    await expect(buche("privat", -10_00, entnahme)).rejects.toThrow("Das eigene Konto ist archiviert.");
    await firma(u, { kontenrahmen: "SKR03", versteuerung: "soll", rechtsform: "gmbh" });
    await expect(konto("privatentnahmen", "1802")).rejects.toThrow("Eigene Privatkonten gibt es nur im Einzelunternehmen.");
    await expect(buche("privat", -10_00, entnahme)).rejects.toThrow("Für diese Buchungsart gibt es kein eigenes Konto.");
    expect(await gegenkonten()).toEqual([]);
  });

  it.each(["SKR03", "SKR04"] as const)("%s: Aufheben nimmt die Entnahme vom eigenen Konto zurück", async (kontenrahmen) => {
    await firma(u, { kontenrahmen, versteuerung: "ist" });
    const amount = -45_00;
    await u.bank.allocate(actor, { kind: "privat", transactionId: await umsatz(u, amount), amount, ownAccountId: await konto("privatentnahmen") });
    const [allocation] = await u.sql<{ id: string }[]>`select id from allocations`;
    await u.bank.reverseAllocation(actor, allocation!.id, "2026-12-01");
    expect(await u.sql`select debit::int, credit::int from journal_lines where account = ${NUMMERN.privatentnahmen[kontenrahmen]} order by debit`).toEqual([
      { debit: 0, credit: 45_00 },
      { debit: 45_00, credit: 0 },
    ]);
    const { privateMovements } = await import("../jahreserklaerung/entnahmen-einlagen.ts");
    expect(await privateMovements(2026)).toEqual({ entnahmen: 0, einlagen: 0 });
  });

  it("nach einem Wechsel des Kontenrahmens geht das Aufheben auf das eingebaute Konto", async () => {
    await firma(u, { kontenrahmen: "SKR03", versteuerung: "soll" });
    const amount = -45_00;
    const transactionId = await umsatz(u, amount, "2025-12-10");
    await u.bank.allocate(actor, { kind: "privat", transactionId, amount, ownAccountId: await konto("privatentnahmen") });
    await firma(u, { kontenrahmen: "SKR04", versteuerung: "soll" });
    const [allocation] = await u.sql<{ id: string }[]>`select id from allocations`;
    await u.bank.reverseAllocation(actor, allocation!.id, "2026-01-10");
    expect(
      await u.sql`select l.account, l.debit::int, l.credit::int from journal_lines l join journal_entries e on e.id = l.entry_id
        where e.reverses_id is not null order by l.account`,
    ).toEqual([
      { account: "1800", debit: 45_00, credit: 0 },
      { account: "2100", debit: 0, credit: 45_00 },
    ]);
    const { privateMovements } = await import("../jahreserklaerung/entnahmen-einlagen.ts");
    expect(await privateMovements(2025)).toEqual({ entnahmen: 45_00, einlagen: 0 });
    expect(await privateMovements(2026)).toEqual({ entnahmen: 0, einlagen: 45_00 });
  });

  it("ein gelernter Vorschlag nennt das eigene Konto und bucht darauf, bis es archiviert ist", async () => {
    await firma(u, { kontenrahmen: "SKR04", versteuerung: "ist" });
    const ownAccountId = await konto("privatentnahmen");
    for (const amount of [-11_00, -12_00]) await u.bank.allocate(actor, { kind: "privat", transactionId: await umsatz(u, amount), amount, ownAccountId });
    const offen = await umsatz(u, -13_00);
    expect((await u.bank.transactionDetail(offen))?.direct).toMatchObject({ kind: "privat", ownAccount: { id: ownAccountId, account: "2101" } });
    const { mitHinweisen } = await import("./umsatzauswahl.ts");
    const zeile = async (id: string) =>
      (await mitHinweisen(await u.bank.listTransactions([u.kontoId], "alle", ""), [], await u.bank.ownAccounts(), await u.bank.listAccounts())).find(
        (z) => z.id === id,
      );
    expect((await zeile(offen))?.bestaetigung?.text).toBe("Privat (Entnahme oder Einlage): Eigenes privatentnahmen (2101)");
    await u.bank.bestaetigeVorschlaege(actor, [offen]);
    expect(await gegenkonten()).toEqual(["2101", "2101", "2101"]);
    expect((await u.bank.transactionDetail(offen))?.allocations[0]).toMatchObject({ ownAccountNumber: "2101", ownAccountName: "Eigenes privatentnahmen" });
    const weiterer = await umsatz(u, -14_00);
    const { setOwnAccountArchived } = await import("../eigene-konten/index.ts");
    await setOwnAccountArchived(actor, ownAccountId, true);
    expect((await u.bank.transactionDetail(weiterer))?.direct).toBeNull();
  });
});

describe.skipIf(!testDatabaseUrl)("Eigenes Zinskonto am Darlehen (Postgres, #3593)", () => {
  const u = umgebung();
  const konten = () => import("../eigene-konten/index.ts");
  const anlegen = async (parentCategory: ZinsPrivatEltern, account: string) =>
    (await konten()).createOwnAccount(actor, { account, name: "Zinsen Hausbank", parentCategory });
  const darlehen = (extra: object = {}) => u.bank.createLoan(actor, { ...DARLEHEN, term: "ohne", ...extra });
  const zinsBuchen = async (loanId: string, amount: number, part: "zins" | "gebuehr" = "zins") => {
    await u.bank.allocate(actor, { kind: "darlehen", transactionId: await umsatz(u, amount), amount, darlehen: { loanId, part } });
    const [zeile] = await u.sql<{ account: string }[]>`select l.account from journal_lines l join journal_entries e on e.id = l.entry_id
      where l.debit = ${-amount} and e.source_type = 'allocation'`;
    return zeile!.account;
  };

  it("nur mit passender Elternkategorie, nicht zur Finanzierung von Anlagevermögen", async () => {
    const [kurz, lang] = [await anlegen("zinsenKurzfristig", "2118"), await anlegen("zinsenLangfristig", "2121")];
    await expect(darlehen({ interestOwnAccountId: kurz })).rejects.toThrow("Die Elternkategorie des eigenen Kontos passt nicht");
    await expect(darlehen({ interestOwnAccountId: lang, purpose: "anlagevermoegen" })).rejects.toThrow(
      "Für Zinsen zur Finanzierung von Anlagevermögen gibt es kein eigenes Konto.",
    );
    const id = await darlehen({ interestOwnAccountId: lang });
    await expect(u.bank.updateLoanDefaults(actor, { id, defaultKost1Id: null, defaultKost2Id: null, interestOwnAccountId: kurz })).rejects.toThrow(
      "Die Elternkategorie des eigenen Kontos passt nicht",
    );
  });

  it("gilt ab der nächsten Zinszahlung, nicht für Gebühren; ein archiviertes bleibt, bis es abgewählt ist", async () => {
    const id = await darlehen();
    expect(await zinsBuchen(id, -1_01)).toBe("2120");
    const interestOwnAccountId = await anlegen("zinsenLangfristig", "2121");
    const vorgaben = { id, defaultKost1Id: null, defaultKost2Id: null };
    await u.bank.updateLoanDefaults(actor, { ...vorgaben, interestOwnAccountId });
    expect(await zinsBuchen(id, -1_02)).toBe("2121");
    expect(await zinsBuchen(id, -1_03, "gebuehr")).not.toBe("2121");
    const { deleteOwnAccount, setOwnAccountArchived } = await konten();
    await setOwnAccountArchived(actor, interestOwnAccountId, true);
    expect(await zinsBuchen(id, -1_04)).toBe("2121");
    await u.bank.updateLoanDefaults(actor, { ...vorgaben, interestOwnAccountId });
    await expect(darlehen({ interestOwnAccountId })).rejects.toThrow("Das eigene Konto ist archiviert.");
    await u.bank.updateLoanDefaults(actor, { ...vorgaben, interestOwnAccountId: null });
    expect(await zinsBuchen(id, -1_05)).toBe("2120");
    await expect(deleteOwnAccount(actor, interestOwnAccountId)).rejects.toThrow("im Journal schon gebucht");
  });

  it("lässt sich nicht löschen, solange es an einem Darlehen steht", async () => {
    const interestOwnAccountId = await anlegen("zinsenLangfristig", "2121");
    await darlehen({ interestOwnAccountId });
    await expect((await konten()).deleteOwnAccount(actor, interestOwnAccountId)).rejects.toThrow(
      "Das Konto 2121 ist Zinskonto des Darlehens „Hausbank“; es lässt sich nur archivieren.",
    );
  });

  it("nach einem Wechsel des Kontenrahmens gilt wieder das eingebaute Konto", async () => {
    const id = await darlehen({ interestOwnAccountId: await anlegen("zinsenLangfristig", "2121") });
    await firma(u, { kontenrahmen: "SKR04", versteuerung: "soll" });
    expect(await zinsBuchen(id, -2_01)).toBe("7320");
  });
});
