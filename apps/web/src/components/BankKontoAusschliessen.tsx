import { useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useAction } from "../lib/use-action.ts";
import { formatDate } from "../lib/format.ts";
import { excludeBankAccount, includeBankAccount } from "../server/functions/bank-verbindungen.ts";
import { ConfirmDialog } from "./ConfirmDialog.tsx";
import type { ActionMenuItem } from "./MoreActionsMenu.tsx";
import { NoticeBanner } from "./NoticeBanner.tsx";

/**
 * Bankkonto ausschließen (#462, #580): ein Konto, das nicht zu dieser Firma gehört (etwa das einer zweiten Firma aus
 * demselben Bankzugang) oder versehentlich angelegt wurde. Es verschwindet aus Abgleich und Vorschlägen und wird nicht mehr
 * abgerufen; gelöscht wird nichts. Geht nur ohne wirksame Zuordnung, Verrechnung oder Ausbuchung.
 */

const iban = (value: string | null) => (value ? value.replace(/(.{4})/g, "$1 ").trim() : "");

export const AUSSCHLUSS_HINWEIS = "Haben aktualisiert die Konten …";

/** Menüpunkt an der Zeile des Kontos; ohne `ausschliessen` gesperrt, solange ein Ausschluss noch läuft. Den Grund nennt die Zeile */
export function ausschlussMenuePunkt(id: string, zeile: string, ausschliessen: ((id: string) => void) | null): ActionMenuItem {
  return {
    key: "ausschliessen",
    label: "Konto ausschließen …",
    disabled: !ausschliessen,
    beschreibung: ausschliessen ? undefined : `ausschluss-grund-${zeile}`,
    onSelect: () => ausschliessen?.(id),
  };
}

/**
 * Rückfrage vor dem Ausschluss, aus `⋯` an der Zeile des Kontos auf der Seite Verbindungen (#1951). `run` gehört der Seite:
 * Der Dialog ist beim Ergebnis schon zu, eine Ablehnung meldet deshalb sie.
 */
export function KontoAusschliessenDialog({
  account,
  run,
  onClose,
}: {
  account: { id: string; name: string; iban: string | null };
  run: ReturnType<typeof useAction>["run"];
  onClose: () => void;
}) {
  const router = useRouter();
  const excludeFn = useServerFn(excludeBankAccount);
  return (
    <ConfirmDialog
      open
      title={`Konto „${account.name}“ ausschließen?`}
      confirmLabel="Konto ausschließen"
      onConfirm={() => {
        void run(async () => {
          try {
            await excludeFn({ data: { id: account.id } });
          } finally {
            // Die Seite braucht auch nach einer Ablehnung den neuen Sperrgrund vor dem nächsten Versuch.
            await router.invalidate({ sync: true });
          }
        });
      }}
      onClose={onClose}
    >
      <p>
        {account.name}
        {account.iban ? ` (${iban(account.iban)})` : ""} gehört nicht zu dieser Firma oder wurde versehentlich angelegt, etwa durch einen fehlerhaften Import.
        Das Konto verschwindet aus Bankabgleich, Vorschlägen und Übersicht und wird nicht mehr abgerufen. Ein Import in dieses Konto wird abgelehnt.
      </p>
      <p>
        Gelöscht wird nichts: Die Umsätze bleiben gespeichert, der Schritt steht im Änderungsprotokoll, und unter „Ausgeschlossene Konten“ nimmst du das Konto
        wieder auf. Im Jahresarchiv bleiben die protokollierten Änderungen mit dem Kontonamen und, falls vorhanden, der IBAN. In den Bankdateien und Stammdaten
        steht das Konto nur, wenn ein Umsatz schon einmal zugeordnet, verrechnet oder ausgebucht war.
      </p>
    </ConfirmDialog>
  );
}

export type ExcludedAccount = { id: string; name: string; iban: string | null; excludedAt: string | null; transactionCount: number };

/** Liste der ausgeschlossenen Konten zum Wiederaufnehmen; ohne ausgeschlossene Konten gibt es sie nicht */
export function ExcludedAccounts({ accounts }: { accounts: ExcludedAccount[] }) {
  const router = useRouter();
  const includeFn = useServerFn(includeBankAccount);
  const { busy, notice, run } = useAction();
  if (accounts.length === 0) return null;
  return (
    <section className="card" aria-labelledby="ausgeschlossene-konten">
      <h2 id="ausgeschlossene-konten">Ausgeschlossene Konten</h2>
      <p className="small muted" style={{ margin: "0 0 8px" }}>
        Fremde oder versehentlich angelegte Konten. Sie fehlen in Bankabgleich und Vorschlägen und werden nicht abgerufen; ihre Umsätze bleiben gespeichert. Im
        Jahresarchiv bleiben die protokollierten Änderungen mit dem Kontonamen und, falls vorhanden, der IBAN. In den Bankdateien und Stammdaten stehen nur die
        Konten, bei denen ein Umsatz schon einmal zugeordnet, verrechnet oder ausgebucht war.
      </p>
      <NoticeBanner notice={notice} />
      <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
        {accounts.map((account) => (
          <li
            key={account.id}
            className="table-row"
            style={{ display: "flex", gap: 12, alignItems: "center", justifyContent: "space-between", flexWrap: "wrap" }}
          >
            <span>
              {account.name}
              <span className="small muted">
                {" "}
                · {[iban(account.iban), `${account.transactionCount} ${account.transactionCount === 1 ? "Umsatz" : "Umsätze"}`].filter(Boolean).join(" · ")}
                {account.excludedAt ? ` · ausgeschlossen am ${formatDate(account.excludedAt)}` : ""}
              </span>
            </span>
            <button
              type="button"
              className="btn btn-sm"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  await includeFn({ data: { id: account.id } });
                  await router.invalidate();
                })
              }
            >
              {`${account.name} wieder aufnehmen`}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
