import { compactIban, gruppierteIban, type KontaktBankverbindung, MAX_KONTAKT_BANKVERBINDUNGEN } from "@haben/core";
import { useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { useAction } from "../lib/use-action.ts";
import { useFokusNachSperre } from "../lib/use-fokus-nach-sperre.ts";
import { useSubmitCheck } from "../lib/use-submit-check.ts";
import { saveBankverbindungen } from "../server/functions/contacts.ts";
import { bankFehler, bankWerte, BankverbindungFelder, type BankWerte } from "./BankverbindungFelder.tsx";
import { ConfirmDialog } from "./ConfirmDialog.tsx";
import { NoticeBanner } from "./NoticeBanner.tsx";
import { Badge } from "./Status.tsx";

type Props = {
  contact: { id: string; name: string; version: number };
  bankverbindungen: readonly KontaktBankverbindung[];
  /** IBANs, an die schon eine Überweisung aus Haben ging: nur zu deaktivieren */
  ibansMitUeberweisung: readonly string[];
};

const nameVon = (b: KontaktBankverbindung) => b.bezeichnung || gruppierteIban(b.iban);

/**
 * Bankverbindungen eines Kontakts (#915): mehrere, genau eine der aktiven bevorzugt. An sie überweist Haben, als bekannt
 * gelten im Bankabgleich und beim Prüfen der E-Rechnung alle aktiven. Jede Änderung speichert die ganze Liste und erhöht die
 * Version des Kontakts.
 */
export function KontaktBankverbindungenCard({ contact, bankverbindungen, ibansMitUeberweisung }: Props) {
  const router = useRouter();
  const save = useServerFn(saveBankverbindungen);
  const { busy, notice, run } = useAction();
  /** null: Formular zu; "neu" oder die IBAN, die gerade bearbeitet wird */
  const [offen, setOffen] = useState<string | null>(null);
  const [loeschen, setLoeschen] = useState<KontaktBankverbindung | null>(null);
  // Fokus nach dem Schließen des Formulars und nach dem Löschen (WCAG 2.4.3): zurück auf „Ändern“ der Zeile, sonst auf „hinzufügen“
  const fokusNach = useRef<string | null>(null);
  const hinzufuegen = useRef<HTMLButtonElement>(null);
  const ueberschrift = useRef<HTMLHeadingElement>(null);
  const aendern = useRef(new Map<string, HTMLButtonElement | null>());
  useFokusNachSperre(busy);
  useEffect(() => {
    const ziel = fokusNach.current;
    if (ziel === null || offen !== null || busy) return;
    fokusNach.current = null;
    (aendern.current.get(ziel) ?? hinzufuegen.current ?? ueberschrift.current)?.focus();
  });

  function speichern(liste: KontaktBankverbindung[], meldung: string, fokus?: string) {
    void run(async () => {
      await save({ data: { id: contact.id, version: contact.version, bankverbindungen: liste } });
      if (fokus !== undefined) fokusNach.current = fokus;
      setOffen(null);
      // sync: erst die neue Liste, dann gibt busy die Knöpfe frei und der Fokus wandert
      await router.invalidate({ sync: true });
    }, meldung);
  }

  const weitereAktive = bankverbindungen.filter((b) => b.aktiv && !b.bevorzugt).length;
  const bearbeitet = bankverbindungen.find((b) => b.iban === offen) ?? null;

  function uebernehmen(werte: BankWerte, bevorzugt: boolean) {
    const eintrag: KontaktBankverbindung = { ...werte, iban: compactIban(werte.iban), bevorzugt, aktiv: bearbeitet?.aktiv ?? true, ausZahlung: false };
    const andere = bankverbindungen.map((b) => (bevorzugt ? { ...b, bevorzugt: false } : b));
    const liste = bearbeitet ? andere.map((b) => (b.iban === bearbeitet.iban ? eintrag : b)) : [...andere, eintrag];
    speichern(liste, bearbeitet ? "Bankverbindung gespeichert." : "Bankverbindung hinzugefügt.", eintrag.iban);
  }

  function umschalten(b: KontaktBankverbindung) {
    // Ist keine andere aktiv, wird die eingeschaltete die bevorzugte: Eine davon ist es immer
    const bevorzugt = !b.aktiv && !bankverbindungen.some((andere) => andere.bevorzugt);
    speichern(
      bankverbindungen.map((x) => (x.iban === b.iban ? { ...x, aktiv: !b.aktiv, bevorzugt } : x)),
      `${nameVon(b)} ${b.aktiv ? "deaktiviert" : "aktiviert"}.`,
    );
  }

  return (
    <section className="card stack" aria-labelledby="bankverbindungen-heading">
      <h2 id="bankverbindungen-heading" ref={ueberschrift} tabIndex={-1}>
        Bankverbindungen
      </h2>
      <p className="small muted" style={{ margin: 0 }}>
        Überweisungen aus Haben gehen an die bevorzugte, E-Rechnungen mit einer anderen aktiven IBAN an diese. Am Beleg kannst du jede wählen. Im Bankabgleich
        gelten alle aktiven als bekannt. Neue IBANs kommen nie von selbst dazu, außer die erste bei einem Zahlungseingang.
      </p>
      {bankverbindungen.length > 1 && (
        <p className="small muted" style={{ margin: 0 }}>
          Zum Wechseln setz bei einer anderen den Haken „Bevorzugt“. Löschen geht, solange keine Überweisung aus Haben dorthin ging.
        </p>
      )}
      <NoticeBanner notice={notice} />
      <LoeschFrage
        bankverbindung={loeschen}
        onClose={() => setLoeschen(null)}
        onConfirm={(b) =>
          speichern(
            bankverbindungen.filter((x) => x.iban !== b.iban),
            `Bankverbindung ${nameVon(b)} gelöscht.`,
            "neu",
          )
        }
      />
      {bankverbindungen.map((b) => (
        <BankverbindungZeile
          key={b.iban}
          bankverbindung={b}
          gesperrt={busy || offen !== null}
          // Die bevorzugte weicht erst, wenn eine andere bevorzugt ist: Haben soll nicht raten, wohin das Geld dann geht
          wegbar={!b.bevorzugt || weitereAktive === 0}
          loeschbar={!ibansMitUeberweisung.includes(compactIban(b.iban))}
          aendernRef={(el) => void aendern.current.set(b.iban, el)}
          onAendern={() => setOffen(b.iban)}
          onUmschalten={() => umschalten(b)}
          onLoeschen={() => setLoeschen(b)}
        />
      ))}
      {bankverbindungen.length === 0 && offen === null && (
        <p className="small muted" style={{ margin: 0 }}>
          Noch keine Bankverbindung.
        </p>
      )}
      {offen !== null && (
        <BankverbindungFormular
          key={offen}
          bankverbindung={bearbeitet}
          kontaktName={contact.name}
          // Die einzige aktive ist es immer; die bevorzugte bleibt es, bis eine andere sie ablöst
          rangFest={bearbeitet ? bearbeitet.bevorzugt || !bearbeitet.aktiv : !bankverbindungen.some((b) => b.bevorzugt)}
          andere={bankverbindungen.filter((b) => b !== bearbeitet).map((b) => b.iban)}
          busy={busy}
          onSave={uebernehmen}
          onAbbrechen={() => {
            fokusNach.current = offen;
            setOffen(null);
          }}
        />
      )}
      {offen === null &&
        (bankverbindungen.length >= MAX_KONTAKT_BANKVERBINDUNGEN ? (
          <p className="small muted" style={{ margin: 0 }}>
            Höchstens {MAX_KONTAKT_BANKVERBINDUNGEN} Bankverbindungen.
          </p>
        ) : (
          <div className="actions">
            <button type="button" className="btn" ref={hinzufuegen} disabled={busy} onClick={() => setOffen("neu")}>
              Bankverbindung hinzufügen
            </button>
          </div>
        ))}
    </section>
  );
}

function LoeschFrage({
  bankverbindung,
  onConfirm,
  onClose,
}: {
  bankverbindung: KontaktBankverbindung | null;
  onConfirm: (b: KontaktBankverbindung) => void;
  onClose: () => void;
}) {
  return (
    <ConfirmDialog
      open={bankverbindung !== null}
      title={bankverbindung ? `Bankverbindung ${nameVon(bankverbindung)} löschen?` : "Bankverbindung löschen?"}
      confirmLabel="Löschen"
      danger
      onConfirm={() => bankverbindung && onConfirm(bankverbindung)}
      onClose={onClose}
    >
      <p>Haben kennt die IBAN danach nicht mehr: Eine E-Rechnung mit ihr musst du wieder prüfen. Der letzte Stand bleibt im Änderungsprotokoll.</p>
    </ConfirmDialog>
  );
}

function BankverbindungZeile({
  bankverbindung: b,
  gesperrt,
  wegbar,
  loeschbar,
  aendernRef,
  onAendern,
  onUmschalten,
  onLoeschen,
}: {
  bankverbindung: KontaktBankverbindung;
  gesperrt: boolean;
  wegbar: boolean;
  loeschbar: boolean;
  aendernRef: (el: HTMLButtonElement | null) => void;
  onAendern: () => void;
  onUmschalten: () => void;
  onLoeschen: () => void;
}) {
  const name = nameVon(b);
  const angaben = [b.kontoinhaber, b.bic && `BIC ${b.bic}`].filter(Boolean).join(" · ");
  return (
    <div className="history-row stack" style={{ alignItems: "stretch", gap: 4 }}>
      <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
        <strong className={b.bezeichnung ? undefined : "mono"}>{name}</strong>
        {b.bevorzugt && <Badge>bevorzugt</Badge>}
        {!b.aktiv && <Badge>deaktiviert</Badge>}
        {b.ausZahlung && <Badge>nicht geprüft</Badge>}
      </div>
      {b.bezeichnung && (
        <span className="mono" translate="no">
          {gruppierteIban(b.iban)}
        </span>
      )}
      {angaben && <span className="small muted">{angaben}</span>}
      {b.ausZahlung && (
        <span className="small muted">Aus einem Zahlungseingang. Haben überweist erst dorthin, wenn du sie über „Ändern“ prüfst und speicherst.</span>
      )}
      <div className="actions" style={{ marginTop: 4 }}>
        <button type="button" className="btn btn-sm" ref={aendernRef} disabled={gesperrt} onClick={onAendern} aria-label={`${name} ändern`}>
          Ändern
        </button>
        {(wegbar || !b.aktiv) && (
          <button
            type="button"
            className="btn btn-sm"
            disabled={gesperrt}
            onClick={onUmschalten}
            aria-label={`${name} ${b.aktiv ? "deaktivieren" : "aktivieren"}`}
          >
            {b.aktiv ? "Deaktivieren" : "Aktivieren"}
          </button>
        )}
        {wegbar && loeschbar && (
          <button type="button" className="btn btn-sm btn-danger" disabled={gesperrt} onClick={onLoeschen} aria-label={`${name} löschen`}>
            Löschen
          </button>
        )}
      </div>
    </div>
  );
}

function BankverbindungFormular({
  bankverbindung,
  kontaktName,
  rangFest,
  andere,
  busy,
  onSave,
  onAbbrechen,
}: {
  bankverbindung: KontaktBankverbindung | null;
  kontaktName: string;
  /** Ob sie bevorzugt ist, steht schon fest: kein Haken */
  rangFest: boolean;
  /** IBANs der übrigen Bankverbindungen: Keine steht doppelt da */
  andere: readonly string[];
  busy: boolean;
  onSave: (werte: BankWerte, bevorzugt: boolean) => void;
  onAbbrechen: () => void;
}) {
  const hint = useId();
  const [werte, setWerte] = useState(() => bankWerte(bankverbindung));
  const [bevorzugt, setBevorzugt] = useState(bankverbindung ? bankverbindung.bevorzugt : rangFest);
  const fehler = bankFehler(werte, bankverbindung?.iban);
  const doppelt = andere.includes(compactIban(werte.iban)) ? "Diese IBAN steht schon in den Bankverbindungen." : null;
  const { form, error, check } = useSubmitCheck({ ...fehler, iban: doppelt ?? fehler.iban });

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (check()) onSave(werte, bevorzugt);
  }

  return (
    <form ref={form} onSubmit={onSubmit} className="stack" aria-label={bankverbindung ? "Bankverbindung ändern" : "Neue Bankverbindung"} noValidate>
      <fieldset className="fieldset-plain stack" disabled={busy}>
        <BankverbindungFelder werte={werte} onChange={(patch) => setWerte((w) => ({ ...w, ...patch }))} error={error} kontaktName={kontaktName} />
        {!rangFest && (
          <div className="checkbox-hinted">
            <label className="checkbox">
              <input type="checkbox" checked={bevorzugt} aria-describedby={hint} onChange={(e) => setBevorzugt(e.target.checked)} />
              Bevorzugt
            </label>
            <span id={hint} className="field-hint">
              Überweisungen aus Haben gehen künftig an diese IBAN statt an die bisherige.
            </span>
          </div>
        )}
      </fieldset>
      <div className="actions">
        <button type="button" className="btn" onClick={onAbbrechen} disabled={busy}>
          Abbrechen
        </button>
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {bankverbindung ? "Speichern" : "Bankverbindung anlegen"}
        </button>
      </div>
    </form>
  );
}
