import { useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { type FormEvent, useEffect, useState } from "react";
import { DatumFeld } from "../../../components/DatumFeld.tsx";
import { Field } from "../../../components/Field.tsx";
import { FilePicker } from "../../../components/FilePicker.tsx";
import type { useAction } from "../../../lib/use-action.ts";
import { useSubmitCheck } from "../../../lib/use-submit-check.ts";
import { changeBeendetenDauerbeleg, type getDauerbelegDetail } from "../../../server/functions/dauerbelege.ts";

type Vorlage = Awaited<ReturnType<typeof getDauerbelegDetail>>["vorlage"];

/** Dieselben Arten, die ein Vertrag oder eine Dauerrechnung am Formular haben darf */
const DATEI_ARTEN = "application/pdf,image/jpeg,image/png,image/webp,image/heic,.xml";

/**
 * Block einer beendeten Vorlage (#3111): Solange sie beendet ist, lassen sich nur das Ende verschieben und eine fehlende
 * Datei hochladen; alles andere erst nach dem Fortsetzen im Formular. Gespeichert wird hier, nicht im Kopf, und
 * ungespeicherte Änderungen melden sich wie beim Formular an die Seite, damit „Fortsetzen“ im ⋯ nachfragt (#1805).
 */
export function BeendetFormular({
  vorlage,
  hatDatei,
  busy,
  run,
  onDirtyChange,
}: {
  vorlage: Vorlage;
  hatDatei: boolean;
  busy: boolean;
  run: ReturnType<typeof useAction>["run"];
  onDirtyChange: (dirty: boolean) => void;
}) {
  const router = useRouter();
  const save = useServerFn(changeBeendetenDauerbeleg);
  const gespeichert = vorlage.endDate ?? "";
  const [ende, setEnde] = useState(gespeichert);
  const [datei, setDatei] = useState<File | null>(null);
  const endeGeaendert = ende !== gespeichert;
  const dirty = endeGeaendert || datei !== null;
  useEffect(() => onDirtyChange(dirty), [dirty, onDirtyChange]);

  // Die Ende-Regeln gelten nur für ein neues Ende: Das gespeicherte darf vor dem nächsten Termin liegen („Endet nach dem“)
  const pruefung = useSubmitCheck({
    ende:
      endeGeaendert && ende !== "" && ende < vorlage.nextDate
        ? "Wähle einen Tag ab dem nächsten Termin."
        : endeGeaendert && vorlage.startDate && ende !== "" && vorlage.startDate > ende
          ? "Der Vertragsbeginn liegt nach dem Ende."
          : null,
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!pruefung.check()) return;
    void run(async () => {
      const data = new FormData();
      data.set("id", vorlage.id);
      data.set("ende", ende);
      if (datei) data.set("datei", datei);
      await save({ data });
      await router.invalidate({ sync: true });
    }, "Gespeichert. Die Änderung gilt für künftige Belege.");
  }

  return (
    <form ref={pruefung.form} className="card stack" aria-label="Ende verschieben oder Datei hochladen" onSubmit={submit} noValidate>
      <h2 style={{ margin: 0 }}>Ende verschieben</h2>
      <p className="small muted" style={{ margin: 0 }}>
        Die Vorlage bleibt beendet. Hier lassen sich Ende und Datei ändern; alles andere erst nach dem Fortsetzen. „Fortsetzen“ im Menü ⋯ nimmt sie danach beim
        ersten Termin ab heute wieder auf.
      </p>
      <Field label="Endet nach dem (optional)" className="ek-halb" error={pruefung.error("ende")}>
        {(control) => <DatumFeld {...control} name="ende" value={ende} onChange={setEnde} />}
      </Field>
      <Field
        label={hatDatei ? "Neue Datei (optional)" : "Vertrag oder Dauerrechnung"}
        className="ek-halb"
        hint={
          hatDatei
            ? "Ersetzt den hinterlegten Vertrag für künftige Belege; die angelegten behalten ihre Datei."
            : "Noch keine Datei: Lade den Vertrag oder die Dauerrechnung hoch, bevor du fortsetzt."
        }
      >
        {(control) => <FilePicker {...control} name="datei" accept={DATEI_ARTEN} onChange={(e) => setDatei(e.target.files?.[0] ?? null)} />}
      </Field>
      <div>
        <button type="submit" className="btn btn-primary" disabled={busy}>
          Speichern
        </button>
      </div>
    </form>
  );
}
