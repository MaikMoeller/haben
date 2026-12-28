import { formatKm, VEHICLE_ASSIGNMENT_LABEL, VEHICLE_ASSIGNMENTS, type VehicleAssignment } from "@haben/core";
import { useServerFn } from "@tanstack/react-start";
import { type FormEvent, useState } from "react";
import { Field } from "../../components/Field.tsx";
import { FormDialog } from "../../components/FormDialog.tsx";
import { MoreActionsMenu } from "../../components/MoreActionsMenu.tsx";
import { NoticeBanner } from "../../components/NoticeBanner.tsx";
import { Optionsfelder } from "../../components/Optionsfelder.tsx";
import { Select } from "../../components/Select.tsx";
import { Trait } from "../../components/Status.tsx";
import { formatDate } from "../../lib/format.ts";
import { useAction } from "../../lib/use-action.ts";
import { useFokusNachSperre } from "../../lib/use-fokus-nach-sperre.ts";
import { useSubmitCheck } from "../../lib/use-submit-check.ts";
import { type getFahrtenbuch, saveVehicleFn } from "../../server/functions/fahrtenbuch.ts";

export type Data = Awaited<ReturnType<typeof getFahrtenbuch>>;
export type Fahrzeug = Data["vehicles"][number];

const ZUORDNUNGEN = VEHICLE_ASSIGNMENTS.map((value) => ({ value, label: VEHICLE_ASSIGNMENT_LABEL[value] }));

const OHNE = "";

/** Anlagen und Leasingfahrzeuge in einer Auswahl; der Wert nennt die Art und die Id */
const verknuepfungen = ({ assets, leased }: Data["references"]) => [
  { value: OHNE, label: "Keine" },
  ...assets.map((a) => ({ value: `anlage:${a.id}`, label: a.name, description: "Anlagenverzeichnis" })),
  ...leased.map((l) => ({ value: `leasing:${l.id}`, label: l.name, description: "Gemietet oder geleast" })),
];

const verknuepfungVon = (fahrzeug: Fahrzeug | null): string => {
  if (fahrzeug?.assetId) return `anlage:${fahrzeug.assetId}`;
  return fahrzeug?.leasedVehicleId ? `leasing:${fahrzeug.leasedVehicleId}` : OHNE;
};

/** Fahrzeug anlegen oder, mit `fahrzeug`, bearbeiten */
export function FahrzeugDialog({
  fahrzeug,
  references,
  onClose,
  onDone,
}: {
  fahrzeug: Fahrzeug | null;
  references: Data["references"];
  onClose: () => void;
  onDone: (id: string, meldung: string) => Promise<void>;
}) {
  const save = useServerFn(saveVehicleFn);
  const { busy, notice, run } = useAction();
  useFokusNachSperre(busy);
  const [name, setName] = useState(fahrzeug?.name ?? "");
  const [licensePlate, setLicensePlate] = useState(fahrzeug?.licensePlate ?? "");
  const [assignment, setAssignment] = useState<VehicleAssignment | null>(fahrzeug?.assignment ?? null);
  const [reference, setReference] = useState(verknuepfungVon(fahrzeug));
  const { form, error, check } = useSubmitCheck({
    name: name.trim() === "" ? "Trag eine Bezeichnung ein." : null,
    licensePlate: licensePlate.trim() === "" ? "Trag das Kennzeichen ein." : null,
    assignment: assignment ? null : "Wähl, ob das Fahrzeug privat oder betrieblich ist.",
  });

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!check() || !assignment) return;
    const [art, id = null] = assignment === "betrieblich" ? reference.split(":") : [];
    const vehicle = { name, licensePlate, assignment, assetId: art === "anlage" ? id : null, leasedVehicleId: art === "leasing" ? id : null };
    void run(async () => {
      const gespeichert = await save({ data: { id: fahrzeug?.id ?? null, vehicle } });
      await onDone(gespeichert.id, fahrzeug ? "Fahrzeug gespeichert." : `${name.trim()} angelegt.`);
    });
  }

  const titel = fahrzeug ? "Fahrzeug bearbeiten" : "Fahrzeug anlegen";
  const fest = fahrzeug?.hasTrips ? "Steht ab dem ersten Eintrag fest. Leg nach einem Wechsel ein neues Fahrzeug an." : undefined;
  const auswahl = verknuepfungen(references);
  return (
    <FormDialog open title={titel} onClose={onClose} gesperrt={busy}>
      <form ref={form} noValidate onSubmit={onSubmit} aria-label={titel}>
        <fieldset className="fieldset-plain stack" disabled={busy}>
          <div className="form-row cols-2">
            <Field label="Bezeichnung" error={error("name")}>
              {(control) => (
                <input {...control} required maxLength={100} autoComplete="off" placeholder="Kombi" value={name} onChange={(e) => setName(e.target.value)} />
              )}
            </Field>
            <Field label="Kennzeichen" error={error("licensePlate")}>
              {(control) => (
                <input {...control} required maxLength={20} autoComplete="off" value={licensePlate} onChange={(e) => setLicensePlate(e.target.value)} />
              )}
            </Field>
          </div>
          <Optionsfelder
            label="Zuordnung"
            options={ZUORDNUNGEN.map((z) => (fest && z.value !== assignment ? { ...z, gesperrt: fest } : z))}
            value={assignment}
            onChange={setAssignment}
            error={error("assignment")}
          />
          {assignment === "betrieblich" && auswahl.length > 1 && (
            <Field
              label="Anlage oder Leasingfahrzeug (optional)"
              hint="Zeigt, welches Fahrzeug unter Anlagen gemeint ist. Beim Privatanteil zählt dann die AfA der Anlage mit."
            >
              {(control) => <Select {...control} value={reference} options={auswahl} onChange={setReference} />}
            </Field>
          )}
        </fieldset>
        <NoticeBanner notice={notice} />
        <div className="actions">
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            Abbrechen
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {fahrzeug ? "Speichern" : "Anlegen"}
          </button>
        </div>
      </form>
    </FormDialog>
  );
}

const angaben = ({ licensePlate, assignment, reference, last }: Fahrzeug) =>
  [
    licensePlate,
    VEHICLE_ASSIGNMENT_LABEL[assignment],
    reference && `unter Anlagen: ${reference}`,
    last && `letzter Stand ${formatKm(last.km)} am ${formatDate(last.date)}`,
  ].filter(Boolean);

/** Das gewählte Fahrzeug mit seinen Angaben, bei mehreren darüber die Auswahl */
export function FahrzeugKarte({
  fahrzeuge,
  fahrzeug,
  busy,
  onWahl,
  onNeu,
  onBearbeiten,
  onArchivieren,
}: {
  fahrzeuge: Fahrzeug[];
  fahrzeug: Fahrzeug;
  busy: boolean;
  onWahl: (id: string) => void;
  onNeu: () => void;
  onBearbeiten: () => void;
  onArchivieren: () => void;
}) {
  return (
    <section className="card" aria-labelledby="fahrzeug-heading">
      {fahrzeuge.length > 1 && (
        <Field label="Fahrzeug">
          {(control) => (
            <Select
              {...control}
              value={fahrzeug.id}
              options={fahrzeuge.map((f) => ({ value: f.id, label: f.name, description: f.archived ? `${f.licensePlate}, archiviert` : f.licensePlate }))}
              onChange={onWahl}
            />
          )}
        </Field>
      )}
      <div className="editor-karten-kopf">
        <div style={{ minWidth: 0, overflowWrap: "anywhere" }}>
          <h2 id="fahrzeug-heading">
            {fahrzeug.name} {fahrzeug.archived && <Trait>archiviert</Trait>}
          </h2>
          <p className="small muted" style={{ margin: 0 }}>
            {angaben(fahrzeug).join(" · ")}
          </p>
        </div>
        <div className="actions">
          <button type="button" className="btn btn-sm" onClick={onBearbeiten}>
            Bearbeiten
          </button>
          <MoreActionsMenu
            label="Weitere Aktionen zum Fahrzeug"
            items={[
              { key: "neu", label: "Weiteres Fahrzeug anlegen", icon: "plus", onSelect: onNeu },
              { key: "archiv", label: fahrzeug.archived ? "Wiederherstellen" : "Archivieren", icon: "archive", disabled: busy, onSelect: onArchivieren },
            ]}
          />
        </div>
      </div>
    </section>
  );
}
