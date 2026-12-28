import { formatEuro } from "@haben/core";
import { Link } from "@tanstack/react-router";
import { rechargeAmount, rechargeInvoiceName, rechargeTitle } from "../lib/weiterberechnung.ts";
import type { getDocumentDetail } from "../server/functions/documents.ts";
import { type ActionMenuItem, MoreActionsMenu } from "./MoreActionsMenu.tsx";
import { Status } from "./Status.tsx";

export type Weiterberechnung = NonNullable<Awaited<ReturnType<typeof getDocumentDetail>>["weiterberechnung"]>;
export type Zeile = Weiterberechnung["recharges"][number];

/** ID des Menüknopfs einer Zeile: Nach „Abbrechen“ im Formular geht der Fokus dorthin zurück */
export const menuId = (zeile: Zeile) => `weiterberechnung-${zeile.id}`;

/** Die Rechnung, auf der ein Posten steht. Einen Entwurf sieht die Steuerberatung nicht, deshalb dort ohne Link */
export function RechnungsLink({ zeile, inhaber }: { zeile: Zeile; inhaber: boolean }) {
  const name = rechargeInvoiceName(zeile);
  if (!zeile.invoiceId || (zeile.invoiceStatus === "draft" && !inhaber)) return name;
  return (
    <Link to="/rechnungen/$id" params={{ id: zeile.invoiceId }}>
      {name}
    </Link>
  );
}

function Stand({ zeile, entfallen }: { zeile: Zeile; entfallen: boolean }) {
  if (!zeile.invoiceId) return <Status edge>{entfallen ? "Entfallen" : "Offen"}</Status>;
  if (zeile.invoiceStatus !== "draft")
    return (
      <Status tone="ok" edge>
        Abgerechnet
      </Status>
    );
  return (
    <Status draft edge>
      Entwurf
    </Status>
  );
}

/** Eine Weiterberechnung: Kunde und Posten, darunter Kostenanteil, Verkaufspreis und ihre Rechnung, rechts Stand und Knöpfe, solange sie offen ist */
export function WeiterberechnungZeile({
  zeile,
  entfallen,
  inhaber,
  schreiben,
  gesperrt,
  formularOffen,
  aendern,
  loeschen,
  abrechnen,
}: {
  zeile: Zeile;
  /** Beleg storniert: Offenes lässt sich nicht mehr abrechnen */
  entfallen: boolean;
  inhaber: boolean;
  /** „Rechnungen schreiben“ ist eingeschaltet, nur dann lässt sich abrechnen */
  schreiben: boolean;
  gesperrt: boolean;
  /** Ein anderes Formular der Karte ist offen: Ändern schlösse es samt Eingaben */
  formularOffen: boolean;
  aendern: () => void;
  loeschen: () => void;
  abrechnen: () => void;
}) {
  const name = `${rechargeTitle(zeile)} an ${zeile.contactName}`;
  const punkte: ActionMenuItem[] = [
    {
      key: "aendern",
      label: "Ändern",
      disabled: gesperrt || formularOffen,
      ...(formularOffen ? { hinweis: "Erst das offene Formular speichern oder abbrechen" } : {}),
      onSelect: aendern,
    },
    { key: "entfernen", label: "Entfernen", danger: true, trenner: true, disabled: gesperrt, onSelect: loeschen },
  ];
  return (
    <div className="history-row">
      <div style={{ minWidth: 0, flex: "1 1 300px", overflowWrap: "anywhere" }}>
        <div>
          <strong>{zeile.contactName}</strong> · {rechargeTitle(zeile)}
        </div>
        <div className="small muted">
          Kostenanteil <span className="amount">{formatEuro(zeile.costCents)}</span> · Verkaufspreis{" "}
          <span className="amount">{formatEuro(rechargeAmount(zeile))}</span> netto
        </div>
        {/* Auf einer Rechnung fehlen die Knöpfe; die Zeile sagt, wo es weitergeht (DESIGN.md › Gesperrte Knöpfe) */}
        {zeile.invoiceId && (
          <div className="small">
            <RechnungsLink zeile={zeile} inhaber={inhaber} />
            {inhaber && !entfallen && (
              <span className="muted">: zum Ändern {zeile.invoiceStatus === "draft" ? "den Entwurf löschen" : "die Rechnung stornieren"}</span>
            )}
          </div>
        )}
      </div>
      <Stand zeile={zeile} entfallen={entfallen} />
      {inhaber && !zeile.invoiceId && (
        <div className="actions">
          {entfallen ? (
            <button type="button" className="btn btn-sm btn-danger" disabled={gesperrt} onClick={loeschen} aria-label={`${name} entfernen`}>
              Entfernen
            </button>
          ) : (
            <>
              {schreiben && (
                <button type="button" className="btn btn-sm" disabled={gesperrt} onClick={abrechnen} aria-label={`${name} abrechnen`}>
                  Abrechnen
                </button>
              )}
              <MoreActionsMenu id={menuId(zeile)} label={`Aktionen für ${name}`} ghost items={punkte} />
            </>
          )}
        </div>
      )}
    </div>
  );
}
