import { direktKostenstelleWaehlbar, formatDecimal, NOTIZ_MAX_ZEICHEN, kontaktMitEmpfaenger } from "@haben/core";
import { DarlehenFelder, type DarlehenOptionen } from "../../components/DarlehenFelder.tsx";
import { Field } from "../../components/Field.tsx";
import { KategorieFelder, type KategorieOptionen } from "../../components/KategorieFelder.tsx";
import { SteuerFelder, type SteuerOptionen } from "../../components/SteuerFelder.tsx";
import { mitNummer } from "../../lib/konto-nummer.ts";
import { DARLEHEN_OPTION, type Data, KATEGORIE_OPTION, STEUER_OPTION, itemLabel } from "./-bank-daten.ts";
import { direktkonto, type SplitRow, type SplitTarget } from "./-bank-aufteilen.tsx";
import { type Direktkonto, DirektkontoWahl } from "./-bank-eigenes-konto.tsx";
import { BankKostenstellenWahl, darlehenVorgabe, type BankKostenwahl } from "./-bank-kostenstellen.tsx";

export const signed = (cents: number) => `${cents < 0 ? "-" : ""}${formatDecimal(Math.abs(cents))}`;

export function SplitTargetField({
  index,
  target,
  candidates,
  directKinds,
  amount,
  error,
  onChange,
}: {
  index: number;
  target: string;
  candidates: SplitTarget[];
  directKinds: Data["directKinds"];
  /** Betrag des Teils, sonst des Umsatzes: Sein Vorzeichen entscheidet bei „Privat“ über Entnahme oder Einlage */
  amount: number;
  error: string | undefined;
  onChange: (value: string, item?: SplitTarget) => void;
}) {
  return (
    <Field label={`Teil ${index + 1}`} error={error}>
      {(control) => (
        <select
          {...control}
          value={target}
          onChange={(event) => {
            const value = event.target.value;
            onChange(
              value,
              candidates.find((candidate) => `${candidate.type}:${candidate.id}` === value),
            );
          }}
        >
          <option value="">Bitte wählen</option>
          <optgroup label="Rechnungen, Belege und Voranmeldungen">
            {candidates.map((candidate) => (
              <option key={`${candidate.type}:${candidate.id}`} value={`${candidate.type}:${candidate.id}`}>
                {itemLabel(candidate)} · {kontaktMitEmpfaenger(candidate.partyName, candidate.empfaenger)} · offen {signed(candidate.open)} €
              </option>
            ))}
          </optgroup>
          {/* Die Aufladung bleibt eine Einzelbuchung und ist kein Teil einer Aufteilung (#1356). */}
          <optgroup label="Direkt buchen">
            {directKinds.map((kind) => (
              <option key={kind.value} value={kind.value}>
                {mitNummer(kind.name, amount > 0 ? kind.konten.eingang : kind.konten.ausgang)}
              </option>
            ))}
            {[KATEGORIE_OPTION, STEUER_OPTION, DARLEHEN_OPTION].map((kind) => (
              <option key={kind.value} value={kind.value}>
                {kind.label}
              </option>
            ))}
          </optgroup>
        </select>
      )}
    </Field>
  );
}

/** Notiz zu einem Teil ohne Rechnung oder Beleg (#2438); über die ganze Breite der Zeile */
export function TeilNotiz({ row, index, update }: { row: SplitRow; index: number; update: (patch: Partial<SplitRow>) => void }) {
  if (!row.target || row.target.includes(":")) return null;
  return (
    <div style={{ gridColumn: "1 / -1" }}>
      <Field label="Notiz (optional)">
        {(control) => (
          <input
            {...control}
            aria-label={`Notiz (optional) für Teil ${index + 1}`}
            maxLength={NOTIZ_MAX_ZEICHEN}
            value={row.note ?? ""}
            onChange={(e) => update({ note: e.target.value })}
          />
        )}
      </Field>
    </div>
  );
}

/** Vorbelegung einer Zeile: beim Darlehen die des Darlehens, bei Privatem keine (#4523), sonst die des Kontos */
export function vorgabeZu(row: SplitRow, kostenstellen: Data["kostenstellen"], darlehen: DarlehenOptionen, kostenVorgabe: BankKostenwahl) {
  if (row.target === "darlehen") return darlehenVorgabe(kostenstellen, darlehen.loans, row.darlehen.loanId);
  return row.target === "privat" ? {} : kostenVorgabe;
}

/** Weitere Angaben eines Teils je nach Ziel: Steuerart und Jahr, Darlehen oder Kategorie; über die ganze Breite der Zeile */
export function ZielFelder({
  row,
  amount,
  optionen,
  buchungstag,
  error,
  update,
}: {
  row: SplitRow;
  /** Betrag des Teils, sonst des Umsatzes */
  amount: number;
  optionen: {
    steuer: SteuerOptionen;
    darlehen: DarlehenOptionen;
    kategorie: KategorieOptionen;
    kostenstellen: Data["kostenstellen"];
    kostenVorgabe: BankKostenwahl;
    konten: Pick<Direktkonto, "accounts" | "rechtsform">;
  };
  buchungstag: string;
  error: (feld: string) => string | undefined;
  update: (patch: Partial<SplitRow>) => void;
}) {
  const vorgabe = vorgabeZu(row, optionen.kostenstellen, optionen.darlehen, optionen.kostenVorgabe);
  if (row.target === "steuer")
    return (
      <div style={{ gridColumn: "1 / -1" }}>
        <SteuerFelder
          options={optionen.steuer}
          value={row.steuer}
          onChange={(steuer) => update({ steuer })}
          jahrFehler={error("jahr")}
          zahlung={{ amount, bookingDate: buchungstag }}
        />
      </div>
    );
  if (row.target === "darlehen")
    return (
      <>
        <div style={{ gridColumn: "1 / -1" }}>
          <DarlehenFelder options={optionen.darlehen} value={row.darlehen} onChange={(darlehen) => update({ darlehen })} />
        </div>
        {row.darlehen.loanId && (
          <BankKostenstellenWahl
            key={row.darlehen.loanId}
            kostenstellen={optionen.kostenstellen}
            vorgabe={vorgabe}
            wert={row.kostenwahl ?? {}}
            onChange={(kostenwahl) => update({ kostenwahl })}
          />
        )}
      </>
    );
  return (
    <>
      {row.target === "kategorie" && (
        <div style={{ gridColumn: "1 / -1" }}>
          <KategorieFelder
            options={optionen.kategorie}
            value={row.kategorie}
            amount={amount}
            buchungstag={buchungstag}
            befreiungFehler={error("befreiung")}
            leistungsdatumFehler={error("leistungstag")}
            hilfsumsatzFehler={error("hilfsumsatz")}
            vollzahlungFehler={error("vollzahlung")}
            onChange={(kategorie) => update({ kategorie })}
          />
        </div>
      )}
      <DirektkontoWahl konto={direktkonto(row, amount, optionen.konten)} onChange={(ownAccountId) => update({ ownAccountId })} />
      {direktKostenstelleWaehlbar(row.target) && (
        <BankKostenstellenWahl
          kostenstellen={optionen.kostenstellen}
          vorgabe={vorgabe}
          wert={row.kostenwahl ?? {}}
          onChange={(kostenwahl) => update({ kostenwahl })}
        />
      )}
    </>
  );
}
