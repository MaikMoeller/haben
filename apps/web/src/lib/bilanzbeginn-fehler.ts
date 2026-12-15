import { parseEuro } from "@haben/core";
import type { BilanzKorrektur, BilanzSaldo } from "../components/BilanzbeginnZeilen.tsx";

/** Feldfehler vor der fachlichen Serverprüfung, in derselben Reihenfolge wie das Formular. */
export function bilanzbeginnFehler(balances: BilanzSaldo[], corrections: BilanzKorrektur[]) {
  const errors: Record<string, string | null> = {};
  const seen = new Set<string>();
  const betrag = (value: string) => {
    const n = parseEuro(value);
    return n === null || Math.abs(n) > 100_000_000_00 ? "Trag einen gültigen Eurobetrag mit höchstens zwei Nachkommastellen ein." : null;
  };
  for (const [i, r] of balances.entries()) {
    errors[`konto-${i}`] = !/^\d{4}$/.test(r.account)
      ? "Trag eine vierstellige Kontonummer ein."
      : seen.has(r.account)
        ? "Dieses Konto kommt bereits vor."
        : null;
    seen.add(r.account);
    errors[`saldo-${i}`] = betrag(r.saldo);
  }
  for (const [i, r] of corrections.entries()) {
    errors[`position-${i}`] = r.bezeichnung.trim().length < 3 ? "Benenne die Übergangsposition." : null;
    errors[`korrektur-${i}`] = betrag(r.betrag);
    errors[`grund-${i}`] = r.begruendung.trim().length < 10 ? "Beschreibe die bisherige EÜR-Behandlung und den Grund der Korrektur." : null;
  }
  return errors;
}
