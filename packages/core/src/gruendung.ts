import type { DirectSuggestion } from "./direkt-vorschlag.ts";
import type { HinterlegungFirma, HinterlegungZeile } from "./hinterlegung.ts";
import type { ManualLine } from "./manual.ts";
import type { OwnAccount } from "./matching-direkt.ts";
import type { MatchTransaction } from "./matching.ts";
import { type Cents, formatEuro } from "./money.ts";
import { ACCOUNTS, type Kontenrahmen } from "./posting.ts";

/*
 * Bargründung einer GmbH oder UG (#4172): das Stammkapital zum Gründungstag gegen das Gesellschafter-Verrechnungskonto,
 * das die Einzahlung in der Bank ausgleicht. Sacheinlagen gehören nicht dazu.
 *
 * Ausweis nach § 272 Abs. 1 HGB (https://www.gesetze-im-internet.de/hgb/__272.html): das gezeichnete Kapital zum
 * Nennbetrag, davon offen abgesetzt, was nicht eingefordert ist; was eingefordert, aber noch nicht eingezahlt ist, steht
 * gesondert unter den Forderungen. Die Eröffnungsbilanz weist es so aus. Im Jahresabschluss steht der Rest dagegen im Saldo
 * des Verrechnungskontos, zusammen mit allem anderen dort; DATEV hat dafür eigene Konten (SKR03 0830, SKR04 1298).
 */

/**
 * Gezeichnetes Kapital und „Ausstehende Einlagen auf das gezeichnete Kapital, nicht eingefordert (Passivausweis, vom
 * gezeichneten Kapital offen abgesetzt)“ (DATEV-Kontenrahmen SKR03 Art.-Nr. 11174, SKR04 Art.-Nr. 11175)
 */
export const KAPITAL_KONTEN = {
  SKR03: { gezeichnet: "0800", nichtEingefordert: "0820" },
  SKR04: { gezeichnet: "2900", nichtEingefordert: "2910" },
} as const satisfies Record<Kontenrahmen, { gezeichnet: string; nichtEingefordert: string }>;

export interface Bargruendung {
  stammkapital: Cents;
  /** Sofort einzuzahlender Teil; der Rest ist nicht eingefordert */
  eingefordert: Cents;
}

/** § 5 Abs. 1 GmbHG */
const MINDESTSTAMMKAPITAL: Cents = 25_000_00;

/** Was an den Angaben nicht stimmt, je Feld; leer = buchbar. Quellen: https://www.gesetze-im-internet.de/gmbhg/ */
export function bargruendungFehler(rechtsform: "gmbh" | "ug", { stammkapital, eingefordert }: Bargruendung): Partial<Record<keyof Bargruendung, string>> {
  // Der Nennbetrag jedes Geschäftsanteils lautet auf volle Euro (§ 5 Abs. 2 Satz 1 GmbHG), also auch ihre Summe
  if (stammkapital <= 0 || stammkapital % 100 !== 0) return { stammkapital: "Gib das Stammkapital in vollen Euro ein." };
  if (rechtsform === "gmbh" && stammkapital < MINDESTSTAMMKAPITAL) return { stammkapital: "Eine GmbH hat mindestens 25.000 € Stammkapital." };
  // § 5a Abs. 1 GmbHG
  if (rechtsform === "ug" && stammkapital >= MINDESTSTAMMKAPITAL) return { stammkapital: "Ab 25.000 € Stammkapital ist die Gesellschaft eine GmbH." };
  // § 5a Abs. 2 Satz 1 GmbHG
  if (rechtsform === "ug" && eingefordert !== stammkapital) return { eingefordert: "Bei einer UG ist das Stammkapital ganz einzuzahlen." };
  if (eingefordert > stammkapital) return { eingefordert: "Sofort einzuzahlen ist höchstens das Stammkapital." };
  // Vor der Anmeldung ein Viertel jedes Geschäftsanteils, zusammen die Hälfte des Mindeststammkapitals (§ 7 Abs. 2 GmbHG).
  // Die einzelnen Anteile kennt Haben nicht und prüft das Viertel nur an der Summe
  const mindestens = Math.max(Math.ceil(stammkapital / 4), MINDESTSTAMMKAPITAL / 2);
  if (rechtsform === "gmbh" && eingefordert < mindestens) {
    return { eingefordert: `Vor der Anmeldung zum Handelsregister sind mindestens ${formatEuro(mindestens)} einzuzahlen.` };
  }
  return {};
}

/** Buchungszeilen des Stammkapitals zum Gründungstag */
export function bargruendungLines(kontenrahmen: Kontenrahmen, { stammkapital, eingefordert }: Bargruendung): ManualLine[] {
  const { gezeichnet, nichtEingefordert } = KAPITAL_KONTEN[kontenrahmen];
  return [
    { account: ACCOUNTS[kontenrahmen].gesellschafter, debit: eingefordert, credit: 0 },
    { account: nichtEingefordert, debit: stammkapital - eingefordert, credit: 0 },
    { account: gezeichnet, debit: 0, credit: stammkapital },
  ].filter((line) => line.debit !== 0 || line.credit !== 0);
}

/** Die Angaben aus einer Buchung, auch einer von Hand erfassten; null, wenn sie keine Bargründung ist */
export function bargruendungAus(kontenrahmen: Kontenrahmen, lines: readonly ManualLine[]): Bargruendung | null {
  const { gezeichnet, nichtEingefordert } = KAPITAL_KONTEN[kontenrahmen];
  const soll: string[] = [ACCOUNTS[kontenrahmen].gesellschafter, nichtEingefordert];
  if (!lines.every((l) => (l.account === gezeichnet ? l.credit > 0 : soll.includes(l.account) && l.debit > 0))) return null;
  const stammkapital = lines.reduce((sum, l) => sum + l.credit, 0);
  const eingefordert = lines.filter((l) => l.account === soll[0]).reduce((sum, l) => sum + l.debit, 0);
  return stammkapital > 0 ? { stammkapital, eingefordert } : null;
}

const EINLAGE_ZWECK = /stamm(kapital|einlage)|kapitaleinlage|gesellschaftereinlage|\beinlage\b/i;

/**
 * Einzahlung auf das Stammkapital: ein Eingang genau über die offene Einlage (`offen`) oder ein kleinerer, dessen Verwendungszweck
 * sie nennt, etwa je Gesellschafter. Gebucht wird wie „Gesellschafter“ gegen das Verrechnungskonto.
 */
export function suggestStammeinlage(
  tx: Pick<MatchTransaction, "amount" | "purpose">,
  offen: Cents,
  konto: Pick<OwnAccount, "purpose" | "provider">,
): DirectSuggestion | null {
  if (offen <= 0 || konto.purpose === "privat" || konto.provider || tx.amount <= 0) return null;
  if (tx.amount !== offen && !(tx.amount < offen && EINLAGE_ZWECK.test(tx.purpose))) return null;
  return { kind: "privat", stammeinlage: true, reasons: [`Einlage auf das Stammkapital, noch ${formatEuro(offen)} offen`] };
}

export interface Eroeffnungsbilanz {
  firma: HinterlegungFirma;
  /** Gründungstag, JJJJ-MM-TT */
  stichtag: string;
  aktiva: HinterlegungZeile[];
  passiva: HinterlegungZeile[];
  /** Auf beiden Seiten gleich */
  summe: Cents;
}

const zeile = (label: string, betrag: Cents): HinterlegungZeile => ({ label, betrag, vorjahr: null });

/**
 * Eröffnungsbilanz zum Gründungstag (§ 242 Abs. 1 HGB), vor der Einzahlung: die eingeforderte Einlage als Forderung, auf der
 * Passivseite das Eigenkapital. Ist nur ein Teil eingefordert, steht die Rechnung dazu unter dem Posten „Eingefordertes Kapital“.
 */
export function eroeffnungsbilanz(firma: HinterlegungFirma, { tag, stammkapital, eingefordert }: Bargruendung & { tag: string }): Eroeffnungsbilanz {
  const offen = stammkapital - eingefordert;
  return {
    firma,
    stichtag: tag,
    aktiva: [
      zeile("B. Umlaufvermögen", eingefordert),
      { ...zeile("davon Forderungen gegen Gesellschafter: eingeforderte, noch nicht eingezahlte Einlagen", eingefordert), vermerk: true },
    ],
    passiva:
      offen === 0
        ? [zeile("A. Eigenkapital: Gezeichnetes Kapital", stammkapital)]
        : [
            zeile("A. Eigenkapital: Eingefordertes Kapital", eingefordert),
            { ...zeile("Gezeichnetes Kapital", stammkapital), vermerk: true },
            { ...zeile("abzüglich nicht eingeforderter ausstehender Einlagen", -offen), vermerk: true },
          ],
    summe: eingefordert,
  };
}
