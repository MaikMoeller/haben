import { useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { MAX_LIEFERANSCHRIFTEN } from "../lib/invoice.ts";
import { useAction } from "../lib/use-action.ts";
import { useFokusNachSperre } from "../lib/use-fokus-nach-sperre.ts";
import { useSubmitCheck } from "../lib/use-submit-check.ts";
import { saveLieferanschriften } from "../server/functions/contacts.ts";
import type { Lieferanschrift } from "../server/modules/stammdaten/index.ts";
import { ConfirmDialog } from "./ConfirmDialog.tsx";
import { AnschriftFelder, anschriftFehler, anschriftWerte, anschriftZeile, type AnschriftWerte } from "./DeliveryAddressFields.tsx";
import { NoticeBanner } from "./NoticeBanner.tsx";
import { Badge } from "./Status.tsx";

/** Schlüssel je Zeile aus dem Inhalt, die Liste hat keine ids; gleiche Einträge zählen hoch */
function zeilenSchluessel(liste: readonly Lieferanschrift[]): string[] {
  const gesehen = new Map<string, number>();
  return liste.map((a) => {
    const inhalt = JSON.stringify(a);
    const n = gesehen.get(inhalt) ?? 0;
    gesehen.set(inhalt, n + 1);
    return `${inhalt}#${n}`;
  });
}

/**
 * Gespeicherte Lieferanschriften eines Kontakts (#913): keine, eine oder mehrere, höchstens eine als Vorgabe. Im Entwurf
 * von Rechnung und Angebot wählbar, die Vorgabe steht beim Wählen des Kunden gleich drin. Der Beleg speichert eine Kopie;
 * Ändern und Löschen hier berühren ihn nicht. Jede Änderung speichert die ganze Liste und erhöht die Version des Kontakts.
 */
export function LieferanschriftenCard({ contactId, lieferanschriften }: { contactId: string; lieferanschriften: Lieferanschrift[] }) {
  const router = useRouter();
  const save = useServerFn(saveLieferanschriften);
  const { busy, notice, run } = useAction();
  /** null: Formular zu; "neu" oder der Index der Anschrift, die gerade bearbeitet wird */
  const [offen, setOffen] = useState<number | "neu" | null>(null);
  const [eingabe, setEingabe] = useState<AnschriftWerte & { vorgabe: boolean }>({ ...anschriftWerte(null), vorgabe: false });
  const [loeschen, setLoeschen] = useState<number | null>(null);
  const { form, error, check } = useSubmitCheck(anschriftFehler(eingabe));
  const voll = lieferanschriften.length >= MAX_LIEFERANSCHRIFTEN;
  // Fokus nach dem Schließen des Formulars und nach dem Löschen (WCAG 2.4.3): zurück auf „Ändern“ der Zeile, sonst auf „hinzufügen“
  const fokusNach = useRef<number | "neu" | null>(null);
  const hinzufuegen = useRef<HTMLButtonElement>(null);
  const ueberschrift = useRef<HTMLHeadingElement>(null);
  const aendern = useRef<(HTMLButtonElement | null)[]>([]);
  // Scheitert das Speichern, bekommt das Feld oder der Knopf den Fokus zurück, den das gesperrte Formular genommen hat
  useFokusNachSperre(busy);
  useEffect(() => {
    const ziel = fokusNach.current;
    if (ziel === null || offen !== null || busy) return;
    fokusNach.current = null;
    ((ziel === "neu" ? null : aendern.current[ziel]) ?? hinzufuegen.current ?? ueberschrift.current)?.focus();
  });

  function oeffnen(index: number | "neu") {
    const bisher = index === "neu" ? null : lieferanschriften[index]!;
    // Die erste Lieferanschrift ist gleich die Vorgabe; wer das nicht will, nimmt den Haken heraus
    setEingabe({ ...anschriftWerte(bisher), vorgabe: bisher ? bisher.vorgabe : lieferanschriften.length === 0 });
    setOffen(index);
  }

  function schliessen() {
    fokusNach.current = offen;
    setOffen(null);
  }

  function speichern(liste: Lieferanschrift[], meldung: string, danach: () => void) {
    void run(async () => {
      await save({ data: { id: contactId, lieferanschriften: liste } });
      danach();
      // sync: erst die neue Liste, dann gibt busy die Knöpfe frei und der Fokus wandert; sonst nähme ihn das spätere Neuzeichnen
      await router.invalidate({ sync: true });
    }, meldung);
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (!check() || offen === null) return;
    const neu: Lieferanschrift = { ...eingabe, name: eingabe.name.trim() };
    // Nur eine Vorgabe: Wer sie bekommt, nimmt sie den anderen
    const andere = lieferanschriften.map((a) => (neu.vorgabe ? { ...a, vorgabe: false } : a));
    const liste = offen === "neu" ? [...andere, neu] : andere.map((a, i) => (i === offen ? neu : a));
    speichern(liste, offen === "neu" ? `Lieferanschrift „${neu.name}“ angelegt.` : `Lieferanschrift „${neu.name}“ gespeichert.`, schliessen);
  }

  const zuLoeschen = loeschen === null ? null : lieferanschriften[loeschen];
  const schluessel = zeilenSchluessel(lieferanschriften);
  return (
    <section className="card stack lieferanschriften-card" aria-labelledby="lieferanschriften-heading">
      <h2 id="lieferanschriften-heading" ref={ueberschrift} tabIndex={-1}>
        Lieferanschriften
      </h2>
      <p className="small muted" style={{ margin: 0 }}>
        Wenn Ware oder Leistung nicht an die Rechnungsanschrift geht, etwa an ein Lager oder eine Baustelle. Im Angebot und in der Rechnung wählbar, die Vorgabe
        steht beim Wählen des Kunden gleich drin. Belege behalten ihre Lieferanschrift, auch wenn du sie hier änderst oder löschst.
      </p>
      <NoticeBanner notice={notice} />
      <ConfirmDialog
        open={zuLoeschen != null}
        title={zuLoeschen ? `Lieferanschrift „${zuLoeschen.name}“ löschen?` : "Lieferanschrift löschen?"}
        confirmLabel="Löschen"
        danger
        onConfirm={() =>
          loeschen !== null &&
          zuLoeschen &&
          speichern(
            lieferanschriften.filter((_, i) => i !== loeschen),
            `Lieferanschrift „${zuLoeschen.name}“ gelöscht.`,
            () => (fokusNach.current = "neu"),
          )
        }
        onClose={() => setLoeschen(null)}
      >
        <p>Rechnungen und Angebote, die sie schon tragen, behalten sie. Neue Belege bieten sie nicht mehr an.</p>
      </ConfirmDialog>
      {lieferanschriften.map((a, i) => (
        <LieferanschriftZeile
          key={schluessel[i]}
          anschrift={a}
          gesperrt={busy || offen !== null}
          aendernRef={(el) => {
            aendern.current[i] = el;
          }}
          onAendern={() => oeffnen(i)}
          onLoeschen={() => setLoeschen(i)}
        />
      ))}
      {lieferanschriften.length === 0 && offen === null && (
        <p className="small muted" style={{ margin: 0 }}>
          Noch keine Lieferanschrift. Belege gehen dann an die Rechnungsanschrift.
        </p>
      )}
      {offen === null ? (
        voll ? (
          <p className="small muted" style={{ margin: 0 }}>
            Höchstens {MAX_LIEFERANSCHRIFTEN} Lieferanschriften.
          </p>
        ) : (
          <div className="actions">
            <button type="button" className="btn" ref={hinzufuegen} onClick={() => oeffnen("neu")}>
              Lieferanschrift hinzufügen
            </button>
          </div>
        )
      ) : (
        <form ref={form} onSubmit={onSubmit} className="stack" aria-label={offen === "neu" ? "Neue Lieferanschrift" : "Lieferanschrift ändern"} noValidate>
          <fieldset className="fieldset-plain form-grid" disabled={busy}>
            <AnschriftFelder value={eingabe} onChange={(patch) => setEingabe((e) => ({ ...e, ...patch }))} error={error} autoFocus />
            <VorgabeHaken checked={eingabe.vorgabe} onChange={(vorgabe) => setEingabe((bisher) => ({ ...bisher, vorgabe }))} />
          </fieldset>
          <div className="actions">
            <button type="button" className="btn" onClick={schliessen} disabled={busy}>
              Abbrechen
            </button>
            <button type="submit" className="btn btn-primary" disabled={busy}>
              {offen === "neu" ? "Lieferanschrift anlegen" : "Speichern"}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}

/** Eine gespeicherte Lieferanschrift; „Ändern“ und „Löschen“ sind gesperrt, solange gespeichert wird oder das Formular offen ist */
function LieferanschriftZeile({
  anschrift,
  gesperrt,
  aendernRef,
  onAendern,
  onLoeschen,
}: {
  anschrift: Lieferanschrift;
  gesperrt: boolean;
  aendernRef: (el: HTMLButtonElement | null) => void;
  onAendern: () => void;
  onLoeschen: () => void;
}) {
  return (
    <div className="history-row stack" style={{ alignItems: "stretch", gap: 4 }}>
      <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
        <strong>{anschrift.name}</strong>
        {anschrift.vorgabe && <Badge>Vorgabe</Badge>}
      </div>
      <span className="small muted">{anschriftZeile(anschriftWerte(anschrift))}</span>
      <div className="actions" style={{ marginTop: 4 }}>
        <button type="button" className="btn btn-sm" ref={aendernRef} disabled={gesperrt} onClick={onAendern} aria-label={`${anschrift.name} ändern`}>
          Ändern
        </button>
        <button type="button" className="btn btn-sm btn-danger" disabled={gesperrt} onClick={onLoeschen} aria-label={`${anschrift.name} löschen`}>
          Löschen
        </button>
      </div>
    </div>
  );
}

function VorgabeHaken({ checked, onChange }: { checked: boolean; onChange: (vorgabe: boolean) => void }) {
  const hint = useId();
  return (
    <div className="checkbox-hinted" style={{ gridColumn: "1 / -1" }}>
      <label className="checkbox">
        <input type="checkbox" checked={checked} aria-describedby={hint} onChange={(e) => onChange(e.target.checked)} />
        Vorgabe für neue Belege
      </label>
      <span id={hint} className="field-hint">
        Steht beim Wählen des Kunden in Rechnung und Angebot gleich als Lieferanschrift drin.
      </span>
    </div>
  );
}
