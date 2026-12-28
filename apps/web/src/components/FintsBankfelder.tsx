import { useState } from "react";
import { FINTS_BANKEN, sucheFintsBank } from "../lib/fints-banken.ts";
import type { getBankOverview } from "../server/functions/bank.ts";
import { Combobox } from "./Combobox.tsx";
import { Field } from "./Field.tsx";
import { NewTabLink } from "./NewTabLink.tsx";

export const FINTS_ANLEITUNG = "https://github.com/Speicherstadt/haben/blob/main/docs/installation-anbindungen.md#kontoabruf-über-fints";

export type Fints = Awaited<ReturnType<typeof getBankOverview>>["fints"];
export type Verbindung = Fints["connections"][number];

/** Vorgaben für „Zugang ändern“ gelten nur für das bisherige Ziel. */
export function useFintsZugang(vorlage: Verbindung | null) {
  const [bank, setBank] = useState({ blz: vorlage?.bankCode ?? "", url: vorlage?.url ?? "" });
  const [zugang, setZugang] = useState({ benutzer: vorlage?.login ?? "", kundenId: vorlage?.customerId ?? "", pin: "", geleert: false });

  function eintragen(feld: "benutzer" | "kundenId" | "pin", wert: string) {
    setZugang((alt) => ({ ...alt, [feld]: wert, geleert: false }));
  }

  function zielAendern(ziel: typeof bank) {
    if (bank.blz === ziel.blz && bank.url === ziel.url) return;
    setBank(ziel);
    // Beim Tippen einer neuen Adresse den Hinweis bis zur ersten neuen Eingabe stehen lassen.
    setZugang(({ benutzer, kundenId, pin, geleert }) => ({
      benutzer: "",
      kundenId: "",
      pin: "",
      geleert: geleert || Boolean(benutzer || kundenId || pin),
    }));
  }

  return { bank, zielAendern, zugang, eintragen };
}

interface Bank {
  blz: string;
  url: string;
}

/** Nur die Auswahl setzt beide Felder. Bei manuellen Änderungen darf kein fremder Bankname stehen bleiben. */
export function FintsBankfelder({
  bank,
  zugangGeleert,
  onChange,
  fehler,
  busy,
}: {
  bank: Bank;
  zugangGeleert: boolean;
  onChange: (bank: Bank) => void;
  fehler: (feld: "blz" | "url") => string | undefined;
  busy: boolean;
}) {
  const [suche, setSuche] = useState<string | null>(null);
  const gewaehlt = FINTS_BANKEN.find((b) => b.blz === bank.blz && b.url === bank.url);

  return (
    <>
      <Field
        label="Bank (optional)"
        announceHint
        hint={
          zugangGeleert
            ? "Bankleitzahl oder Adresse geändert. Gib deine Zugangsdaten erneut ein."
            : gewaehlt
              ? "Bankleitzahl und Adresse sind eingetragen. Du kannst beide ändern."
              : "Die Suche bleibt im Browser. Fehlt deine Bank, trage die Daten unten ein."
        }
      >
        {(control) => (
          <Combobox
            {...control}
            autoFocus
            disabled={busy}
            placeholder="Name, BLZ oder deutsche IBAN"
            value={suche ?? gewaehlt?.name ?? ""}
            onInput={setSuche}
            onBlur={() => setSuche(null)}
            search={() => sucheFintsBank(suche ?? "")}
            describe={(b) => ({
              key: b.blz,
              label: b.name,
              meta: b.kontoBlz ? `FinTS-BLZ ${b.blz} · IBAN-BLZ ${b.kontoBlz}` : `BLZ ${b.blz}`,
              selected: b === gewaehlt,
            })}
            noHits="Keine Bank gefunden. Prüfe die Eingabe oder trage die Daten von Hand ein."
            onPick={({ blz, url }) => {
              setSuche(null);
              onChange({ blz, url });
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") event.preventDefault();
            }}
          />
        )}
      </Field>
      <Field label="Bankleitzahl" error={fehler("blz")} hint="Acht Ziffern, meist die Stellen 5 bis 12 der deutschen IBAN.">
        {(control) => (
          <input
            {...control}
            value={bank.blz}
            onChange={(e) => onChange({ blz: e.target.value, url: gewaehlt ? "" : bank.url })}
            inputMode="numeric"
            required
          />
        )}
      </Field>
      <FintsAdresse url={bank.url} fehler={fehler("url")} onChange={(url) => onChange({ ...bank, url })} />
    </>
  );
}

/** Auch lange Pfade sollen auf dem Handy vollständig zu sehen sein. */
function FintsAdresse({ url, fehler, onChange }: { url: string; fehler: string | undefined; onChange: (url: string) => void }) {
  return (
    <Field
      label="FinTS-Adresse der Bank"
      error={fehler}
      hint={
        <>
          Prüfe die Adresse anhand der FinTS-Angaben deiner Bank. Dorthin sendet Haben Anmeldename und PIN.{" "}
          <NewTabLink href={FINTS_ANLEITUNG}>Anleitung</NewTabLink>
        </>
      }
    >
      {(control) => (
        <textarea
          {...control}
          rows={2}
          inputMode="url"
          autoComplete="off"
          style={{ fieldSizing: "content", minHeight: "var(--control-h)" }}
          value={url}
          onChange={(e) => onChange(e.target.value)}
          placeholder="https://"
          required
          spellCheck={false}
        />
      )}
    </Field>
  );
}
