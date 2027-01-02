import { DirektNotiz } from "./-bank-zuordnung-notiz.tsx";
import { auszugName } from "../../lib/kontoauszug.ts";
import { DIRECT_BOOKINGS, formatEuro, istDirektbuchung, mitEigenemKonto } from "@haben/core";
import { Link, getRouteApi } from "@tanstack/react-router";
import { type ReactNode, useRef, useState } from "react";
import { vorschlagTitel } from "../../components/DirektVorschlag.ts";
import { useGbrPartnerFeld } from "../../components/GbrPartnerSelect.tsx";
import { FactRows, MatchSummary } from "../../components/MatchSummary.tsx";
import { NewTabLink } from "../../components/NewTabLink.tsx";
import { UploadButton } from "../../components/UploadButton.tsx";
import { BuchungLinks, VorgangLink, vorgangZumBeleg } from "../../components/Ledger.tsx";
import { formatDate, formatDateTime } from "../../lib/format.ts";
import { type Allocation, type Data, type Detail, itemLabel, zuordnungText } from "./-bank-daten.ts";
import { type OffeneVorschau, VorschauKnopf, ZuordnungVorschau } from "./-bank-zuordnung-vorschau.tsx";

/*
 * Anzeigeteile der Zuordnung eines Bankumsatzes (AllocationPanel in -bank-zuordnung.tsx): Kopf mit dem Umsatz, die
 * bisherigen Zuordnungen, der beste Treffer und der Vorschlag ohne Rechnung.
 */

const appRoute = getRouteApi("/_app");

type Direct = NonNullable<Detail["direct"]>;
type Counterpart = NonNullable<Direct["counterpart"]>;

/** Der gewählte Umsatz: in der Kopfleiste Name und Betrag, darunter seine Angaben in Zeilen; was fehlt, entfällt */
export function UmsatzKopf({
  tx,
  konto,
  vonHand = null,
  auszug = null,
}: {
  tx: Detail["transaction"];
  konto?: string | undefined;
  vonHand?: Detail["vonHand"] | null;
  auszug?: Detail["auszug"] | null;
}) {
  const storno = vonHand && (vonHand.stornoVon ? "Storno, " : vonHand.storniert ? "storniert, " : "");
  return (
    <section aria-label="Umsatzdetails" className="tx-detail">
      <div className="tx-detail-kopf">
        <h2>{tx.counterpartyName || "–"}</h2>
        <span className={tx.amount > 0 ? "amount zugang" : "amount"}>
          {tx.amount > 0 ? "+" : "−"}
          {formatEuro(Math.abs(tx.amount))}
        </span>
      </div>
      <div className="tx-fakten">
        <FactRows
          rows={[
            ["Konto", konto],
            ["Datum", formatDate(tx.bookingDate)],
            ["Wertstellung", tx.valueDate && tx.valueDate !== tx.bookingDate && formatDate(tx.valueDate)],
            ["Zweck", tx.purpose],
            ["IBAN", tx.counterpartyIban?.replace(/(.{4})/g, "$1 ").trim()],
            ["Referenz", tx.bankReference],
            ["Von Hand", vonHand && `${storno}eingetragen ${formatDateTime(vonHand.createdAt)}`],
            ["Fundstelle", vonHand?.reference],
            [
              "Kontoauszug",
              auszug && (
                <Link to="/bank/auszuege" search={{ konto: auszug.bankAccountId }}>
                  {auszugName(auszug)}
                  {auszug.lockedAt ? "" : ", Entwurf"}
                </Link>
              ),
            ],
            ["Noch offen", tx.open !== 0 && tx.open !== tx.amount && formatEuro(Math.abs(tx.open))],
          ]}
        />
      </div>
    </section>
  );
}

/** Teile einer Aufteilung werden nur zusammen aufgehoben: Knopf nur am ersten Teil */
function ersteTeile(allocations: Allocation[]): Set<string> {
  const firstOfSplit = new Set<string>();
  const seenSplits = new Set<string>();
  for (const a of allocations) {
    if (a.splitId && !seenSplits.has(a.splitId)) {
      seenSplits.add(a.splitId);
      firstOfSplit.add(a.id);
    }
  }
  return firstOfSplit;
}

export function ZuordnungenListe({
  allocations,
  gesellschaft,
  busy,
  onBeleg,
  onAufheben,
  onNotiz,
}: {
  allocations: Allocation[];
  gesellschaft: boolean;
  busy: boolean;
  onBeleg: (id: string, file: File) => void;
  onAufheben: (a: Allocation) => void;
  onNotiz: (id: string, note: string) => Promise<boolean>;
}) {
  // Je Öffnen ein neuer Lauf: Wer gleich nach Escape wieder öffnet, ersetzt den hinausfahrenden Dialog (wie overlayRun)
  const [vorschau, setVorschau] = useState<(OffeneVorschau & { lauf: number }) | null>(null);
  const lauf = useRef(0);
  if (allocations.length === 0) return null;
  const firstOfSplit = ersteTeile(allocations);
  return (
    <div className="stack" style={{ gap: 8 }}>
      <div className="section-label">Zugeordnet</div>
      {allocations.map((a) => (
        <div key={a.id} className="history-row">
          <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
            <ZuordnungName a={a} gesellschaft={gesellschaft} />
            <span className="small muted">
              {a.reversed ? "aufgehoben" : a.splitId ? `${a.amount < 0 ? "−" : "+"}${formatEuro(Math.abs(a.amount))}` : formatEuro(Math.abs(a.amount))}
              {a.splitId ? " · Teil einer Aufteilung" : ""}
              {a.automatisch ? " · automatisch zugeordnet" : ""}
              {a.reassignsId && a.date && ` · neu zugeordnet zum ${formatDate(a.date)}`}
            </span>
            {a.buchungen.length > 0 && (
              <span className="small">
                <BuchungLinks buchungen={a.buchungen} />
              </span>
            )}
            {a.category === "steuerfrei" && (
              <div className="stack" style={{ gap: 4, alignItems: "flex-start", marginTop: 4 }}>
                {a.files.map((file) => (
                  <NewTabLink key={file.id} className="small" style={{ overflowWrap: "anywhere" }} href={`/api/bankbeleg/${file.id}`}>
                    {file.filename}
                  </NewTabLink>
                ))}
                {!a.reversed && (
                  <UploadButton
                    className="btn btn-sm"
                    inputLabel="Externer Beleg"
                    accept="application/pdf"
                    disabled={busy}
                    onFiles={([file]) => file && onBeleg(a.id, file)}
                  >
                    Beleg hochladen (PDF)
                  </UploadButton>
                )}
              </div>
            )}
          </div>
          {/* Knöpfe am Ende der Zeile: erst Aufheben, dann der Symbolknopf (DESIGN.md › Reihenfolge der Knöpfe) */}
          <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
            {!a.reversed && (!a.splitId || firstOfSplit.has(a.id)) && (
              <button type="button" className="btn btn-sm btn-danger" onClick={() => onAufheben(a)} disabled={busy}>
                {a.splitId ? "Aufteilung aufheben" : "Aufheben"}
              </button>
            )}
            <VorschauKnopf a={a} titel={zuordnungText(a, gesellschaft)} onOpen={(offen) => setVorschau({ ...offen, lauf: ++lauf.current })} />
          </div>
          {istDirektbuchung(a) && <DirektNotiz note={a.note} aenderbar={!a.reversed} busy={busy} onSave={(note) => onNotiz(a.id, note)} />}
        </div>
      ))}
      {vorschau && <ZuordnungVorschau key={vorschau.lauf} offen={vorschau} onClose={() => setVorschau((akt) => (akt?.lauf === vorschau.lauf ? null : akt))} />}
    </div>
  );
}

/** Text der Zuordnung; mit Rechnung oder Beleg ein Link dorthin (#2187), aufgehoben durchgestrichen */
function ZuordnungName({ a, gesellschaft }: { a: Allocation; gesellschaft: boolean }) {
  const rolle = appRoute.useRouteContext().user.role;
  const ziel = vorgangZumBeleg(a);
  const text = zuordnungText(a, gesellschaft);
  return (
    <span style={{ textDecoration: a.reversed ? "line-through" : undefined }}>
      {ziel ? (
        <VorgangLink vorgang={ziel} rolle={rolle}>
          {text}
        </VorgangLink>
      ) : (
        text
      )}
    </span>
  );
}

/** `gegenpartei`: Name am Umsatz; heißt der Lieferant des Belegs anders, steht er dabei */
export function BesterTreffer({ best, gegenpartei }: { best: Detail["suggestions"][number]; gegenpartei: string | null }) {
  const { item } = best;
  return (
    <MatchSummary
      label="Vorschlag"
      title={item.type === "document" ? `Beleg ${item.number || item.partyName}` : itemLabel(item)}
      rows={[
        ["Lieferant", item.type === "document" && item.number && item.partyName !== gegenpartei && item.partyName],
        [
          item.type === "ustva" && item.open >= 0 ? "Erstattung ab" : "Fällig",
          item.type === "ustva" ? formatDate(item.date) : item.dueDate && formatDate(item.dueDate),
        ],
        ["Offen", formatEuro(Math.abs(item.open))],
      ]}
      reasons={[...(item.type === "ustva" ? [] : [`Vom ${formatDate(item.date)}`]), ...best.reasons]}
      note={
        item.type === "invoice"
          ? "Deckt die Zahlung den offenen Betrag, gilt die Rechnung als bezahlt (Bank an Forderungen). Bei Ist-Versteuerung wird die Umsatzsteuer anteilig mit der Zahlung fällig."
          : item.type === "ustva"
            ? `Bucht wie „${DIRECT_BOOKINGS.ustVorauszahlung}“ auf die Umsatzsteuer-Vorauszahlungen, mit Bezug auf die Voranmeldung.`
            : "Bucht Verbindlichkeiten an Bank."
      }
    />
  );
}

/** `aktion`: Der Vorschlag steht allein da, sein Knopf ist der Hauptknopf mit dem Menü der übrigen Wege */
export function DirektVorschlagKarte({
  direct,
  aktion,
  directKinds,
  busy,
  partners,
  onTransit,
}: {
  direct: Direct;
  aktion?: ((knopf: ReactNode) => ReactNode) | undefined;
  directKinds: Data["directKinds"];
  busy: boolean;
  partners: Data["gbrPartners"];
  onTransit: (counterpart: Counterpart, partnerNumber?: number) => void;
}) {
  const { kontenrahmen } = appRoute.useRouteContext();
  const counterpart = direct.counterpart;
  // Mit eigenem Konto steht dessen Nummer da, nicht die der Buchungsart
  const buchungsart = directKinds.find((k) => k.value === direct.kind);
  const partner = useGbrPartnerFeld(partners);
  const knopf = (
    <button type="submit" className={aktion ? "btn btn-primary" : "btn"} disabled={busy}>
      Beide Seiten als Geldtransit buchen
    </button>
  );
  return (
    <div className="stack" style={{ gap: 10 }}>
      <MatchSummary
        label={direct.regel ? "Regel" : "Vorschlag"}
        title={
          counterpart
            ? `Geldtransit mit ${counterpart.kontoName}`
            : (vorschlagTitel(direct, kontenrahmen) ??
              (direct.ownAccount ? mitEigenemKonto(buchungsart?.name ?? "", direct.ownAccount) : (buchungsart?.label ?? "")))
        }
        reasons={direct.reasons}
      />
      {direct.regel && (
        <p className="small muted" style={{ margin: 0 }}>
          Eigene Buchungsregel.{" "}
          <Link to="/einstellungen" search={{ bereich: "buchungsregeln" }}>
            In den Einstellungen bearbeiten
          </Link>
        </p>
      )}
      {counterpart && (
        <>
          <form
            ref={partner.form}
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              if (partner.check()) onTransit(counterpart, partner.partnerNumber);
            }}
          >
            {partner.feld}
            {aktion ? aktion(knopf) : knopf}
          </form>
          <span className="small muted">
            Geld zwischen deinen eigenen Konten: Gegenbuchung vom {formatDate(counterpart.bookingDate)} über {formatEuro(Math.abs(counterpart.amount))} auf dem
            Konto {counterpart.kontoName}
            {counterpart.payoutIds?.length ? ` (Auszahlung aus ${counterpart.payoutIds.length + 1} Teilen)` : ""}; alles wird in einem Schritt zugeordnet.
            {counterpart.belegDort && ` Den Beleg zum Einkauf ordnest du der Zahlung im Konto ${counterpart.kontoName} zu.`}
          </span>
        </>
      )}
    </div>
  );
}
