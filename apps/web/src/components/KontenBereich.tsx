import { betriebeAktiv, isEinzelunternehmen, isKapitalgesellschaft, type Bundesland, type Rechtsform } from "@haben/core";
import type { ComponentProps } from "react";
import { BetriebeKarte } from "./BetriebeKarte.tsx";
import { CostCentersCard } from "./CostCentersCard.tsx";
import { OwnAccountsCard } from "./OwnAccountsCard.tsx";

/** Eigene Konten, Betriebe (#484) und Kostenstellen; Sphären und Betriebe hängen an der Rechtsform */
export function KontenBereich({
  ownAccounts,
  costCenters,
  betriebe,
  company,
  betriebId,
}: {
  ownAccounts: ComponentProps<typeof OwnAccountsCard>["overview"];
  costCenters: ComponentProps<typeof CostCentersCard>["costCenters"];
  betriebe: ComponentProps<typeof BetriebeKarte>["betriebe"];
  company: { rechtsform: Rechtsform; sphaeren: boolean; mehrereBetriebe: boolean; ohneVorsteuerabzug: boolean; bundesland: Bundesland | null };
  /** Dieser Betrieb steht zum Bearbeiten offen (Link von der Jahreserklärung) */
  betriebId?: string | undefined;
}) {
  return (
    <>
      <OwnAccountsCard overview={ownAccounts} />
      {isEinzelunternehmen(company.rechtsform) && (
        <BetriebeKarte
          betriebe={betriebe}
          aktiv={company.mehrereBetriebe}
          firmaOhneVorsteuerabzug={company.ohneVorsteuerabzug}
          firmaBundesland={company.bundesland}
          offenerBetrieb={betriebId}
        />
      )}
      <CostCentersCard
        costCenters={costCenters}
        gesellschaft={isKapitalgesellschaft(company.rechtsform)}
        sphaeren={company.sphaeren}
        betriebe={betriebe}
        betriebeAktiv={betriebeAktiv(company)}
      />
    </>
  );
}
