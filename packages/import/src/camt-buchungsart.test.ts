import { expect, it } from "vitest";
import { parseCamt053 } from "./camt.ts";

// Reihenfolge, aus der ein Umsatz seine Buchungsart nimmt
const eigene = (code: string) => `<BkTxCd><Prtry><Cd>${code}</Cd></Prtry></BkTxCd>`;
const DOMAENE = "<BkTxCd><Domn><Cd>PMNT</Cd><Fmly><Cd>NTAV</Cd><SubFmlyCd>NTAV</SubFmlyCd></Fmly></Domn></BkTxCd>";
const ZUSATZ = "<AddtlNtryInf>Dauerauftrag</AddtlNtryInf>";

it.each([
  ["dem Posten", eigene("UMSATZ"), eigene("POSTEN"), ZUSATZ, "POSTEN"],
  ["dem Umsatz", eigene("UMSATZ"), "", ZUSATZ, "UMSATZ"],
  ["dem Text des Umsatzes", DOMAENE, "", ZUSATZ, "Dauerauftrag"],
  ["dem Code nach ISO 20022", DOMAENE, "", "", "PMNT/NTAV/NTAV"],
])("nimmt die Buchungsart aus %s", (_, umsatz, posten, zusatz, type) => {
  const eintrag = (anzahl: number) =>
    `<Ntry><Amt Ccy="EUR">${anzahl}.00</Amt><CdtDbtInd>DBIT</CdtDbtInd><BookgDt><Dt>2026-10-05</Dt></BookgDt>${umsatz}<NtryDtls>${`<TxDtls><Amt Ccy="EUR">1.00</Amt>${posten}</TxDtls>`.repeat(anzahl)}</NtryDtls>${zusatz}</Ntry>`;
  const xml = `<Document><BkToCstmrStmt><Stmt><Acct><Id><IBAN>DE02120300000000202051</IBAN></Id></Acct>${eintrag(1)}${eintrag(2)}</Stmt></BkToCstmrStmt></Document>`;
  expect(parseCamt053(xml).transactions.map((t) => t.type)).toEqual([type, type, type]);
});

it.each([
  ["mit dem Grund der Bank", "DBIT", "<RtrInf><Rsn><Cd>AM04</Cd></Rsn></RtrInf>", "", "Rückgabe AM04"],
  ["am Text des Umsatzes", "DBIT", "", "Rücklastschrift Rechnung 1", "Rücklastschrift"],
  ["in getrennter Schreibweise", "DBIT", "", "SEPA-LASTSCHRIFT-RUECKGABE", "SEPA-LASTSCHRIFT-RUECKGABE"],
  ["nicht, wenn das Wort weiter hinten im Freitext steht", "DBIT", "", "Muster GmbH, Rücklastschrift", "Lastschrift"],
  ["nicht bei einem Eingang", "CRDT", "<RtrInf><Rsn><Cd>AC04</Cd></Rsn></RtrInf>", "", "Lastschrift"],
])("erkennt die Rückgabe einer Lastschrift %s", (_, richtung, rueckgabe, zusatz, type) => {
  const xml = `<Document><BkToCstmrStmt><Stmt><Acct><Id><IBAN>DE02120300000000202051</IBAN></Id></Acct><Ntry><Amt Ccy="EUR">1.00</Amt><CdtDbtInd>${richtung}</CdtDbtInd>
    <BookgDt><Dt>2026-10-05</Dt></BookgDt><BkTxCd><Domn><Cd>PMNT</Cd><Fmly><Cd>IDDT</Cd><SubFmlyCd>UPDD</SubFmlyCd></Fmly></Domn></BkTxCd>
    <NtryDtls><TxDtls>${rueckgabe}</TxDtls></NtryDtls><AddtlNtryInf>${zusatz}</AddtlNtryInf></Ntry></Stmt></BkToCstmrStmt></Document>`;
  expect(parseCamt053(xml).transactions.map((t) => t.type)).toEqual([type]);
});

it("hält eine eigene Überweisung nicht für eine Rückgabe, wenn der Text ihren Zweck wiederholt", () => {
  const xml = `<Document><BkToCstmrStmt><Stmt><Acct><Id><IBAN>DE02120300000000202051</IBAN></Id></Acct><Ntry><Amt Ccy="EUR">1.00</Amt><CdtDbtInd>DBIT</CdtDbtInd>
    <BookgDt><Dt>2026-10-05</Dt></BookgDt><BkTxCd><Domn><Cd>PMNT</Cd><Fmly><Cd>ICDT</Cd><SubFmlyCd>ESCT</SubFmlyCd></Fmly></Domn></BkTxCd>
    <NtryDtls><TxDtls></TxDtls></NtryDtls><AddtlNtryInf>Rücklastschrift Rechnung 1 erstattet</AddtlNtryInf></Ntry></Stmt></BkToCstmrStmt></Document>`;
  expect(parseCamt053(xml).transactions.map((t) => t.type)).toEqual(["Überweisung"]);
});
