import { type ReactNode, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Field } from "../Field.tsx";
import { Select } from "../Select.tsx";
import { Migration, SOURCE_OPTIONS, startSource } from "./Migration.tsx";
import { ALL_SOURCES, type MigrationData, type Source } from "./migration-quellen.ts";

/**
 * Umzug unter Einstellungen › Import: Auf der Seite stehen nur die bisherige Buchhaltung und „Import starten“; die
 * Schritte öffnen davor in einem Dialog (DESIGN.md › Umzug im Dialog). Ein Stichtag in der Adresse kommt aus dem Umzug
 * selbst (Offene Posten), dann ist der Dialog gleich offen.
 */
export function UmzugStart({ data, stichtag }: { data: MigrationData; stichtag: string | undefined }) {
  const [source, setSource] = useState<Source>(() => startSource(data));
  const [open, setOpen] = useState(Boolean(stichtag));
  return (
    <section className="card stack" aria-labelledby="umzug-heading">
      <div>
        <h2 id="umzug-heading">Umzug aus einem anderen Programm</h2>
        <p className="small muted" style={{ margin: "4px 0 0" }}>
          Übernimmt alle Jahre aus deiner bisherigen Buchhaltung, unveränderlich im Archiv, mit Abgleich je Jahr, bevor du kündigst.
        </p>
      </div>
      <div className="actions" style={{ alignItems: "end" }}>
        <Field label="Bisherige Buchhaltung" style={{ minWidth: 240 }}>
          {(control) => <Select {...control} value={source} onChange={(value) => setSource(value as Source)} options={SOURCE_OPTIONS} />}
        </Field>
        <button type="button" className="btn" onClick={() => setOpen(true)}>
          Import starten
        </button>
      </div>
      {(source === "papierkram" || source === "papierkram-export") && (
        <p className="small muted" style={{ margin: 0 }}>
          Wähle je Geschäftsjahr einen Papierkram-Importweg. Belege aus beiden Wegen können doppelt in den Summen stehen.
        </p>
      )}
      {open &&
        typeof document !== "undefined" &&
        createPortal(
          <UmzugDialog title={`Umzug aus ${ALL_SOURCES[source].product}`} onClose={() => setOpen(false)}>
            <Migration key={source} data={data} source={source} start={stichtag ? "offene-posten" : "anfang"} />
          </UmzugDialog>,
          document.body,
        )}
    </section>
  );
}

/**
 * Modaler Dialog wie `.form-dialog`, aber für mehrere Karten mit eigenen Formularen statt eines Formulars; `FormDialog`
 * passt nicht, und der Umzug öffnet selbst einen (Anfangsbestände). Der Fokus geht auf den Titel, weil der Inhalt lang
 * ist; Esc und „Schließen“ schließen, der Fokus kehrt zum Knopf zurück.
 */
function UmzugDialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog || dialog.open) return;
    const ausloeser = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialog.showModal();
    dialog.querySelector<HTMLElement>("#umzug-dialog-title")?.focus();
    return () => ausloeser?.focus();
  }, []);
  return (
    <dialog ref={ref} className="form-dialog umzug-dialog" aria-labelledby="umzug-dialog-title" onClose={onClose}>
      <h2 id="umzug-dialog-title" tabIndex={-1}>
        {title}
      </h2>
      <div className="umzug-dialog-body">{children}</div>
      <div className="actions">
        <button type="button" className="btn" onClick={() => ref.current?.close()}>
          Schließen
        </button>
      </div>
    </dialog>
  );
}
