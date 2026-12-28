import { ACCOUNTS, DATEV_13B_OHNE_SATZ, isCustomRate, istSteuerkonto, type Kontenrahmen } from "@haben/core";
import { datevAutomatik } from "./datev-automatikkonten.ts";
import { bruttoZeilen, type BruttoZeile } from "./datev-brutto.ts";
import { DATEV_AUTOMATIC_ACCOUNTS, type DatevExportEntry, type DatevExportLine } from "./datev-export.ts";
import { datevZeilen } from "./datev-steuer.ts";

// DATEV, Steuerschlüssel-Tabelle SKR03/SKR04, Dok. 0907049 und 0907055. § 13b trägt im Journal
// keinen Satz im Schlüssel. Die Konten müssen ebenfalls passen, insbesondere bei 7 % (DATEV_13B_OHNE_SATZ).
const SCHLUESSEL_13B = new Map([
  ["RC13bEU", ["506", "507"]],
  ["RC13bDrittland", ["511", "512"]],
  ["RC13bInland", ["526", "527"]],
]);

// Rundet die Steuer auf null Cent, bleibt nur die steuerpflichtige Grundlage im Journal.
const MIT_STEUER = new Set(["USt19", "USt7", "VSt19", "VSt7", "VSt16", "VSt5", "VStAndere", "IGE19", "IGE7", "EUSt", ...SCHLUESSEL_13B.keys()]);

const saldo = (l: DatevExportLine) => l.debit - l.credit;

function schluessel(kr: Kontenrahmen, basis: DatevExportLine, steuer: DatevExportLine): string | null {
  const { taxCode, account } = basis;
  if (taxCode === "USt19" || taxCode === "USt7") {
    const rate = taxCode === "USt19" ? 1900 : 700;
    return steuer.account === ACCOUNTS[kr].ust[rate] && DATEV_AUTOMATIC_ACCOUNTS[kr].has(account) ? "" : null;
  }
  if (datevAutomatik(kr, account)) return null;
  if (taxCode === "VSt19") return "9";
  if (taxCode === "VSt7") return "8";
  if (taxCode === "IGE19") return "701";
  if (taxCode === "IGE7") return "702";
  return SCHLUESSEL_13B.get(taxCode ?? "")?.[steuer.account === DATEV_13B_OHNE_SATZ[kr].ust ? 1 : 0] ?? null;
}

/** Nur ein Gegenkonto und je Satz eine eindeutige Grundlage. Der Import muss daraus genau die Journalzeilen erzeugen. */
function zusammenfassen(kr: Kontenrahmen, sach: DatevExportLine[], steuern: DatevExportLine[]): BruttoZeile[] | null {
  const gegenkonten = sach.filter((l) => !l.taxCode);
  const [gegen] = gegenkonten;
  if (!gegen || gegenkonten.length !== 1 || datevAutomatik(kr, gegen.account)) return null;
  const ergebnis: BruttoZeile[] = [gegen];
  const offen = new Set(steuern);
  for (const basis of sach) {
    if (basis === gegen) continue;
    const passend = steuern.filter((l) => l.taxCode === basis.taxCode);
    const [steuer] = passend;
    if (!steuer || passend.length !== 1 || !offen.has(steuer)) return null;
    const buKey = schluessel(kr, basis, steuer);
    if (buKey === null) return null;
    const brutto = buKey === "" || buKey === "9" || buKey === "8";
    const betrag = saldo(basis) + (brutto ? saldo(steuer) : 0);
    if (!betrag || Math.sign(betrag) === Math.sign(saldo(gegen))) return null;
    const { zeilen, hinweis } = datevZeilen(
      { account: gegen.account, contraAccount: basis.account, amount: Math.abs(betrag), side: betrag > 0 ? "H" : "S", buKey },
      kr,
    );
    if (hinweis || !zeilen.some((z) => z.account === basis.account && z.saldo === saldo(basis))) return null;
    for (const z of zeilen.filter((z) => z.steuer)) {
      const code = z.selbstgeschuldet && z.steuer === "vorsteuer" ? (basis.taxCode?.startsWith("IGE") ? "VStIGE" : "VSt13b") : basis.taxCode;
      const treffer = steuern.find((l) => offen.has(l) && l.taxCode === code && l.account === z.account && saldo(l) === z.saldo);
      if (!treffer) return null;
      offen.delete(treffer);
    }
    ergebnis.push({ ...basis, debit: Math.max(betrag, 0), credit: Math.max(-betrag, 0), buKey });
  }
  return offen.size === 0 ? ergebnis : null;
}

/**
 * Wahl je Download (#4274), vor dem Ersetzen der Sammelkonten durch Personenkonten. Vorschau und Export
 * arbeiten auf denselben Zeilen. Bei unklaren Buchungen bleiben die Zeilen der ganzen Buchung getrennt.
 */
export function datevSteuerstapel<T extends DatevExportEntry>(journal: readonly T[], kr: Kontenrahmen) {
  const getrennt: T[] = [];
  const ohneSatz = DATEV_13B_OHNE_SATZ[kr];
  const steuerkonto = ({ account }: DatevExportLine) => istSteuerkonto(kr, account) || account === ohneSatz.ust || account === ohneSatz.vorsteuer;
  const entries = journal.map((e) => {
    const steuern = e.lines.filter(steuerkonto);
    if (!steuern.length && !e.lines.some((l) => l.taxCode && MIT_STEUER.has(l.taxCode))) return e;
    // DATEV Dok. 1018040, Abschnitt 5: Ohne Leistungsdatum zählt das Belegdatum. Im zweiten Halbjahr
    // 2020 rechnen auch BU 3 und 2 für sonstige Erträge mit 16 und 5 %. Der Import kennt den Wechsel nicht.
    if (isCustomRate(1900, e.date) || isCustomRate(700, e.date)) {
      getrennt.push(e);
      return e.sonstigerErtrag ? { ...e, sonstigerErtrag: false } : e;
    }
    if (bruttoZeilen(e, kr) !== e.lines) return e;
    const lines = zusammenfassen(
      kr,
      e.lines.filter((l) => !steuerkonto(l)),
      steuern,
    );
    if (lines) return { ...e, lines };
    getrennt.push(e);
    return e;
  });
  return { entries, getrennt };
}
