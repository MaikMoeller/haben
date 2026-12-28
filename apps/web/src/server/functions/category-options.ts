import { type ExpenseCategory, kategorieMitKonto, type Kontenrahmen } from "@haben/core";

/** Kategorien zur Auswahl, die Bezeichnung mit der Nummer des Kontos im Kontenrahmen der Firma (#1438) */
export const categoryOptions = (kontenrahmen: Kontenrahmen, categories: readonly ExpenseCategory[]) =>
  categories.map((value) => ({ value, label: kategorieMitKonto(kontenrahmen, value) }));
