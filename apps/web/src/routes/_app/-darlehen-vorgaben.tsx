import { zinsElternDesDarlehens } from "@haben/core";
import { useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useState, type FormEvent } from "react";
import { EigenesKontoWahl, type OwnAccountChoice, passendesKonto } from "../../components/EigenesKontoWahl.tsx";
import { FormDialog } from "../../components/FormDialog.tsx";
import type { KostenstellenWahlwert } from "../../components/KostenstelleWahl.tsx";
import { NoticeBanner } from "../../components/NoticeBanner.tsx";
import { useAction } from "../../lib/use-action.ts";
import { type getLoans, updateLoanDefaultsFn } from "../../server/functions/darlehen.ts";
import { BankKostenstellenWahl, type BankKostenwahl } from "./-bank-kostenstellen.tsx";

/* Kostenstellen (#3672) und eigenes Zinskonto (#3593) als Vorgabe am Darlehen: Anzeige in der Liste und Ändern im Dialog */

type Vorgabe = { defaultKost1Id: string | null; defaultKost2Id: string | null };

type Einordnung = Pick<Awaited<ReturnType<typeof getLoans>>["loans"][number], "lender" | "term" | "purpose">;

const zinsEltern = ({ lender, term, purpose }: Einordnung) => zinsElternDesDarlehens({ geber: lender, laufzeit: term, zweck: purpose }) ?? "";

/** Ob es zum Darlehen ein Zinskonto zu wählen oder ein gesetztes zu zeigen gibt */
export const zinskontoWaehlbar = (accounts: readonly OwnAccountChoice[], loan: Einordnung & { interestOwnAccountId: string | null }): boolean =>
  accounts.some((a) => a.id === loan.interestOwnAccountId || (!a.archived && a.parentCategory === zinsEltern(loan)));

/** Nummer und Name des eigenen Zinskontos; ohne eines „–“, auch nach einem Wechsel des Kontenrahmens */
export function zinskontoText(accounts: readonly OwnAccountChoice[], id: string | null): string {
  const konto = accounts.find((a) => a.id === id);
  return konto ? `${konto.account} ${konto.name}${konto.archived ? " (archiviert)" : ""}` : "–";
}

/** Das Zinskonto, soweit es zu Restlaufzeit und Verwendung passt */
export const passendesZinskonto = (accounts: readonly OwnAccountChoice[], loan: Einordnung, id: string): string | null =>
  passendesKonto(accounts, zinsEltern(loan), id) || null;

export function ZinskontoWahl({
  accounts,
  loan,
  value,
  onChange,
}: {
  accounts: readonly OwnAccountChoice[];
  loan: Einordnung;
  value: string;
  onChange: (id: string) => void;
}) {
  return (
    <EigenesKontoWahl
      accounts={accounts}
      category={zinsEltern(loan)}
      value={passendesZinskonto(accounts, loan, value) ?? ""}
      onChange={onChange}
      label="Eigenes Zinskonto"
      leer="Eingebautes Zinskonto"
      hint="Nur für Zinsen, nicht für Gebühren. Die EÜR ändert sich dadurch nicht."
    />
  );
}

/** Kennungen der Vorgabe mit ihrem Feld, etwa „KOST1 100 · KOST2 P1“ */
export function kostenstellenText(kostenstellen: readonly KostenstellenWahlwert[], { defaultKost1Id, defaultKost2Id }: Vorgabe): string {
  const kennungen = [defaultKost1Id, defaultKost2Id].flatMap((id) => {
    const stelle = kostenstellen.find((k) => k.id === id);
    return stelle ? [`${stelle.dimension.toUpperCase()} ${stelle.code}${stelle.archivedAt ? " (archiviert)" : ""}`] : [];
  });
  return kennungen.join(" · ") || "–";
}

export function VorgabenDialog({
  loan,
  kostenstellen,
  accounts,
  onClose,
}: {
  loan: Vorgabe & Einordnung & { id: string; name: string; interestOwnAccountId: string | null };
  kostenstellen: readonly KostenstellenWahlwert[];
  accounts: readonly OwnAccountChoice[];
  onClose: () => void;
}) {
  const router = useRouter();
  const update = useServerFn(updateLoanDefaultsFn);
  const action = useAction();
  const [wahl, setWahl] = useState<BankKostenwahl>({ kost1Id: loan.defaultKost1Id, kost2Id: loan.defaultKost2Id });
  const [zinskonto, setZinskonto] = useState(loan.interestOwnAccountId ?? "");

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void action.run(async () => {
      await update({
        data: {
          id: loan.id,
          defaultKost1Id: wahl.kost1Id ?? null,
          defaultKost2Id: wahl.kost2Id ?? null,
          interestOwnAccountId: passendesZinskonto(accounts, loan, zinskonto),
        },
      });
      await router.invalidate();
      onClose();
    });
  }

  return (
    <FormDialog open title={`Vorgaben: ${loan.name}`} onClose={onClose} gesperrt={action.busy}>
      <form noValidate onSubmit={submit} aria-label={`Vorgaben: ${loan.name}`}>
        <p className="small muted" style={{ marginBottom: 0 }}>
          Für neue Zuordnungen im Bankabgleich; schon Gebuchtes bleibt.
        </p>
        <BankKostenstellenWahl kostenstellen={kostenstellen} wert={wahl} onChange={setWahl} label=" (Vorgabe)" />
        <ZinskontoWahl accounts={accounts} loan={loan} value={zinskonto} onChange={setZinskonto} />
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
