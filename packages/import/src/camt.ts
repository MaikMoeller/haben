import type { Cents } from "@haben/core";
import { XMLParser, XMLValidator } from "fast-xml-parser";
import { finish, indexed, optional, optionalReference, pendingWarning, requireAmount, type Tx } from "./common.ts";
import { gegenparteiAusFreitext } from "./camt-freitext.ts";
import { StatementParseError } from "./errors.ts";
import { normalizeIban, normalizeText, parseDate, parseDotAmount, requireDate } from "./text.ts";
import type { ParsedStatement } from "./types.ts";

// Knoten nach dem Einlesen ohne Namensraum-Präfixe; von den Attributen nur Ccy, als "@_Ccy"
type Node = Record<string, unknown>;

function list(value: unknown): unknown[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

/** Alle Knoten am Ende des Pfads, auch wenn er mehrfach vorkommt. */
function all(node: unknown, ...path: string[]): unknown[] {
  const last = path.pop();
  const parent = child(node, ...path);
  if (last === undefined || parent === null || typeof parent !== "object") return [];
  return list((parent as Node)[last]);
}

function child(node: unknown, ...path: string[]): unknown {
  let current = node;
  for (const key of path) {
    if (current === null || typeof current !== "object") return undefined;
    const next = (current as Node)[key];
    current = Array.isArray(next) ? next[0] : next;
  }
  return current;
}

/** Text am Ende des Pfads; ein leeres Element gilt wie ein fehlendes */
function text(node: unknown, ...path: string[]): string | undefined {
  const value = child(node, ...path);
  if (typeof value === "string") return value.trim() || undefined;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (value !== null && typeof value === "object" && "#text" in value) {
    return String((value as Node)["#text"]).trim();
  }
  return undefined;
}

function attr(node: unknown, name: string, ...path: string[]): string | undefined {
  const value = child(node, ...path);
  if (value === null || typeof value !== "object") return undefined;
  const a = (value as Node)[`@_${name}`];
  return typeof a === "string" ? a : undefined;
}

/**
 * <Amt Ccy="EUR">12.34</Amt> mit <CdtDbtInd>DBIT</CdtDbtInd> → -1234. ISO 20022 erlaubt bis zu fünf
 * Nachkommastellen; was über den Cent hinausgeht, muss null sein. Das Vorzeichen steht nur in CdtDbtInd: Pflicht bei Saldo
 * und Umsatz, freiwillig am Posten (DFÜ-Abkommen, Anlage 3 V26.11, Kap. 7.1.5 bis 7.1.7), der Betrag ist nie negativ
 * (ISO 20022, ActiveOrHistoricCurrencyAndAmount). Sonst würde aus einer Ausgabe still ein Eingang.
 */
function signedAmount(amountNode: unknown, indicator: string | undefined, where: string): Cents {
  const raw = text(amountNode) ?? "";
  const cents = requireAmount(parseDotAmount(raw.trim().replace(/(\.\d{2})0{1,3}$/, "$1")), raw, where);
  if (cents < 0) throw new StatementParseError(`Negativer Betrag „${raw}“ (${where}).`);
  if (indicator !== "CRDT" && indicator !== "DBIT") {
    throw new StatementParseError(`Ungültige Richtung „${indicator ?? ""}“ (${where}), erwartet CRDT für Eingang oder DBIT für Ausgabe.`);
  }
  return indicator === "DBIT" ? -cents : cents;
}

function dateOf(node: unknown): string | undefined {
  return text(node, "Dt") ?? text(node, "DtTm");
}

function partyName(party: unknown): string | undefined {
  return text(party, "Nm") ?? text(party, "Pty", "Nm");
}

function status(entry: unknown): string {
  return (text(entry, "Sts") ?? text(entry, "Sts", "Cd") ?? text(entry, "Sts", "Prtry") ?? "BOOK").toUpperCase();
}

const families: Record<string, string> = {
  RCDT: "Gutschrift",
  ICDT: "Überweisung",
  IDDT: "Lastschrift",
  RDDT: "Lastschrifteinzug",
  CCRD: "Kartenzahlung",
  MCRD: "Kartenzahlung",
  CHRG: "Entgelt",
  INTR: "Zinsen",
};

function transactionType(node: unknown): string | undefined {
  const proprietary = text(node, "BkTxCd", "Prtry", "Cd");
  const family = text(node, "BkTxCd", "Domn", "Fmly", "Cd");
  return (family ? families[family] : undefined) ?? proprietary;
}

/**
 * Buchungsart eines Abgangs, den die Bank als Rückgabe ausweist, mit ihrem Grund (RtrInf, etwa AM04). Die Familie des
 * Umsatzes sagt es nicht, sie heißt bei einer Rücklastschrift ebenso „Lastschrift“.
 */
function rueckgabeType(node: unknown, freitext: string, type: string | undefined): string | undefined {
  if (child(node, "RtrInf") !== undefined) return ["Rückgabe", text(node, "RtrInf", "Rsn", "Cd")].filter(Boolean).join(" ");
  // Nur bei einer Lastschrift und am Anfang: Der Freitext mancher Banken wiederholt den Zweck, und den schreibt nicht die Bank
  if (type !== families.IDDT) return undefined;
  return /^(SEPA[- ]?)?(Lastschrift[- ]?r(ü|ue)ckgabe|R(ü|ue)ck(lastschrift|belastung))\b/i.exec(freitext)?.[0];
}

function familyCode(node: unknown): string | undefined {
  const domain = text(node, "BkTxCd", "Domn", "Cd");
  const family = text(node, "BkTxCd", "Domn", "Fmly", "Cd");
  const sub = text(node, "BkTxCd", "Domn", "Fmly", "SubFmlyCd");
  return domain && family ? [domain, family, sub].filter(Boolean).join("/") : undefined;
}

function purposeOf(details: unknown): string {
  const unstructured = all(details, "RmtInf", "Ustrd")
    .map((u) => text(u) ?? "")
    .join(" ");
  if (normalizeText(unstructured) !== "") return normalizeText(unstructured);
  const structured = all(details, "RmtInf", "Strd")
    .map((s) => text(s, "CdtrRefInf", "Ref") ?? text(s, "AddtlRmtInf") ?? "")
    .join(" ");
  return normalizeText(structured);
}

function parseXml(xml: string): Node {
  const valid = XMLValidator.validate(xml);
  if (valid !== true) {
    throw new StatementParseError(`Die XML-Datei ist fehlerhaft (Zeile ${valid.err.line}): ${valid.err.msg}`);
  }
  const parser = new XMLParser({
    // Nur die Währung am Betrag liest attr(); den Pfad der Knoten als Text (jPath) braucht hier niemand
    ignoreAttributes: (name) => name !== "Ccy",
    jPath: false,
    attributeNamePrefix: "@_",
    removeNSPrefix: true,
    parseTagValue: false,
    parseAttributeValue: false,
    trimValues: true,
    // dekodiert auch numerische Zeichenreferenzen (&#252;)
    htmlEntities: true,
  });
  return parser.parse(xml) as Node;
}

export function isCamt053(xml: string): boolean {
  return /<(\w+:)?BkToCstmrStmt[\s>]/.test(xml);
}

/** Gebuchter Eintrag (Ntry), dessen Angaben jede Transaktion daraus übernimmt */
interface Eintrag {
  type: string | undefined;
  bookingDate: string;
  valueDate: string | undefined;
  entryCurrency: string;
  additional: string;
  entryRef: string | undefined;
}

/** Transaktion aus einem Eintrag bzw. einem Posten (TxDtls) darin */
function transaktion(d: unknown, amount: Cents, purposeFallback: string, inBatch: boolean, eintrag: Eintrag): Tx {
  const { type, bookingDate, valueDate, entryCurrency, additional, entryRef } = eintrag;
  const endToEnd = optionalReference(text(d, "Refs", "EndToEndId"));
  const credit = amount >= 0;
  const party = child(d, "RltdPties", credit ? "Dbtr" : "Cdtr");
  const ultimate = child(d, "RltdPties", credit ? "UltmtDbtr" : "UltmtCdtr");
  const account = child(d, "RltdPties", credit ? "DbtrAcct" : "CdtrAcct");
  const purpose = purposeOf(d);
  // Der Text des Eintrags gilt in einer Sammelbuchung nicht für den einzelnen Posten
  const freitext = text(d, "AddtlTxInf") ?? (inBatch ? "" : additional);
  const eigeneArt = transactionType(d) ?? type;
  const ausFreitext = child(d, "RltdPties") === undefined ? gegenparteiAusFreitext(freitext, purpose, credit) : undefined;
  return {
    bookingDate,
    valueDate,
    amount,
    currency: attr(d, "Ccy", "Amt") ?? entryCurrency,
    counterpartyName: ausFreitext?.name ?? normalizeText(partyName(party) ?? partyName(ultimate)),
    counterpartyIban: ausFreitext ? ausFreitext.iban : normalizeIban(text(account, "Id", "IBAN")),
    purpose: purpose !== "" ? purpose : purposeFallback,
    type: (credit ? undefined : rueckgabeType(d, freitext, eigeneArt)) ?? eigeneArt,
    // In Sammelbuchungen teilen sich alle Posten die Referenz des Eintrags
    bankReference: optionalReference(text(d, "Refs", "AcctSvcrRef")) ?? (inBatch ? (endToEnd ?? entryRef) : (entryRef ?? endToEnd)),
    endToEndId: endToEnd,
    mandateReference: optional(normalizeText(text(d, "Refs", "MndtId"))),
    // bis .001.02 direkt unter Cdtr, ab .001.08 unter Cdtr/Pty
    creditorId: optional(
      normalizeText(text(d, "RltdPties", "Cdtr", "Id", "PrvtId", "Othr", "Id") ?? text(d, "RltdPties", "Cdtr", "Pty", "Id", "PrvtId", "Othr", "Id")),
    ),
  };
}

/**
 * Kennung des eingereichten Sammlers (NtryDtls/Btch/PmtInfId), den eine Gutschrift ohne Einzelangaben nennt: DFÜ-Abkommen,
 * Anlage 3 V26.11, Kap. 7.1.6 und 7.4, Fall C. Fasst die Bank mehrere Sammler zusammen, reicht dem Lastschriftabgleich
 * einer davon. Ein Abgang bekommt sie nicht: Dort hieße sie für die Rücklastschrift, dass er eine andere Lastschrift nennt.
 */
function sammlerKennung(entry: unknown, amount: Cents): string | undefined {
  if (amount <= 0) return undefined;
  const batches = all(entry, "NtryDtls").flatMap((n) => all(n, "Btch"));
  return batches.map((b) => optionalReference(text(b, "PmtInfId"))).find((id) => id !== undefined);
}

/** Umsätze eines gebuchten Eintrags (Ntry): einer, bei einer Sammelbuchung mit eigenen Einzelbeträgen einer je Posten */
function umsaetzeAus(entry: unknown, where: string, currency: string): { txs: Tx[]; warnings: string[] } {
  const indicator = text(entry, "CdtDbtInd");
  const entryAmount = signedAmount(child(entry, "Amt"), indicator, where);
  const additional = normalizeText(text(entry, "AddtlNtryInf"));
  const eintrag: Eintrag = {
    type: transactionType(entry) ?? optional(additional) ?? familyCode(entry),
    bookingDate: requireDate(dateOf(child(entry, "BookgDt")), where),
    valueDate: parseDate(dateOf(child(entry, "ValDt")) ?? "") ?? undefined,
    entryCurrency: attr(entry, "Ccy", "Amt") ?? currency,
    additional,
    entryRef: optionalReference(text(entry, "AcctSvcrRef")),
  };
  // Mehrere NtryDtls-Blöcke sind selten, aber erlaubt
  const details = all(entry, "NtryDtls").flatMap((n) => all(n, "TxDtls"));

  const ownAmount = (d: unknown): unknown => child(d, "Amt") ?? child(d, "AmtDtls", "TxAmt", "Amt");
  // Nur eine fehlende Richtung kommt vom Umsatz; eine leere ist ungültig wie jede unbekannte
  const ownIndicator = (d: unknown) => (child(d, "CdtDbtInd") === undefined ? indicator : text(d, "CdtDbtInd"));
  if (details.length > 1 && details.every((d) => ownAmount(d) !== undefined)) {
    const txs = details.map((d) => transaktion(d, signedAmount(ownAmount(d), ownIndicator(d), where), additional, true, eintrag));
    const stimmt = txs.reduce((sum, tx) => sum + tx.amount, 0) === entryAmount;
    return { txs, warnings: stimmt ? [] : [`Sammelbuchung: Einzelbeträge ergeben nicht den Gesamtbetrag (${where}).`] };
  }
  const einzeln = transaktion(details[0], entryAmount, additional, false, eintrag);
  const tx = { ...einzeln, endToEndId: einzeln.endToEndId ?? sammlerKennung(entry, entryAmount) };
  const purposes = details.length > 1 ? details.map(purposeOf).filter((p) => p !== "") : [];
  return { txs: [purposes.length > 0 ? { ...tx, purpose: purposes.join(" ") } : tx], warnings: [] };
}

/** ISO 20022 camt.053 (Versionen .001.02 bis .001.08). Nur ein Konto pro Datei. */
export function parseCamt053(xml: string): ParsedStatement {
  const doc = parseXml(xml);
  const root = child(doc, "Document", "BkToCstmrStmt") ?? child(doc, "BkToCstmrStmt");
  const statements = all(root, "Stmt");
  if (statements.length === 0) throw new StatementParseError("Die CAMT-Datei enthält keinen Kontoauszug (Stmt).");

  const result: ParsedStatement = { format: "camt053", currency: "EUR", transactions: [], warnings: [] };
  const txs: Tx[] = [];
  let pending = 0;
  let currency: string | undefined;
  const fromDates: string[] = [];
  const toDates: string[] = [];

  statements.forEach((stmt, s) => {
    const iban = normalizeIban(text(stmt, "Acct", "Id", "IBAN"));
    if (s === 0) {
      result.accountIban = iban;
      result.accountName = optional(normalizeText(text(stmt, "Acct", "Nm")));
    } else if (iban !== result.accountIban) {
      throw new StatementParseError("Die CAMT-Datei enthält Auszüge mehrerer Konten. Bitte je Konto eine Datei hochladen.");
    }
    currency ??= text(stmt, "Acct", "Ccy");

    const from = parseDate(text(stmt, "FrToDt", "FrDtTm") ?? "");
    const to = parseDate(text(stmt, "FrToDt", "ToDtTm") ?? "");
    if (from) fromDates.push(from);
    if (to) toDates.push(to);

    for (const bal of all(stmt, "Bal")) {
      const code = text(bal, "Tp", "CdOrPrtry", "Cd");
      const amount = signedAmount(child(bal, "Amt"), text(bal, "CdtDbtInd"), `Saldo ${code ?? ""}`);
      currency ??= attr(bal, "Ccy", "Amt");
      // Bei mehreren Auszügen zählt der erste Anfangs- und der letzte Endsaldo
      if ((code === "OPBD" || code === "PRCD") && result.openingBalance === undefined) {
        result.openingBalance = amount;
      }
      if (code === "CLBD") result.closingBalance = amount;
    }

    all(stmt, "Ntry").forEach((entry, e) => {
      const where = `Auszug ${s + 1}, Umsatz ${e + 1}`;
      const st = status(entry);
      if (st === "PDNG") {
        pending++;
        return;
      }
      if (st !== "BOOK" && st !== "BOOKED") {
        result.warnings.push(`Umsatz mit Status ${st} übersprungen (${where}).`);
        return;
      }
      const umsaetze = umsaetzeAus(entry, where, currency ?? "EUR");
      // Nicht als Argumente (...): Ein Umsatz kann Hunderttausende Posten haben
      for (const tx of umsaetze.txs) txs.push(tx);
      result.warnings.push(...umsaetze.warnings);
    });
  });

  result.currency = currency ?? txs[0]?.currency ?? "EUR";
  result.transactions = indexed(txs);
  result.warnings.push(...pendingWarning(pending));
  if (fromDates.length > 0) result.periodFrom = fromDates.sort()[0];
  if (toDates.length > 0) result.periodTo = toDates.sort()[toDates.length - 1];
  return finish(result);
}
