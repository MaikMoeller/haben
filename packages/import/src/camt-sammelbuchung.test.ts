import { describe, expect, it } from "vitest";
import { parseCamt053 } from "./camt.ts";

const posten = (betrag: string | undefined, zweck: string) =>
  `<TxDtls>${betrag === undefined ? "" : `<Amt Ccy="EUR">${betrag}</Amt>`}<RmtInf><Ustrd>${zweck}</Ustrd></RmtInf></TxDtls>`;
const lesen = (details: string, { kontoWaehrung = "EUR", ccy = ' Ccy="EUR"', text = "", richtung = "DBIT" } = {}) =>
  parseCamt053(
    `<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02"><BkToCstmrStmt><Stmt><Id>1</Id><Acct><Id><IBAN>DE02120300000000202051</IBAN></Id><Ccy>${kontoWaehrung}</Ccy></Acct><Ntry><Amt${ccy}>30.00</Amt><CdtDbtInd>${richtung}</CdtDbtInd><Sts>BOOK</Sts><BookgDt><Dt>2026-10-05</Dt></BookgDt><NtryDtls>${details}</NtryDtls><AddtlNtryInf>${text}</AddtlNtryInf></Ntry></Stmt></BkToCstmrStmt></Document>`,
  );

describe("CAMT-Sammelbuchung", () => {
  it("warnt nur, wenn die Einzelbeträge nicht den Gesamtbetrag ergeben", () => {
    const falsch = lesen(posten("10.00", "A") + posten("19.99", "B"));
    expect(falsch.transactions.map((t) => t.amount)).toEqual([-1000, -1999]);
    expect(falsch.warnings).toEqual(["Sammelbuchung: Einzelbeträge ergeben nicht den Gesamtbetrag (Auszug 1, Umsatz 1)."]);
    expect(lesen(posten("10.00", "A") + posten("20.00", "B")).warnings).toEqual([]);
  });

  it("bleibt ein Umsatz mit allen Verwendungszwecken, wenn einem Posten der Betrag fehlt", () => {
    const s = lesen(posten("10.00", "Rechnung 1") + posten(undefined, "") + posten("20.00", "Rechnung 2"));
    expect(s.transactions.map((t) => [t.amount, t.purpose])).toEqual([[-3000, "Rechnung 1 Rechnung 2"]]);
  });

  it("nimmt für einen Posten ohne Verwendungszweck den Text des Eintrags", () => {
    expect(lesen(posten("10.00", "") + posten("20.00", "B"), { text: "Sammler" }).transactions.map((t) => t.purpose)).toEqual(["Sammler", "B"]);
  });

  it("nimmt die Währung am Betrag des Umsatzes, sonst die des Kontos", () => {
    expect(lesen("", { ccy: ' Ccy="CHF"' }).transactions[0]!.currency).toBe("CHF");
    expect(lesen("", { ccy: "", kontoWaehrung: "USD" }).transactions[0]!.currency).toBe("USD");
  });
});

/** Sammelgutschrift mit Verweis auf die eingereichte Datei (DFÜ-Abkommen, Anlage 3 V26.11, Kap. 7.1.6 und 7.4, Fall C) */
describe("CAMT-Sammelgutschrift mit PmtInfId (#4079)", () => {
  const btch = (id: string) => `<Btch><MsgId>HABEN-AAAA</MsgId>${id}<NbOfTxs>2</NbOfTxs></Btch>`;
  const kennung = btch("<PmtInfId>HABEN-AAAA-1</PmtInfId>");
  // Ein nicht aufgelöster Sammler hat nach der DK genau ein TxDtls, mit Gesamtbetrag und Geschäftsvorfall (Kap. 7.1.7, 7.4)
  const ohneEinzelangaben = '<TxDtls><Amt Ccy="EUR">30.00</Amt><CdtDbtInd>CRDT</CdtDbtInd><BkTxCd><Prtry><Cd>NDDT+192+9999</Cd></Prtry></BkTxCd></TxDtls>';
  const eingang = (details: string) => lesen(details, { richtung: "CRDT" }).transactions.map((t) => [t.amount, t.endToEndId, t.bankReference]);

  it.each([
    ["ohne TxDtls", kennung],
    ["mit TxDtls ohne Einzelangaben", kennung + ohneEinzelangaben],
    ["mit NOTPROVIDED als EndToEndId", `${kennung}<TxDtls><Refs><EndToEndId>NOTPROVIDED</EndToEndId></Refs></TxDtls>`],
    ["hinter einem Sammler ohne Kennung", btch("") + btch("<PmtInfId>NOTPROVIDED</PmtInfId>") + kennung],
    ["vor einem weiteren Sammler", kennung + btch("<PmtInfId>HABEN-AAAA-2</PmtInfId>")],
    ["in einem weiteren NtryDtls", `${ohneEinzelangaben}</NtryDtls><NtryDtls>${kennung}`],
  ])("übernimmt die Kennung des Sammlers, %s, nicht als Referenz der Bank", (_fall, details) => {
    expect(eingang(details)).toEqual([[3000, "HABEN-AAAA-1", undefined]]);
  });

  it("lässt eine EndToEndId vorgehen und zerlegte Posten unverändert", () => {
    const mitEndToEnd = "<TxDtls><Refs><EndToEndId>E2E-1</EndToEndId></Refs></TxDtls>";
    expect(eingang(kennung + mitEndToEnd)).toEqual([[3000, "E2E-1", "E2E-1"]]);
    expect(eingang(kennung + posten("10.00", "A") + posten("20.00", "B")).map((t) => t[1])).toEqual([undefined, undefined]);
  });

  it("ohne Kennung und bei einem Abgang bleibt das Feld leer", () => {
    expect(eingang(btch("") + ohneEinzelangaben)).toEqual([[3000, undefined, undefined]]);
    expect(lesen(kennung).transactions[0]!.endToEndId).toBeUndefined();
  });
});
