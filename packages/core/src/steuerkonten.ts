import { ACCOUNTS, type Kontenrahmen } from "./kontenplan.ts";

const steuerkonten = (a: (typeof ACCOUNTS)[Kontenrahmen]) =>
  new Set<string>([
    ...Object.values(a.ust),
    ...Object.values(a.ustNichtFaellig),
    ...Object.values(a.vorsteuer),
    a.vorsteuerNochNichtAbziehbar,
    a.ustRc,
    a.ustRcNochNichtEntstanden,
    a.vorsteuerRc,
    ...Object.values(a.vorsteuerIge),
    ...Object.values(a.ustIge),
  ]);
const STEUERKONTEN: Record<Kontenrahmen, ReadonlySet<string>> = { SKR03: steuerkonten(ACCOUNTS.SKR03), SKR04: steuerkonten(ACCOUNTS.SKR04) };

/**
 * Ob ein Konto ein Steuerkonto ist, das Haben selbst bebucht (#484): Umsatzsteuer, auch „nicht fällig“, Vorsteuer je Satz,
 * die Zwischenkonten für noch nicht abziehbare Vorsteuer und noch nicht entstandene Steuer, § 13b und Erwerb. Steuerzeilen
 * tragen die KOST1 ihrer Erlös- oder Aufwandszeile; der DATEV-Export lässt sie dort weg.
 */
export const istSteuerkonto = (kontenrahmen: Kontenrahmen, account: string): boolean => STEUERKONTEN[kontenrahmen].has(account);
