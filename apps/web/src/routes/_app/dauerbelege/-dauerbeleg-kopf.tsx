import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { ActionBar } from "../../../components/ActionBar.tsx";
import { ConfirmDialog } from "../../../components/ConfirmDialog.tsx";
import { DAUERBELEG_FORM_ID } from "../../../components/DauerbelegForm.tsx";
import { type ActionMenuItem, MoreActionsMenu } from "../../../components/MoreActionsMenu.tsx";
import { DauerbelegStatus } from "../../../components/RecurringStatus.tsx";
import type { useAction } from "../../../lib/use-action.ts";
import { zeitraumText } from "../../../lib/dauerbeleg.ts";
import { changeDauerbelegStatus, type getDauerbelegDetail, removeDauerbeleg } from "../../../server/functions/dauerbelege.ts";

type Vorlage = Awaited<ReturnType<typeof getDauerbelegDetail>>["vorlage"];
type StatusAktion = "pausieren" | "fortsetzen" | "beenden";
type MenueSchluessel = StatusAktion | "loeschen";

const MENUE_LABEL: Record<MenueSchluessel, string> = {
  pausieren: "Pausieren",
  fortsetzen: "Fortsetzen",
  beenden: "Beenden",
  loeschen: "Vorlage löschen",
};

/**
 * Punkte im ⋯-Menü der Vorlage nach ihrem Status (#3111): Pausieren nur bei aktiver, Fortsetzen bei pausierter und
 * beendeter, Beenden bei offener Vorlage, Löschen solange kein Beleg entstanden ist.
 */
export function kopfMenue(status: Vorlage["status"], ohneBelege: boolean): MenueSchluessel[] {
  return [
    ...(status === "aktiv" ? (["pausieren"] as const) : []),
    ...(status !== "aktiv" ? (["fortsetzen"] as const) : []),
    ...(status !== "beendet" ? (["beenden"] as const) : []),
    ...(ohneBelege ? (["loeschen"] as const) : []),
  ];
}

/** Rückfrage vor dem Beenden (#3111): Beenden stoppt die Vorlage, fortsetzen lässt sie sich danach wieder */
export const BEENDEN_HINWEIS =
  "Beenden: Es entstehen keine Belege mehr; die Vorlage lässt sich fortsetzen. Bei beendet lassen sich Ende und Datei ändern; alles andere erst nach dem Fortsetzen. Vorübergehend anhalten geht mit Pausieren.";

const STATUS_AKTION = {
  pausieren: { done: "Pausiert.", verlust: "Beim Pausieren" },
  fortsetzen: { done: "Fortgesetzt.", verlust: "Beim Fortsetzen" },
  beenden: { done: "Beendet.", verlust: "Beim Beenden" },
} as const;

const verlust = (aktion: StatusAktion) => `Das Formular hat ungespeicherte Änderungen. ${STATUS_AKTION[aktion].verlust} gehen sie verloren.`;

/**
 * Kopf der Seite wie bei der Serie (DESIGN.md, Beleg-Editoren): Speichern oben, Pausieren, Fortsetzen, Beenden und
 * Löschen im ⋯; am Handy dieselben Knöpfe in der Leiste unten (`leiste`). Rot ist nur Löschen (#355). Beenden stoppt die
 * Vorlage (#3111) und fragt deshalb immer nach, neutral wie Pausieren; Löschen ebenso. Pausieren und Fortsetzen fragen
 * nur bei ungespeicherten Änderungen, die der Neuaufbau des Formulars verwirft (#1805); bei beendet meldet sie der
 * Block unten, und Fortsetzen fragt ebenso nach. Die beendete Vorlage hat oben keinen Speichern-Knopf; ihr Block bringt
 * sein eigenes kleines Formular mit ($id.tsx).
 */
export function useDauerbelegKopf({
  vorlage,
  ohneBelege,
  dirty,
  busy,
  run,
}: {
  vorlage: Vorlage;
  ohneBelege: boolean;
  dirty: boolean;
  busy: boolean;
  run: ReturnType<typeof useAction>["run"];
}) {
  const router = useRouter();
  const navigate = useNavigate();
  const changeStatus = useServerFn(changeDauerbelegStatus);
  const remove = useServerFn(removeDauerbeleg);
  const [confirming, setConfirming] = useState<StatusAktion | "loeschen" | null>(null);
  const wechsel = confirming === "pausieren" || confirming === "fortsetzen" ? confirming : null;

  const status = (aktion: StatusAktion) =>
    run(async () => {
      await changeStatus({ data: { id: vorlage.id, aktion } });
      await router.invalidate({ sync: true });
    }, STATUS_AKTION[aktion].done);
  const wechseln = (aktion: StatusAktion) => (dirty || aktion === "beenden" ? setConfirming(aktion) : void status(aktion));
  const eintrag = (aktion: StatusAktion): ActionMenuItem => ({
    key: aktion,
    label: MENUE_LABEL[aktion],
    disabled: busy,
    onSelect: () => wechseln(aktion),
  });
  const offen = vorlage.status !== "beendet";

  const menue: ActionMenuItem[] = kopfMenue(vorlage.status, ohneBelege).map((key) =>
    key === "loeschen"
      ? // Löschen geht nur, solange noch kein Beleg entstanden ist
        { key, label: MENUE_LABEL.loeschen, danger: true, trenner: true, disabled: busy, onSelect: () => setConfirming("loeschen") }
      : eintrag(key),
  );
  const speichern = offen && (
    <button type="submit" form={DAUERBELEG_FORM_ID} className="btn btn-primary" disabled={busy}>
      Speichern
    </button>
  );
  const mehr = menue.length > 0 && <MoreActionsMenu items={menue} />;
  // Vertragszeitraum im Kopf (#3274); die beendete Vorlage zeigt ihn in ihrem Block ohne Formular ($id.tsx)
  const zeitraum = vorlage.status === "beendet" ? "" : zeitraumText(vorlage.startDate, vorlage.endDate);

  const kopf = (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">
            <Link to="/dauerbelege">Dauerbelege</Link> › Vorlage
          </div>
          <div className="title-with-status">
            <h1>{vorlage.name}</h1>
            <DauerbelegStatus status={vorlage.status} nextDate={vorlage.nextDate} lastError={vorlage.lastError} />
          </div>
          {zeitraum && (
            <p className="small muted" style={{ margin: 0 }}>
              {zeitraum}
            </p>
          )}
        </div>
        {(speichern || mehr) && (
          <div className="actions editor-actions">
            {speichern}
            {mehr}
          </div>
        )}
      </div>
      <ConfirmDialog
        open={wechsel !== null}
        title={`${vorlage.name} ${wechsel}?`}
        confirmLabel={`Trotzdem ${wechsel}`}
        danger
        onConfirm={() => wechsel && status(wechsel)}
        onClose={() => setConfirming(null)}
      >
        <p>{wechsel && verlust(wechsel)}</p>
      </ConfirmDialog>
      <ConfirmDialog
        open={confirming === "beenden"}
        title={`${vorlage.name} beenden?`}
        confirmLabel="Beenden"
        onConfirm={() => status("beenden")}
        onClose={() => setConfirming(null)}
      >
        <p>{BEENDEN_HINWEIS}</p>
        {dirty && <p>{verlust("beenden")}</p>}
      </ConfirmDialog>
      <ConfirmDialog
        open={confirming === "loeschen"}
        title={`${vorlage.name} löschen?`}
        confirmLabel="Vorlage löschen"
        danger
        onConfirm={() =>
          run(async () => {
            await remove({ data: vorlage.id });
            await navigate({ to: "/dauerbelege" });
          })
        }
        onClose={() => setConfirming(null)}
      >
        <p>Die Vorlage wird endgültig entfernt. Das lässt sich nicht rückgängig machen.</p>
      </ConfirmDialog>
    </>
  );
  // Am Handy: ⋯ links wie am Beleg, Speichern rechts
  const leiste = (speichern || mehr) && (
    <ActionBar>
      {mehr}
      {speichern}
    </ActionBar>
  );
  return { kopf, leiste };
}
