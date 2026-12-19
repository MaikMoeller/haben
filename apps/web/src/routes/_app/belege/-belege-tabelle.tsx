import type { Kontenrahmen } from "@haben/core";
import { Link } from "@tanstack/react-router";
import { DocumentStatus, SOURCE_LABEL } from "../../../components/DocumentStatus.tsx";
import { betragText, type BelegSpalte, kategorieText, lieferantText } from "../../../lib/belegliste.ts";
import { useVorschauFenster, VorschauKnopf } from "../../../components/DokumentVorschau.tsx";
import { belegBild } from "../../../lib/dokument-vorschau.ts";
import { formatDate } from "../../../lib/format.ts";
import type { getDocuments } from "../../../server/functions/documents.ts";
import { BelegFenster } from "./-beleg-fenster.tsx";
import { type Auslesung, BelegMarkierung } from "./-belege-auslesung.tsx";

type Beleg = Awaited<ReturnType<typeof getDocuments>>["documents"][number];
type Richtung = "auf" | "ab";

const richtungText = (dir: Richtung) => (dir === "ab" ? "absteigend" : "aufsteigend");

/**
 * Spaltenkopf, der sortiert: erster Klick absteigend, derselbe Kopf nochmal dreht die Richtung (#1112). Der Zustand
 * steht in der Adresse, Filter und Suche bleiben dabei stehen.
 */
function SortierKopf({ feld, text, sort, dir, klasse = "sort-head" }: { feld: BelegSpalte; text: string; sort?: BelegSpalte; dir: Richtung; klasse?: string }) {
  const aktiv = sort === feld;
  const naechste: Richtung = aktiv && dir === "ab" ? "auf" : "ab";
  return (
    <Link
      to="/belege"
      search={(prev: Record<string, unknown>) => ({ ...prev, sort: feld, dir: naechste }) as { sort: typeof feld; dir: Richtung }}
      className={aktiv ? `${klasse} aktiv` : klasse}
    >
      {text}
      {aktiv && <span aria-hidden="true">{dir === "ab" ? " ↓" : " ↑"}</span>}
      {/* Die Richtung im Namen des Links wie in BankSortierKopf, aber ohne aria-label: Das träfe in getByLabel auch
          die gleichnamigen Formularfelder (#1113) */}
      <span className="visually-hidden">{` ${richtungText(naechste)} sortieren${aktiv ? `, zurzeit ${richtungText(dir)} sortiert` : ""}`}</span>
    </Link>
  );
}

/** Eine Zeile der Belegliste; mit KI davor das Kästchen zum Neu-Auslesen */
function BelegZeile({
  doc,
  kontenrahmen,
  auslesung,
  onVorschau,
}: {
  doc: Beleg;
  kontenrahmen: Kontenrahmen;
  auslesung: Auslesung | null;
  onVorschau: (id: string, knopf: HTMLButtonElement) => void;
}) {
  return (
    <div className="doc-wrap">
      {auslesung && <BelegMarkierung id={doc.id} a={auslesung} label={lieferantText(doc)} />}
      <VorschauKnopf
        bild={belegBild(doc.id, doc.mimeType)}
        name={`${lieferantText(doc)}, ${doc.invoiceNumber || doc.filename}`}
        onOeffnen={(knopf) => onVorschau(doc.id, knopf)}
      />
      <Link to="/belege/$id" params={{ id: doc.id }} className="table-row document-cols">
        <div className="muted small">{doc.documentDate ? formatDate(doc.documentDate) : "–"}</div>
        <div style={{ display: "flex", flexDirection: "column", gap: 4, minWidth: 0 }}>
          <span className="ellipsis">{lieferantText(doc)}</span>
          <span className="small muted ellipsis">
            {doc.invoiceNumber || doc.filename}
            {doc.recurringDocumentId ? " · Dauerbeleg" : doc.extractedBy ? ` · ${SOURCE_LABEL[doc.extractedBy]}` : ""}
          </span>
        </div>
        <div className="small">
          {kategorieText(doc, kontenrahmen)}
          {doc.ownAccount && <div className="muted">{doc.ownAccount}</div>}
        </div>
        <div className="num">{betragText(doc)}</div>
        <div>
          <DocumentStatus
            status={doc.status}
            extractionStatus={doc.extractionStatus}
            cancelled={doc.cancelledOn !== null}
            cancelledOn={doc.cancelledOn}
            lockedAt={doc.lockedAt}
            uploadedAt={doc.uploadedAt}
            ausDauerbeleg={doc.recurringDocumentId !== null}
            zahlung={doc.zahlung}
            keinBeleg={doc.keinBeleg}
            abgelegtAm={doc.abgelegtAm}
            abgelegtGrund={doc.abgelegtGrund}
            inVorlage={doc.inVorlage}
            kursMonat={doc.kursMonat}
          />
        </div>
      </Link>
    </div>
  );
}

/**
 * Die Tabelle der Belege. Ohne gewählte Spalte bleibt die Reihenfolge von listDocuments: zuletzt hochgeladen zuerst
 * (#1735), wie die Navigation am Beleg; das nennt dann der Zähler über der Liste (#2117).
 */
export function BelegTabelle({
  belege,
  sort,
  dir,
  kontenrahmen,
  auslesung,
  rolle,
}: {
  belege: Beleg[];
  sort?: BelegSpalte;
  dir: Richtung;
  kontenrahmen: Kontenrahmen;
  auslesung: Auslesung | null;
  rolle: string;
}) {
  const kopf = { sort, dir };
  const fenster = useVorschauFenster(belege.map((b) => b.id));
  return (
    <div className="table">
      <div className="table-row head document-cols">
        <SortierKopf feld="datum" text="Datum" {...kopf} />
        <SortierKopf feld="lieferant" text="Lieferant" {...kopf} />
        <SortierKopf feld="kategorie" text="Kategorie" {...kopf} />
        <SortierKopf feld="brutto" text="Brutto" klasse="sort-head num" {...kopf} />
        <SortierKopf feld="status" text="Status" {...kopf} />
      </div>
      {belege.map((doc) => (
        <BelegZeile key={doc.id} doc={doc} kontenrahmen={kontenrahmen} auslesung={auslesung} onVorschau={fenster.oeffnen} />
      ))}
      <BelegFenster belege={belege} fenster={fenster} kontenrahmen={kontenrahmen} rolle={rolle} />
    </div>
  );
}
