import { useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { nachPruefung } from "../lib/felder-pruefen.ts";
import { useAction } from "../lib/use-action.ts";
import { deleteContactPersonFn, saveContactPerson, setContactPersonActiveFn } from "../server/functions/contact-persons.ts";
import { ConfirmDialog } from "./ConfirmDialog.tsx";
import { Field } from "./Field.tsx";
import { NoticeBanner } from "./NoticeBanner.tsx";
import { Trait } from "./Status.tsx";

/**
 * Ansprechpartner eines Kontakts (#424): Name, Anrede, E-Mail, Telefon und Funktion. Im Entwurf von Rechnung und Angebot wählbar;
 * im PDF steht „z. Hd. <Name>“, in der E-Rechnung der Name als BT-56. Die Anrede setzt nur {anrede} im Text des Belegs ein (#3129). Löschen lässt sich
 * eine Person nur, solange sie auf keinem Angebot und keiner Rechnung steht (#3832), sonst nur deaktivieren.
 */

export type ContactPersonRow = {
  id: string;
  name: string;
  email: string;
  telefon: string;
  funktion: string;
  anrede: string;
  deactivatedAt: string | null;
  /** Steht auf einem Angebot oder einer Rechnung, auch als Entwurf */
  inUse: boolean;
};

type Props = { contactId: string; persons: ContactPersonRow[] };

export function ContactPersonsCard({ contactId, persons }: Props) {
  const router = useRouter();
  const save = useServerFn(saveContactPerson);
  const setActive = useServerFn(setContactPersonActiveFn);
  const remove = useServerFn(deleteContactPersonFn);
  const { busy, notice, run } = useAction();
  /** Neu anlegen (leer) oder eine Person ändern; null = Formular zu */
  const [editing, setEditing] = useState<ContactPersonRow | "neu" | null>(null);
  const [loeschen, setLoeschen] = useState<ContactPersonRow | null>(null);
  // Fokus nach dem Löschen (WCAG 2.4.3): Der Knopf der Zeile ist weg, weiter geht es bei „hinzufügen“ oder an der Überschrift
  const fokusNachLoeschen = useRef(false);
  const hinzufuegen = useRef<HTMLButtonElement>(null);
  const ueberschrift = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (!fokusNachLoeschen.current || busy) return;
    fokusNachLoeschen.current = false;
    (hinzufuegen.current ?? ueberschrift.current)?.focus();
  });

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const text = (name: string) => String(form.get(name) ?? "");
    const target = editing;
    void run(
      async () => {
        await save({
          data: {
            contactId,
            ...(target && target !== "neu" ? { id: target.id } : {}),
            person: { name: text("name"), anrede: text("anrede"), email: text("email"), telefon: text("telefon"), funktion: text("funktion") },
          },
        });
        await router.invalidate();
        setEditing(null);
      },
      target === "neu" ? "Ansprechpartner angelegt." : "Ansprechpartner gespeichert.",
    );
  }

  function toggle(person: ContactPersonRow) {
    void run(async () => {
      await setActive({ data: { id: person.id, active: person.deactivatedAt !== null } });
      await router.invalidate();
    });
  }

  function entfernen(person: ContactPersonRow) {
    void run(async () => {
      await remove({ data: { id: person.id } });
      fokusNachLoeschen.current = true;
      setEditing((bisher) => (bisher !== null && bisher !== "neu" && bisher.id === person.id ? null : bisher));
      // sync: erst die neue Liste, dann gibt busy die Knöpfe frei und der Fokus wandert
      await router.invalidate({ sync: true });
    }, `Ansprechpartner „${person.name}“ gelöscht.`);
  }

  return (
    <section className="card" aria-labelledby="ansprechpartner-heading">
      <h2 id="ansprechpartner-heading" ref={ueberschrift} tabIndex={-1}>
        Ansprechpartner
      </h2>
      <p className="small muted" style={{ margin: 0 }}>
        Im Angebot und in der Rechnung wählbar; das PDF nennt sie als „z. Hd.“ unter dem Firmennamen, die E-Rechnung als Ansprechpartner des Käufers. Beleg und
        Mahnung behalten den Stand vom Festschreiben, auch wenn sich die Person später ändert. Wer nicht mehr dabei ist, wird deaktiviert. Löschen geht, solange
        die Person auf keinem Angebot und keiner Rechnung steht.
      </p>
      <NoticeBanner notice={notice} />
      <ConfirmDialog
        open={loeschen !== null}
        title={loeschen ? `Ansprechpartner „${loeschen.name}“ löschen?` : "Ansprechpartner löschen?"}
        confirmLabel="Löschen"
        danger
        onConfirm={() => loeschen && entfernen(loeschen)}
        onClose={() => setLoeschen(null)}
      >
        <p>Die Person steht auf keinem Angebot und keiner Rechnung. Löschen lässt sich nicht rückgängig machen.</p>
      </ConfirmDialog>
      {persons.map((person) => (
        <div key={person.id} className="history-row stack" style={{ alignItems: "stretch", gap: 4 }}>
          <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
            <strong>{person.name}</strong>
            {person.deactivatedAt && <Trait>deaktiviert</Trait>}
          </div>
          {(person.funktion || person.email || person.telefon) && (
            <span className="small muted">{[person.funktion, person.email, person.telefon].filter(Boolean).join(" · ")}</span>
          )}
          <div className="actions" style={{ marginTop: 4 }}>
            <button type="button" className="btn btn-sm" disabled={busy} onClick={() => setEditing(person)} aria-label={`${person.name} ändern`}>
              Ändern
            </button>
            <button
              type="button"
              className="btn btn-sm"
              disabled={busy}
              onClick={() => toggle(person)}
              aria-label={`${person.name} ${person.deactivatedAt ? "aktivieren" : "deaktivieren"}`}
            >
              {person.deactivatedAt ? "Aktivieren" : "Deaktivieren"}
            </button>
            {!person.inUse && (
              <button type="button" className="btn btn-sm btn-danger" disabled={busy} onClick={() => setLoeschen(person)} aria-label={`${person.name} löschen`}>
                Löschen
              </button>
            )}
          </div>
        </div>
      ))}
      {persons.length === 0 && editing === null && (
        <p className="small muted" style={{ margin: 0 }}>
          Noch kein Ansprechpartner.
        </p>
      )}
      {editing === null && (
        <div className="actions">
          <button type="button" className="btn" ref={hinzufuegen} onClick={() => setEditing("neu")}>
            Ansprechpartner hinzufügen
          </button>
        </div>
      )}
      {editing !== null && (
        <form
          noValidate
          key={editing === "neu" ? "neu" : editing.id}
          className="stack"
          onSubmit={nachPruefung(onSubmit)}
          aria-label={editing === "neu" ? "Neuer Ansprechpartner" : "Ansprechpartner ändern"}
        >
          <Field label="Name">
            {(control) => <input {...control} name="name" required maxLength={100} defaultValue={editing === "neu" ? "" : editing.name} autoFocus />}
          </Field>
          <Field label="Anrede" hint="Für {anrede} in Rechnung und Angebot, etwa „Sehr geehrte Frau Muster“. Leer steht dort „Guten Tag“.">
            {(control) => <input {...control} name="anrede" maxLength={100} defaultValue={editing === "neu" ? "" : editing.anrede} />}
          </Field>
          <div className="form-row cols-2">
            <Field label="E-Mail">
              {(control) => <input {...control} name="email" type="email" maxLength={200} defaultValue={editing === "neu" ? "" : editing.email} />}
            </Field>
            <Field label="Telefon">
              {(control) => <input {...control} name="telefon" type="tel" maxLength={50} defaultValue={editing === "neu" ? "" : editing.telefon} />}
            </Field>
          </div>
          <Field label="Funktion" hint="Funktion oder Abteilung, etwa „Einkauf“. Steht nur hier, nicht im PDF und nicht in der E-Rechnung.">
            {(control) => <input {...control} name="funktion" maxLength={100} defaultValue={editing === "neu" ? "" : editing.funktion} />}
          </Field>
          <div className="actions">
            <button type="button" className="btn" disabled={busy} onClick={() => setEditing(null)}>
              Abbrechen
            </button>
            <button type="submit" className="btn btn-primary" disabled={busy}>
              Speichern
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
