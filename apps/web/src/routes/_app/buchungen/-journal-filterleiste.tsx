import { getRouteApi, useNavigate } from "@tanstack/react-router";
import { useMemo } from "react";
import { Field } from "../../../components/Field.tsx";
import { herkunftOptionen } from "../../../components/Ledger.tsx";
import { FilterLeiste, FilterSuche, textfilterWechsel, useTextInAdresse, zaehlerText } from "../../../components/ListenFilter.tsx";
import { JOURNAL_SOURCE, type JournalSource } from "../../../lib/journal-herkunft.ts";
import { journalPasst, KONTO_STELLEN } from "./-journal-filter.ts";
import type { Entry } from "./-journal-tabelle.tsx";

/* Filter über dem Journal, in eigener Datei: Ein `typeof` in der Route hielte ihn im Startcode (docs/entwicklung.md, Code beim Start) */

const route = getRouteApi("/_app/buchungen/");

type JournalFilterStand = ReturnType<typeof useJournalFilter>;

/** Herkunft, Konto und Suchtext aus der Adresse; Konto und Text schreibt das Feld nach einer Pause hinein */
export function useJournalFilter(entries: Entry[]) {
  const { herkunft, konto, suche } = route.useSearch();
  const navigate = useNavigate({ from: "/buchungen/" });
  const setzeText = (feld: "suche" | "konto", wert: string | undefined) =>
    void navigate({ search: (s) => ({ ...s, [feld]: wert }), replace: true, resetScroll: false, state: textfilterWechsel });
  const [query, setQuery] = useTextInAdresse(suche, (wert) => setzeText("suche", wert));
  const [account, setAccount] = useTextInAdresse(konto, (wert) => setzeText("konto", wert), "konto");
  const setHerkunft = (wert: JournalSource | undefined) => void navigate({ search: (s) => ({ ...s, herkunft: wert }) });
  const gefiltert = useMemo(() => {
    const acc = account.trim();
    return entries.filter(
      (e) =>
        (!herkunft || e.sourceType === herkunft) &&
        (!acc || e.lines.some((l) => l.account.startsWith(acc))) &&
        journalPasst(
          e.description,
          e.lines.map((l) => l.name),
          query,
        ),
    );
  }, [entries, herkunft, account, query]);
  const counts: Record<string, number> = {};
  for (const e of entries) counts[e.sourceType] = (counts[e.sourceType] ?? 0) + 1;
  const zuruecksetzen = () => {
    setQuery("");
    setAccount("");
  };
  return { query, setQuery, account, setAccount, herkunft, setHerkunft, counts, gefiltert, zuruecksetzen };
}

/** Suche, Herkunft (Auswahl: bis zu 15 Werte, nur die des Monats) und Kontonummer, rechts die Zahl der Buchungen */
export function JournalFilter({ filter, gesamt }: { filter: JournalFilterStand; gesamt: number }) {
  const { query, setQuery, account, setAccount, herkunft, setHerkunft, counts, gefiltert } = filter;
  return (
    <FilterLeiste label="Buchungen filtern" zaehler={zaehlerText(gefiltert.length, gesamt, ["Buchung", "Buchungen"])}>
      <FilterSuche label="Buchungen durchsuchen" placeholder="Suchen: Text oder Kontoname" value={query} onChange={setQuery} />
      <Field label="Herkunft" hideLabel>
        {(control) => (
          <select {...control} value={herkunft ?? ""} onChange={(e) => setHerkunft((e.target.value || undefined) as JournalSource | undefined)}>
            <option value="">Alle Herkünfte</option>
            {herkunftOptionen(counts, herkunft).map((s) => (
              <option key={s} value={s}>
                {`${JOURNAL_SOURCE[s]} · ${counts[s] ?? 0}`}
              </option>
            ))}
          </select>
        )}
      </Field>
      <Field label="Kontonummer" hideLabel className="filter-konto">
        {(control) => (
          <input
            {...control}
            value={account}
            onChange={(e) => setAccount(e.target.value.replace(/\D/g, "").slice(0, KONTO_STELLEN))}
            maxLength={KONTO_STELLEN}
            inputMode="numeric"
            placeholder="Kontonummer"
          />
        )}
      </Field>
    </FilterLeiste>
  );
}
