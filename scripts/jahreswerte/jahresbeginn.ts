/*
 * Werte des nächsten Jahres, die Haben im Dezember noch fehlen (`upcomingMissingYears` in packages/core/src/jahressperre.ts).
 * Ohne sie rechnet Haben ab dem 1. Januar keine Lohnabrechnung, und der Jahreswechsel-Test in der CI schlägt fehl. Der
 * Befund kommt unabhängig davon, ob die Quelle schon veröffentlicht hat; ist sie erschienen, melden lohnsteuer.ts und
 * sozialversicherung.ts das zusätzlich (`pap-<Jahr>`, `sv-<Jahr>`). Fragt keine Quelle ab. Ebenso die Auslandspauschalen
 * der Verpflegung: Ohne sie bietet Haben im neuen Jahr nur das Inland an; einen Test, der in der CI fehlschlägt, gibt es dafür
 * nicht, weil das BMF ein Jahr ohne neues Schreiben verlängern kann (2022).
 */
import { upcomingMissingYears } from "../../packages/core/src/jahressperre.ts";
import { befund, type Ergebnis, SKILL_JAHRESWERTE, zusammen } from "./abruf.ts";

export interface YearStartState {
  today: Date;
  /** Jahre mit PAP, `LOHNSTEUER_JAHRE` (packages/core/src/lohnsteuer/index.ts) */
  papYears: readonly number[];
  /** Jahre mit Sozialversicherungswerten, `SOZIALVERSICHERUNG_JAHRE` (packages/core/src/sozialversicherung/index.ts) */
  svYears: readonly number[];
  /** Jahre mit Auslandspauschalen, `AUSLANDSPAUSCHALEN_JAHRE` (packages/core/src/auslandspauschalen.ts) */
  auslandYears: readonly number[];
}

export function checkYearStart(state: YearStartState): Ergebnis {
  return zusammen([
    ...upcomingMissingYears(state.today, state.papYears).map((year) =>
      befund({
        schluessel: `pap-${year}-fehlt`,
        titel: `Lohnsteuer-PAP ${year} fehlt in Haben`,
        text: [
          `Haben hat noch keinen PAP ${year} (\`PAP_JAHRE\` in \`packages/core/src/lohnsteuer/index.ts\`). Ab dem 1. Januar ${year} rechnet Haben ohne ihn keine Lohnsteuer, und der Jahreswechsel-Test in \`packages/core/src/lohnsteuer/lohnsteuer.test.ts\` schlägt in der CI fehl.`,
          "",
          `Ist der PAP beim BMF-Steuerrechner schon erschienen, steht dazu ein eigenes Issue \`[jahreswerte:pap-${year}]\`. Sonst bleibt dieses offen, bis er erscheint; ein Entwurf des BMF reicht nicht. Schritte in [Skill jahreswerte, „Lohnsteuer: PAP“](${SKILL_JAHRESWERTE}#lohnsteuer-pap).`,
        ].join("\n"),
      }),
    ),
    ...upcomingMissingYears(state.today, state.svYears).map((year) =>
      befund({
        schluessel: `sv-${year}-fehlt`,
        titel: `Minijob-Werte ${year} fehlen in Haben`,
        text: [
          `Haben hat noch keine Werte ${year} (\`SV_JAHRE\` in \`packages/core/src/sozialversicherung/index.ts\`). Ab dem 1. Januar ${year} rechnet Haben ohne sie keine Minijob-Abgaben, und der Jahreswechsel-Test in \`packages/core/src/sozialversicherung/sozialversicherung.test.ts\` schlägt in der CI fehl.`,
          "",
          `Ist die Sozialversicherungsrechengrößen-Verordnung schon auf gesetze-im-internet.de, steht dazu ein eigenes Issue \`[jahreswerte:sv-${year}]\`. Schritte in [Skill jahreswerte, „Sozialversicherung“](${SKILL_JAHRESWERTE}#sozialversicherung).`,
        ].join("\n"),
      }),
    ),
    ...upcomingMissingYears(state.today, state.auslandYears).map((year) =>
      befund({
        schluessel: `ausland-${year}-fehlt`,
        titel: `Auslandspauschalen ${year} fehlen in Haben`,
        text: [
          `Haben hat noch keine Pauschbeträge für Verpflegungsmehraufwendungen im Ausland für ${year} (\`SCHREIBEN\` in \`packages/core/src/auslandspauschalen.ts\`). Ab dem 1. Januar ${year} bietet die Verpflegungspauschale dann nur das Inland an.`,
          "",
          `Das BMF macht sie meist im November oder Dezember bekannt („Steuerliche Behandlung von Reisekosten und Reisekostenvergütungen bei betrieblich und beruflich veranlassten Auslandsreisen ab 1. Januar ${year}“). Verlängert es die Beträge des Vorjahres, ohne ein neues Schreiben (wie 2022), gilt die Tabelle des Vorjahres mit dieser Fundstelle. Schritte in [Skill jahreswerte, „Auslandspauschalen“](${SKILL_JAHRESWERTE}#auslandspauschalen).`,
        ].join("\n"),
      }),
    ),
  ]);
}
