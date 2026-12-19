import type { AmazonAbrufErgebnis } from "./abruf.ts";
import { kalenderjahr } from "@haben/core";

export type AbrufMeldung = { tone: "ok" | "info" | "danger"; text: string };

const anzahl = (n: number, eins: string, mehr: string) => `${n} ${n === 1 ? eins : mehr}`;

/** Der Lauf hat nichts Neues gefunden und ist sauber zu Ende gegangen; der Scheduler lässt dann die Meldung weg */
export function istNichtsNeues(e: AmazonAbrufErgebnis): boolean {
  return (
    e.uebernommen.length + e.fremdwaehrung.length + e.keinKurs.length + e.ohneKonto.length + e.mehrdeutig.length + e.fehler.length + e.nichtGeprueft === 0 &&
    !e.abbruch
  );
}

/** Meldungen für die Seite Bank, in derselben Form wie die des Dateiimports */
export function abrufMeldungen(e: AmazonAbrufErgebnis): AbrufMeldung[] {
  const meldungen: AbrufMeldung[] = [];
  if (istNichtsNeues(e)) {
    return [{ tone: "ok", text: `Keine neuen Abrechnungen bei Amazon${e.schonAbgerufen ? ` (${e.schonAbgerufen} schon abgerufen)` : ""}.` }];
  }
  const jeKonto = new Map<string, { abrechnungen: number; umsaetze: number }>();
  for (const u of e.uebernommen) {
    const s = jeKonto.get(u.accountName) ?? { abrechnungen: 0, umsaetze: 0 };
    jeKonto.set(u.accountName, { abrechnungen: s.abrechnungen + 1, umsaetze: s.umsaetze + u.added });
  }
  if (jeKonto.size > 0) {
    const teile = [...jeKonto].map(
      ([name, s]) => `${name}: ${anzahl(s.abrechnungen, "Abrechnung", "Abrechnungen")}, ${anzahl(s.umsaetze, "neuer Umsatz", "neue Umsätze")}`,
    );
    meldungen.push({ tone: "ok", text: teile.join(" · ") });
  }
  for (const u of e.uebernommen) for (const w of u.warnings) meldungen.push({ tone: "info", text: `${u.accountName}, Abrechnung ${u.settlementId}: ${w}` });
  if (e.fremdwaehrung.length > 0) {
    const liste = e.fremdwaehrung.map((f) => `${f.marketplace} in ${f.currency}`).join(", ");
    meldungen.push({
      tone: "info",
      text: `${anzahl(e.fremdwaehrung.length, "Abrechnung", "Abrechnungen")} in Fremdwährung nicht übernommen (${liste}); Haben übernimmt Euro, GBP, PLN und SEK.`,
    });
  }
  if (e.keinKurs.length > 0) {
    const fehlend = [...new Set(e.keinKurs.map((k) => `${k.currency} ${k.month.slice(5, 7)}/${kalenderjahr(k.month)}`))];
    meldungen.push({
      tone: "info",
      text: `${anzahl(e.keinKurs.length, "Abrechnung", "Abrechnungen")} nicht übernommen: Es fehlt der Umsatzsteuer-Umrechnungskurs (${fehlend.join(", ")}). Trage ihn unter Einstellungen › Fremdwährung ein; der nächste Abruf holt die Abrechnung nach.`,
    });
  }
  const ohne = [...new Set(e.ohneKonto)];
  if (ohne.length > 0) {
    meldungen.push({
      tone: "info",
      text: `Kein Amazon-Konto für ${ohne.join(", ")}: ${anzahl(e.ohneKonto.length, "Abrechnung", "Abrechnungen")} nicht übernommen. Lege unter Konto verbinden › Zahlungsdienstleister hinzufügen › Amazon ein Konto für den Marktplatz an, wenn du sie übernehmen willst; dann holt der nächste Abruf sie.`,
    });
  }
  const mehr = [...new Set(e.mehrdeutig)];
  if (mehr.length > 0) {
    meldungen.push({
      tone: "danger",
      text: `Mehrere Amazon-Konten für ${mehr.join(", ")}: ${anzahl(e.mehrdeutig.length, "Abrechnung", "Abrechnungen")} nicht übernommen; bitte von Hand in das richtige Konto importieren.`,
    });
  }
  for (const f of e.fehler) meldungen.push({ tone: "danger", text: f });
  if (e.abbruch && e.nichtGeprueft === 0) {
    meldungen.push({
      tone: "info",
      text:
        e.abbruch === "abgebrochen"
          ? "Abruf abgebrochen, bevor die Liste der Abrechnungen vollständig war. Erneut „Amazon Datenabruf“ startet von vorn."
          : "Abruf nach 30 Minuten beendet, bevor die Liste der Abrechnungen vollständig war. Erneut „Amazon Datenabruf“ startet von vorn.",
    });
  }
  if (e.nichtGeprueft > 0) {
    const n = anzahl(e.nichtGeprueft, "Report", "Reports");
    const text =
      e.abbruch === "abgebrochen"
        ? `Abruf abgebrochen: ${n} noch nicht geprüft. Erneut „Amazon Datenabruf“ macht dort weiter.`
        : e.abbruch === "zeitlimit"
          ? `Abruf nach 30 Minuten beendet: ${n} noch nicht geprüft. Erneut „Amazon Datenabruf“ macht dort weiter.`
          : `${n} noch nicht geprüft.`;
    meldungen.push({ tone: "info", text });
  }
  return meldungen;
}
