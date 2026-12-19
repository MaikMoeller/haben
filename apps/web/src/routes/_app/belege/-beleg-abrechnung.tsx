import { formatEuro, parseEuro } from "@haben/core";
import { Icon, type IconName } from "../../../components/Icon.tsx";
import { abrechnungProben, type ProbeStand } from "./-beleg-abgleich.ts";
import type { DocumentFormState } from "./-beleg-zustand.ts";

/*
 * Die zwei Blöcke einer Abrechnung über einen Zeitraum (#3005): Die Positionen darüber sind die **Kosten des Zeitraums**,
 * der Betrag des Belegs ist die **Differenz** aus Aufwand und Zahlungen. Beide stehen gegen ihre eigene Zahl aus dem Beleg:
 * die Kosten gegen die Kostensumme, der Betrag gegen den Saldo. Keiner der beiden Blöcke verlangt, den Betrag auf die
 * Kostensumme zu setzen — genau dieser Handeingriff war der Anlass von #3005.
 */

/** Eine Zeile „Name — Betrag“ der Abrechnung */
function Zeile({ name, wert }: { name: string; wert: string }) {
  return (
    <tr>
      <th scope="row">{name}</th>
      <td className="num">{wert}</td>
      <td />
    </tr>
  );
}

/** Der Betrag des Belegs mit seinen drei Zeilen: Aufwand, Zahlungen und Saldo, dazu das Feld für den Betrag */
export function AbrechnungBetrag({ f }: { f: DocumentFormState }) {
  const { abrechnung, gesamt, setGesamt, setDirty, foreign, error, readOnly } = f;
  if (!abrechnung) return null;
  const fehler = error("gesamt") ?? error("abrechnung");
  const zahlt = abrechnung.zahlungen.reduce((summe, z) => summe + z, 0);
  return (
    <div className="beleg-abrechnung">
      <h3 className="small">Betrag laut Abrechnung</h3>
      <table className="summen-tabelle">
        <thead>
          <tr>
            <th scope="col">
              <span className="visually-hidden">Posten</span>
            </th>
            <th scope="col" className="num">
              Abrechnung
            </th>
            <th scope="col" className="num">
              laut Beleg
            </th>
          </tr>
        </thead>
        <tbody>
          <Zeile name="Aufwand des Zeitraums" wert={formatEuro(abrechnung.aufwand)} />
          <Zeile name="Vorauszahlungen" wert={formatEuro(zahlt)} />
          <Zeile name="Saldo laut Beleg" wert={abrechnung.saldo === null ? "nennt der Beleg nicht" : formatEuro(abrechnung.saldo)} />
          <tr className="summen-gesamt">
            {/* Was der Beleg trägt: Aufwand minus Zahlungen, negativ als Guthaben. Dagegen steht der eingetragene Betrag. */}
            <th scope="row">Betrag (Aufwand − Zahlungen)</th>
            <td className="num">{formatEuro(abrechnung.betrag)}</td>
            <td className="num">
              <input
                className="zeilen-feld num summen-feld"
                inputMode="decimal"
                autoComplete="off"
                data-fund="gesamt"
                aria-label={`Betrag laut Abrechnung${foreign ? ` in ${f.currencyCode}` : " in Euro"}`}
                value={gesamt}
                placeholder="–"
                readOnly={readOnly}
                aria-invalid={fehler ? true : undefined}
                aria-describedby={fehler ? "beleg-abrechnung-fehler" : undefined}
                onChange={(e) => {
                  setGesamt(e.target.value);
                  setDirty(true);
                }}
              />
            </td>
          </tr>
        </tbody>
      </table>
      {fehler && (
        <p id="beleg-abrechnung-fehler" className="field-error">
          {fehler}
        </p>
      )}
    </div>
  );
}

/**
 * Die Summenzeile einer Abrechnung: Die Positionen sind die Kosten des Zeitraums, und die Zahl daneben nennt der Beleg. Der
 * Betrag steht darunter in seinem eigenen Block — hier wäre es die Kostensumme und damit der Handeingriff aus #3005.
 */
export function KostenZeile({ f }: { f: DocumentFormState }) {
  const { abrechnung, kostenGross } = f;
  if (!abrechnung) return null;
  return (
    <tr className="summen-gesamt">
      <th scope="row">Kosten des Zeitraums</th>
      <td className="num">{kostenGross === null ? "–" : formatEuro(kostenGross)}</td>
      <td className="num">{formatEuro(abrechnung.kostensumme)}</td>
    </tr>
  );
}

/** Ein Kasten der Proben: grün, rot oder neutral, solange noch nichts zu vergleichen ist */
const KASTEN: Record<ProbeStand, { klasse: string; zeichen: IconName }> = {
  stimmt: { klasse: "banner banner-ok", zeichen: "check" },
  "weicht ab": { klasse: "banner", zeichen: "alert" },
  offen: { klasse: "banner banner-info", zeichen: "info" },
};

type Proben = { kosten: ProbeStand; betrag: ProbeStand };

/** Die Abrechnung, wie das Formular sie trägt */
type Abrechnung = NonNullable<DocumentFormState["abrechnung"]>;

/** Der Satz der Kostenprobe: grün nennt die Gegenprobe, sonst beide Zahlen; ohne Bearbeitung nennt er den Beleg. */
function kostenSatzText(proben: Proben, kostenGross: number | null, abrechnung: Abrechnung, readOnly: boolean): string {
  const positionen = kostenGross === null ? "" : formatEuro(kostenGross);
  if (proben.kosten !== "stimmt") {
    return `Die Positionen ergeben ${positionen}, die Kosten des Zeitraums ${formatEuro(abrechnung.kostensumme)}.`;
  }
  return readOnly ? `Der Beleg nennt ${formatEuro(abrechnung.kostensumme)} Kosten.` : `Die Positionen ergeben ${positionen} wie der Beleg.`;
}

/** Der Satz der Betragsprobe: der grüne nennt den Saldo, der rote beide Zahlen, „offen“ die Differenz. */
function betragSatzText(proben: Proben, gesamt: string, abrechnung: Abrechnung, saldoSoll: number | null): string {
  const eingetragenCents = parseEuro(gesamt);
  const eingetragen = eingetragenCents === null ? "" : formatEuro(eingetragenCents);
  const saldo = saldoSoll === null ? "" : formatEuro(saldoSoll);
  if (proben.betrag === "stimmt") {
    return `Der Betrag ist der Saldo von ${saldo}.`;
  }
  if (proben.betrag === "weicht ab") {
    return `Der Betrag ist ${eingetragen}, der Saldo laut Abrechnung ${saldo}.`;
  }
  if (abrechnung.saldo === null) {
    return `Der Beleg nennt keinen Saldo; die Differenz beträgt ${formatEuro(Math.abs(abrechnung.betrag))}.`;
  }
  return `Der Saldo laut Abrechnung ist ${saldo}.`;
}

/**
 * Die zwei Proben als Meldung: die Positionen gegen die Kosten des Zeitraums, der Betrag gegen den Saldo. Getrennt, weil
 * „zu viel verteilt“ allein offenließ, wogegen geprüft wurde — und weil der Betrag nicht auf die Kostensumme gehört.
 * Farbe und Satz folgen dem Stand aus `abrechnungProben`, demselben, den der Live-Status ansagt. Der ausführliche Satz der
 * Feldprüfung ersetzt nur den knappen, sobald sie ihn zeigt: Vorher hing der Kasten allein an ihr, stand deshalb vor dem
 * ersten Druck grün und nannte im grünen Satz die Kostensumme statt der Summe der Positionen (Befund B2).
 */
export function AbrechnungProben({ f }: { f: DocumentFormState }) {
  const { abrechnung, error, readOnly, kostenGross, gesamt, saldoSoll } = f;
  const proben = abrechnungProben(f);
  if (!abrechnung || !proben) return null;
  // In den Zweigen „stimmt“ und „weicht ab“ stehen die Zahlen; „offen“ heißt gerade, dass eine davon fehlt
  const kostenSatz = kostenSatzText(proben, kostenGross, abrechnung, readOnly);
  const betragSatz = betragSatzText(proben, gesamt, abrechnung, saldoSoll);
  const satz = (ausFeld: string | undefined, knapp: string) => (ausFeld ? `${ausFeld} Beim Buchen hält Haben hier an.` : knapp);
  return (
    <>
      {proben.kosten === "offen" ? null : (
        <div
          id="beleg-rest"
          className={KASTEN[proben.kosten].klasse}
          // Der Fehler der Kostenprobe liegt an keiner einzelnen Eingabe; der Kasten selbst ist das Fokusziel (#3212)
          tabIndex={error("rest") ? -1 : undefined}
          aria-invalid={error("rest") ? true : undefined}
        >
          <Icon name={KASTEN[proben.kosten].zeichen} size={16} />
          <span>
            <strong>Kosten des Zeitraums</strong>
            <br />
            {satz(error("rest"), kostenSatz)}
          </span>
        </div>
      )}
      <div id="beleg-abrechnung" className={KASTEN[proben.betrag].klasse}>
        <Icon name={KASTEN[proben.betrag].zeichen} size={16} />
        <span>
          <strong>Betrag laut Abrechnung</strong>
          <br />
          {satz(error("abrechnung"), betragSatz)}
        </span>
      </div>
    </>
  );
}
