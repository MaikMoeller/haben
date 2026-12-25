import { useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useState, type FormEvent } from "react";
import { FormDialog } from "../../components/FormDialog.tsx";
import type { KostenstellenWahlwert } from "../../components/KostenstelleWahl.tsx";
import { NoticeBanner } from "../../components/NoticeBanner.tsx";
import { useAction } from "../../lib/use-action.ts";
import { updateLoanCostCentersFn } from "../../server/functions/darlehen.ts";
import { BankKostenstellenWahl, type BankKostenwahl } from "./-bank-kostenstellen.tsx";

/* Vorgabe der Kostenstellen am Darlehen (#3672): Anzeige in der Liste und Ändern im Dialog */

type Vorgabe = { defaultKost1Id: string | null; defaultKost2Id: string | null };

/** Kennungen der Vorgabe mit ihrem Feld, etwa „KOST1 100 · KOST2 P1“ */
export function kostenstellenText(kostenstellen: readonly KostenstellenWahlwert[], { defaultKost1Id, defaultKost2Id }: Vorgabe): string {
  const kennungen = [defaultKost1Id, defaultKost2Id].flatMap((id) => {
    const stelle = kostenstellen.find((k) => k.id === id);
    return stelle ? [`${stelle.dimension.toUpperCase()} ${stelle.code}${stelle.archivedAt ? " (archiviert)" : ""}`] : [];
  });
  return kennungen.join(" · ") || "–";
}

export function KostenstellenDialog({
  loan,
  kostenstellen,
  onClose,
}: {
  loan: Vorgabe & { id: string; name: string };
  kostenstellen: readonly KostenstellenWahlwert[];
  onClose: () => void;
}) {
  const router = useRouter();
  const update = useServerFn(updateLoanCostCentersFn);
  const action = useAction();
  const [wahl, setWahl] = useState<BankKostenwahl>({ kost1Id: loan.defaultKost1Id, kost2Id: loan.defaultKost2Id });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void action.run(async () => {
      await update({ data: { id: loan.id, defaultKost1Id: wahl.kost1Id ?? null, defaultKost2Id: wahl.kost2Id ?? null } });
      await router.invalidate();
      onClose();
    });
  }

  return (
    <FormDialog open title={`Kostenstellen: ${loan.name}`} onClose={onClose}>
      <form noValidate onSubmit={submit} aria-label={`Kostenstellen: ${loan.name}`}>
        <p className="small muted" style={{ marginBottom: 0 }}>
          Vorgabe für neue Zuordnungen im Bankabgleich; schon Gebuchtes bleibt.
        </p>
        <BankKostenstellenWahl kostenstellen={kostenstellen} wert={wahl} onChange={setWahl} label=" (Vorgabe)" />
        <NoticeBanner notice={action.notice} />
        <div className="actions">
          <button type="button" className="btn" onClick={onClose} disabled={action.busy}>
            Abbrechen
          </button>
          <button type="submit" className="btn btn-primary" disabled={action.busy}>
            Speichern
          </button>
        </div>
      </form>
    </FormDialog>
  );
}
