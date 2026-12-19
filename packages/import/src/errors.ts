import { kalenderjahr } from "@haben/core";
/** Die Datei ist kein unterstützter Kontoauszug oder ist beschädigt. */
export class StatementParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StatementParseError";
  }
}

/** Für die Abrechnung in Fremdwährung fehlt der Umsatzsteuer-Umrechnungskurs ihres Monats (JJJJ-MM); nichts wird importiert, bis er vorliegt. */
export class KursFehltError extends StatementParseError {
  readonly currency: string;
  readonly month: string;

  constructor(currency: string, month: string) {
    super(
      `Für ${currency} fehlt der Umsatzsteuer-Umrechnungskurs ${month.slice(5, 7)}/${kalenderjahr(month)}. Trage ihn unter Einstellungen › Fremdwährung ein und importiere die Abrechnung dann erneut; bis dahin übernimmt Haben nichts davon.`,
    );
    this.name = "KursFehltError";
    this.currency = currency;
    this.month = month;
  }
}
