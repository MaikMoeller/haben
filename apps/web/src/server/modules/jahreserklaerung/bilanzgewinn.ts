import { abschluss, einzelunternehmenHinzurechnungen, gewinnermittlungImJahr, iabGewinnkorrektur, isEinzelunternehmen } from "@haben/core";
import { sql } from "drizzle-orm";
import { db, type Db, type Tx } from "../../db/index.ts";
import { UserError } from "../../errors.ts";
import { iabEuerWerte, ledgerRange, listAssets, pendingLeasedVehicles, saldenliste } from "../buchhaltung/index.ts";
import { bilanzUebergangsgewinn } from "../gewinnermittlung/index.ts";
import { loadCompany, wirtschaftsjahrEinstellung } from "../stammdaten/index.ts";

/** Eine gemeinsame steuerliche Gewinnquelle für Anlage G/S und den SGE-Berichtsteil der E-Bilanz (#418). */
export async function einzelBilanzgewinn(year: number, q?: Db | Tx): Promise<EinzelBilanzgewinn> {
  if (!q)
    return db.transaction(async (tx) => {
      await tx.execute(sql`set transaction isolation level repeatable read`);
      return einzelBilanzgewinn(year, tx);
    });
  const company = await loadCompany(q);
  if (!isEinzelunternehmen(company.rechtsform) || gewinnermittlungImJahr(company, year) !== "bilanz")
    throw new UserError("Der steuerliche Bilanzgewinn gehört zum Bilanzjahr eines Einzelunternehmens.");
  const rows = (await saldenliste(ledgerRange(wirtschaftsjahrEinstellung(company), year), { aufgeloest: true }, q)).filter(
    (r) => r.kontenrahmen === company.kontenrahmen,
  );
  const report = abschluss(company.kontenrahmen, rows);
  const hinzurechnungen = einzelunternehmenHinzurechnungen(company.kontenrahmen, rows);
  const iab = await iabEuerWerte(year, q);
  const uebergang = await bilanzUebergangsgewinn(year, q);
  const gewinn = report.jahresergebnis + hinzurechnungen.nichtAbziehbar + hinzurechnungen.gewerbesteuer + iabGewinnkorrektur(iab.figures) + uebergang;
  return {
    gewinn,
    jahresergebnis: report.jahresergebnis,
    uebergang,
    hinzurechnungen,
    offeneIabReste: iab.offeneIabReste,
    offeneIabPruefungen: iab.offeneIabPruefungen,
    pendingAssets: (await listAssets(year, q)).filter((a) => a.pending).length,
    pendingVehicles: await pendingLeasedVehicles(year, q),
    fpl: {
      "fpl.netIncome": report.jahresergebnis,
      "fpl.additions.nonDeductableExpEStG4_5EStG4_7": hinzurechnungen.nichtAbziehbar,
      "fpl.additions.tradeTaxEStG4_5b": hinzurechnungen.gewerbesteuer,
      "fpl.additionDeductsTpl.fullValueYearChange": uebergang,
      "fpl.deductions.InvestmentDeductionEStG7g.currYear": iab.figures.iabAbzug ?? 0,
      "fpl.additions.releaseInvestmentDeductionEStG7g_2.reversalPrevYear": iab.figures.iabHinzurechnungVorjahr ?? 0,
      "fpl.additions.releaseInvestmentDeductionEStG7g_2.reversal2PrevYear": iab.figures.iabHinzurechnungVorZweiJahren ?? 0,
      "fpl.additions.releaseInvestmentDeductionEStG7g_2.reversal3PrevYear": iab.figures.iabHinzurechnungVorDreiJahren ?? 0,
    },
  };
}

interface EinzelBilanzgewinn {
  gewinn: number;
  jahresergebnis: number;
  uebergang: number;
  hinzurechnungen: { nichtAbziehbar: number; gewerbesteuer: number };
  offeneIabReste: number;
  offeneIabPruefungen: number;
  pendingAssets: number;
  pendingVehicles: number;
  fpl: Record<string, number>;
}
