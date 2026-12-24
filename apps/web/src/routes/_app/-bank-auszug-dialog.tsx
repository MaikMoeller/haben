import { auszugSaldenPruefung, type Cents, formatDecimal, formatEuro, parseEuro } from "@haben/core";
import { useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { type FormEvent, useEffect, useState } from "react";
import { DatumFeld } from "../../components/DatumFeld.tsx";
import { Field } from "../../components/Field.tsx";
import { FilePicker } from "../../components/FilePicker.tsx";
import { FormDialog } from "../../components/FormDialog.tsx";
import { errorMessage } from "../../lib/format.ts";
import { saldenHinweise, vorgaengerEnde } from "../../lib/kontoauszug.ts";
import { useSubmitCheck } from "../../lib/use-submit-check.ts";
import { auszugAendernFn, auszugAnlegenFn, getAuszugKandidaten } from "../../server/functions/bank-auszuege.ts";
import { type Kandidat, UmsatzAuswahl } from "./-bank-auszug-auswahl.tsx";
import type { AuszugZeile } from "./-bank-auszug-liste.tsx";

/* Dialog „Auszug hochladen“ und „Auszug bearbeiten“ (#2546): Datei, Zeitraum, Salden und die Umsätze darauf */

/** Umsätze, die zum Zeitraum passen; null, solange er fehlt oder geladen wird */
function useKandidaten(accountId: string, von: string, bis: string, statementId: string | null) {
  const laden = useServerFn(getAuszugKandidaten);
  const [stand, setStand] = useState<{ schluessel: string; kandidaten: Kandidat[] } | null>(null);
  const [fehler, setFehler] = useState<string | null>(null);
  const schluessel = von && bis && von <= bis ? `${von}/${bis}` : "";
  useEffect(() => {
    if (!schluessel) return;
    // let: die Antwort eines überholten Zeitraums zählt nicht
    let aktuell = true;
    setFehler(null);
    laden({ data: { accountId, von, bis, statementId } }).then(
      (kandidaten) => aktuell && setStand({ schluessel, kandidaten }),
      (error) => aktuell && setFehler(errorMessage(error)),
    );
    return () => {
      aktuell = false;
    };
  }, [laden, accountId, von, bis, statementId, schluessel]);
  const kandidaten = schluessel && stand?.schluessel === schluessel ? stand.kandidaten : null;
  return { kandidaten, fehler, laedt: schluessel !== "" && !kandidaten && !fehler };
}

const saldoText = (cent: number | null) => (cent === null ? "" : formatDecimal(cent));

/** Leer ist erlaubt (null); sonst ein Betrag oder `undefined` */
function saldo(text: string): Cents | null | undefined {
  return text.trim() === "" ? null : (parseEuro(text) ?? undefined);
}

export function AuszugDialog({
  konto,
  auszug,
  auszuege,
  onClose,
}: {
  konto: { id: string; name: string };
  auszug: AuszugZeile | null;
  auszuege: AuszugZeile[];
  onClose: () => void;
}) {
  const router = useRouter();
  const anlegen = useServerFn(auszugAnlegenFn);
  const aendern = useServerFn(auszugAendernFn);
  const [von, setVon] = useState(auszug?.periodFrom ?? "");
  const [bis, setBis] = useState(auszug?.periodTo ?? "");
  const [anfang, setAnfang] = useState(saldoText(auszug?.openingBalance ?? null));
  const [ende, setEnde] = useState(saldoText(auszug?.closingBalance ?? null));
  // Nur was die Person selbst an- oder abgewählt hat; sonst gilt die Vorauswahl bzw. der gespeicherte Stand
  const [wahl, setWahl] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [fehler, setFehler] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [mitDatei, setMitDatei] = useState(false);
  const { kandidaten, fehler: ladeFehler, laedt } = useKandidaten(konto.id, von, bis, auszug?.id ?? null);
  const gewaehlt = (k: Kandidat) => wahl.get(k.id) ?? (auszug ? auszug.transactionIds.includes(k.id) : k.vorgewaehlt);
  const ausgewaehlt = (kandidaten ?? []).filter(gewaehlt);
  const [anfangCent, endeCent] = [saldo(anfang), saldo(ende)];
  const hinweise = kandidaten
    ? saldenHinweise(
        auszugSaldenPruefung({
          anfang: anfangCent ?? null,
          ende: endeCent ?? null,
          betraege: ausgewaehlt.map((k) => k.amount),
          vorgaengerEnde: vorgaengerEnde(auszuege, { id: auszug?.id ?? null, periodFrom: von }),
        }),
      )
    : [];
  const betragFehler = (cent: Cents | null | undefined) => (cent === undefined ? "Gib einen Betrag an, etwa 1.234,56." : null);
  // Fehlende und unlesbare Daten melden die Datumsfelder selbst (`feldregeln`); sonst gälte still der zuletzt lesbare Zeitraum
  const pruefung = useSubmitCheck(
    {
      datei: auszug || mitDatei ? null : "Wähle die Datei des Kontoauszugs.",
      bis: von && bis && von > bis ? "Das Ende liegt vor dem Beginn." : null,
      anfang: betragFehler(anfangCent),
      ende: betragFehler(endeCent),
    },
    { feldregeln: true },
  );

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const datei = form.get("datei");
    if (!pruefung.check() || anfangCent === undefined || endeCent === undefined) return;
    if (!kandidaten) return setFehler("Die Umsätze werden noch geladen.");
    const angaben = {
      periodFrom: von,
      periodTo: bis,
      number: String(form.get("nummer")),
      openingBalance: anfangCent,
      closingBalance: endeCent,
      transactionIds: ausgewaehlt.map((k) => k.id),
    };
    setBusy(true);
    setFehler(null);
    try {
      if (auszug) await aendern({ data: { id: auszug.id, ...angaben } });
      else {
        const upload = new FormData();
        upload.set("file", datei as File);
        upload.set("angaben", JSON.stringify({ bankAccountId: konto.id, ...angaben }));
        await anlegen({ data: upload });
      }
      onClose();
      await router.invalidate();
    } catch (error) {
      setFehler(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <FormDialog open title={auszug ? "Auszug bearbeiten" : `Auszug hochladen: ${konto.name}`} onClose={onClose}>
      <form ref={pruefung.form} noValidate onSubmit={(e) => void onSubmit(e)} aria-label={auszug ? "Auszug bearbeiten" : "Auszug hochladen"}>
        {!auszug && (
          <Field label="Datei" hint="PDF, JPG oder PNG, höchstens 20 MB. Haben liest nichts daraus." error={pruefung.error("datei")}>
            {(control) => (
              <FilePicker {...control} name="datei" accept="application/pdf,image/jpeg,image/png" onChange={(e) => setMitDatei(!!e.target.files?.[0]?.size)} />
            )}
          </Field>
        )}
        <div className="form-row cols-2">
          <Field label="Zeitraum von">{(control) => <DatumFeld {...control} value={von} onChange={setVon} required />}</Field>
          <Field label="Zeitraum bis" error={pruefung.error("bis")}>
            {(control) => <DatumFeld {...control} value={bis} onChange={setBis} required />}
          </Field>
        </div>
        <Field label="Auszugsnummer" hint="Wie auf dem Auszug, etwa 3/2026. Freiwillig.">
          {(control) => <input {...control} name="nummer" type="text" autoComplete="off" maxLength={100} defaultValue={auszug?.number} />}
        </Field>
        <div className="form-row cols-2">
          <Field label="Anfangssaldo (€)" error={pruefung.error("anfang")}>
            {(control) => <input {...control} type="text" inputMode="decimal" autoComplete="off" value={anfang} onChange={(e) => setAnfang(e.target.value)} />}
          </Field>
          <Field label="Endsaldo (€)" error={pruefung.error("ende")}>
            {(control) => <input {...control} type="text" inputMode="decimal" autoComplete="off" value={ende} onChange={(e) => setEnde(e.target.value)} />}
          </Field>
        </div>
        <UmsatzAuswahl kandidaten={kandidaten} laedt={laedt} gewaehlt={gewaehlt} onWahl={(id, an) => setWahl((alt) => new Map(alt).set(id, an))} />
        <div role="status" className="small">
          {kandidaten &&
            `${ausgewaehlt.length} ${ausgewaehlt.length === 1 ? "Umsatz" : "Umsätze"} gewählt, Summe ${formatEuro(ausgewaehlt.reduce((summe, k) => summe + k.amount, 0))}. `}
          {hinweise.length > 0 && <div className="banner banner-warn">{hinweise.join(" ")}</div>}
        </div>
        {(fehler ?? ladeFehler) && (
          <div className="banner banner-danger" role="alert">
            {fehler ?? ladeFehler}
          </div>
        )}
        <div className="actions">
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            Abbrechen
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? "Speichere …" : "Als Entwurf speichern"}
          </button>
        </div>
      </form>
    </FormDialog>
  );
}
