import { type Belegart, belegartWorte } from "@haben/core";
import { useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useId, useState } from "react";
import type { EntwurfsStand, LieferscheinBezug } from "./invoice-editor-types.ts";
import { errorMessage, formatSize } from "../lib/format.ts";
import { attachDeliveryNoteFn, removeInvoiceAttachmentFn, uploadInvoiceAttachments, type AttachmentKind } from "../server/functions/invoice-attachments.ts";
import type { InvoiceDeliveryNote } from "../server/modules/rechnungen/index.ts";
import { ConfirmDialog } from "./ConfirmDialog.tsx";
import type { Aufklappen } from "./firma/EinklappAbschnitt.tsx";
import { anhaengeKurz } from "./invoice-editor-abschnitte.ts";
import { KarteOderAbschnitt } from "./KarteOderAbschnitt.tsx";
import { LieferscheinAuswahl } from "./LieferscheinAuswahl.tsx";
import { UploadButton } from "./UploadButton.tsx";
import { NewTabLink } from "./NewTabLink.tsx";

export interface AttachmentRow {
  id: string;
  filename: string;
  size: number;
}

type Message = { tone: "ok" | "info" | "danger"; text: string };

const ENTWURF_ENTFERNEN =
  "Der Anhang verschwindet aus diesem Entwurf. Nutzt sonst nichts die Datei, wird sie aus Haben gelöscht; hast du sie nur hier, lade sie vorher herunter.";

const VORLAGE_ENTFERNEN =
  "Neue Rechnungen bekommen die Datei dann nicht mehr, bestehende behalten sie. Nutzt sonst nichts die Datei, wird sie aus Haben gelöscht; hast du sie nur hier, lade sie vorher herunter.";

/** Was sich je Belegart unterscheidet: Download-Route und Wortlaut */
const KINDS = {
  rechnung: {
    heading: "Anhänge",
    empty: "Keine zusätzlichen Anhänge.",
    href: "/api/rechnungsanhang",
    removeHint: ENTWURF_ENTFERNEN,
    examples: "Etwa Lieferscheine, Stundenzettel oder Leistungsnachweise",
    lockHint:
      "Mit dem Festschreiben werden die Anhänge zusammen mit der Rechnung gesperrt. Das Rechnungsbild bleibt unverändert; ins XML kommen sie mit „Anhänge in die E-Rechnung“ unter „Rechnungsart, E-Rechnung und Sprache“.",
  },
  angebot: {
    heading: "Anhänge",
    empty: "Keine zusätzlichen Anhänge.",
    href: "/api/angebotsanhang",
    owner: "diesem Angebot",
    removeHint: ENTWURF_ENTFERNEN,
    examples: "Etwa AGB, Widerrufsbelehrung oder eine Leistungsbeschreibung",
    locked: "Mit dem Angebot festgeschrieben.",
    lockHint: "Mit dem Festschreiben werden die Anhänge zusammen mit dem Angebot gesperrt; das PDF des Angebots bleibt unverändert.",
  },
  vorlage: {
    heading: "Anhänge an jeder Rechnung",
    empty: "Keine Anhänge für jede Rechnung.",
    href: "/api/vorlagenanhang",
    owner: "dieser Vorlage",
    removeHint: VORLAGE_ENTFERNEN,
    examples: "Etwa AGB oder eine Leistungsbeschreibung",
    locked: "",
    lockHint: "Jede neue Rechnung bekommt sie als Anhänge. Verschickt Haben die Rechnung am Termin per E-Mail, gehen sie mit.",
  },
  "vorlage-naechste": {
    heading: "Anhänge an der nächsten Rechnung",
    empty: "Keine Anhänge für die nächste Rechnung.",
    href: "/api/vorlagenanhang",
    owner: "dieser Vorlage",
    removeHint: VORLAGE_ENTFERNEN,
    examples: "Etwa der Leistungsnachweis des Monats",
    locked: "",
    lockHint:
      "Nur die nächste Rechnung bekommt sie; danach stehen sie nicht mehr an der Vorlage. Verschickt Haben die Rechnung am Termin per E-Mail, gehen sie mit.",
  },
  standard: {
    heading: "Standardanhänge für Angebote",
    empty: "Keine Standardanhänge.",
    href: "/api/standardanhang",
    owner: "den Standardanhängen",
    removeHint: "Neue Angebote bekommen die Datei dann nicht mehr. Bestehende Angebote behalten sie.",
    examples: "Etwa AGB oder Widerrufsbelehrung",
    locked: "",
    lockHint:
      "Jedes neue Angebot bekommt sie als Anhänge; im Entwurf lassen sie sich dort entfernen, beim Versand sind sie vorausgewählt. Bestehende Angebote bleiben, wie sie sind.",
  },
} as const;

/**
 * Zusätzliche PDF-Anhänge einer Rechnung (#272), eines Angebots (#415) oder der Vorlage einer wiederkehrenden Rechnung (#2165),
 * dazu die Standardanhänge für Angebote in den Einstellungen. Im Entwurf hinzufügen und entfernen, nach dem Festschreiben nur noch ansehen und herunterladen. Die Dateiauswahl lädt sofort hoch, ein eigenes Formular gibt
 * es nicht: Im Editor steht der Abschnitt im Formular des Belegs, mit `aufklappen` eingeklappt und der Zahl der Dateien in der
 * Überschrift (#2457); den Zustand hält der Editor. Im Entwurf einer Rechnung mit Kunde hängt „Lieferschein anhängen“ das
 * gespeicherte PDF eines festgeschriebenen Lieferscheins an, ohne Umweg über Herunterladen und Hochladen.
 */
export function InvoiceAttachments({
  kind = "rechnung",
  art,
  ownerId,
  attachments,
  editable,
  canAdd = editable,
  aufklappen,
  stand,
  lieferschein = null,
}: {
  kind?: AttachmentKind;
  /** Belegart der Rechnung: Zu einer übernommenen Gutschrift heißen die Sätze nach ihr (#3744) */
  art?: Belegart;
  /** Rechnung, Angebot oder Vorlage; leer bei den Standardanhängen */
  ownerId?: string;
  attachments: AttachmentRow[];
  editable: boolean;
  /** Ob neue PDFs angehängt werden dürfen (bei festgeschriebenen Rechnungen nur anhängen, nie entfernen) */
  canAdd?: boolean;
  aufklappen?: Aufklappen;
  /** Im Editor der Stand, den er zeigt: Eigene Änderungen an den Anhängen führen ihn weiter, nicht die eines anderen Tabs (draft-version.ts) */
  stand?: EntwurfsStand;
  /** Nur im Entwurf einer Rechnung mit gewähltem Kunden: dann gibt es „Lieferschein anhängen“ */
  lieferschein?: LieferscheinBezug | null;
}) {
  const { wort } = belegartWorte(art);
  const text = kind === "rechnung" ? { ...KINDS.rechnung, owner: `dieser ${wort}`, locked: `Mit der ${wort} festgeschrieben.` } : KINDS[kind];
  const router = useRouter();
  const upload = useServerFn(uploadInvoiceAttachments);
  const remove = useServerFn(removeInvoiceAttachmentFn);
  const attachNote = useServerFn(attachDeliveryNoteFn);
  const [auswahl, setAuswahl] = useState(false);
  const headingId = useId();
  const hintId = useId();
  const [busy, setBusy] = useState(false);
  const [messages, setMessages] = useState<Message[]>([]);
  const [removing, setRemoving] = useState<AttachmentRow | null>(null);

  async function work(action: () => Promise<Message[]>) {
    setBusy(true);
    setMessages([]);
    const laeuft = action();
    const gelungen = laeuft.then(
      (meldungen) => meldungen.every((meldung) => meldung.tone !== "danger"),
      () => false,
    );
    if (stand) stand.anhang.current = gelungen;
    try {
      setMessages(await laeuft);
      await router.invalidate();
    } catch (error) {
      setMessages([{ tone: "danger", text: errorMessage(error) }]);
    } finally {
      if (stand?.anhang.current === gelungen) stand.anhang.current = null;
      setBusy(false);
    }
  }

  const send = (files: File[]) => {
    if (files.length === 0) return;
    void work(async () => {
      const form = new FormData();
      form.append("kind", kind);
      if (ownerId) form.append("ownerId", ownerId);
      for (const file of files) form.append("files", file);
      if (stand?.version.current) form.append("basis", stand.version.current);
      const { results, version: next } = await upload({ data: form });
      if (stand && next) stand.version.current = next;
      return results.map((r) => (r.error ? { tone: "danger" as const, text: r.error } : angehaengt(r.filename, r.duplicate, text.owner)));
    });
  };

  const onLieferschein = (note: InvoiceDeliveryNote) =>
    void work(async () => {
      const added = await attachNote({ data: { invoiceId: ownerId!, deliveryNoteId: note.id, basis: stand?.version.current ?? undefined } });
      if (stand && added.version) stand.version.current = added.version;
      lieferschein?.nummerVorschlagen(added.number);
      return [angehaengt(added.filename, added.duplicate, text.owner)];
    });

  const onRemove = (row: AttachmentRow) =>
    void work(async () => {
      const removed = await remove({ data: { kind, ownerId, id: row.id, basis: stand?.version.current ?? undefined } });
      if (stand && removed.version) stand.version.current = removed.version;
      return [{ tone: "ok", text: `${row.filename}: entfernt.` }];
    });

  if (!editable && !canAdd && attachments.length === 0) return null;

  return (
    <KarteOderAbschnitt id={headingId} titel={text.heading} kurz={anhaengeKurz(attachments.length)} aufklappen={aufklappen}>
      <ConfirmDialog
        open={removing !== null}
        title={`${removing?.filename} entfernen?`}
        confirmLabel="Entfernen"
        danger
        onConfirm={() => {
          if (removing) onRemove(removing);
        }}
        onClose={() => setRemoving(null)}
      >
        <p>{text.removeHint}</p>
      </ConfirmDialog>
      <AnhangListe label={text.heading} attachments={attachments} href={text.href} empty={text.empty} editable={editable} busy={busy} onRemove={setRemoving} />
      <AttachmentFooter
        editable={editable}
        canAdd={canAdd}
        busy={busy}
        hintId={hintId}
        examples={text.examples}
        lockHint={text.lockHint}
        locked={text.locked}
        showEmailHint={kind === "rechnung" || kind === "angebot"}
        onFiles={send}
        onLieferschein={editable && lieferschein ? () => setAuswahl(true) : undefined}
      />
      {auswahl && lieferschein && (
        <LieferscheinAuswahl
          contactId={lieferschein.contactId}
          kundeGespeichert={lieferschein.kundeGespeichert}
          onPick={onLieferschein}
          onClose={() => setAuswahl(false)}
        />
      )}
      <Meldungen messages={messages} />
    </KarteOderAbschnitt>
  );
}

/** Meldung zu einer angehängten Datei; dieselbe Datei hängt nur einmal an */
const angehaengt = (filename: string, duplicate: boolean | undefined, owner: string): Message =>
  duplicate ? { tone: "info", text: `${filename}: hängt schon an ${owner}.` } : { tone: "ok", text: `${filename}: angehängt.` };

/** Die Anhänge mit Herunterladen und, im Entwurf, Entfernen; ohne Anhänge der Satz dafür */
function AnhangListe({
  label,
  attachments,
  href,
  empty,
  editable,
  busy,
  onRemove,
}: {
  label: string;
  attachments: AttachmentRow[];
  href: string;
  empty: string;
  editable: boolean;
  busy: boolean;
  onRemove: (row: AttachmentRow) => void;
}) {
  if (attachments.length === 0) {
    return (
      <p className="small muted" style={{ margin: 0 }}>
        {empty}
      </p>
    );
  }
  return (
    <ul className="stack" style={{ gap: 8, listStyle: "none", margin: 0, padding: 0 }} aria-label={label}>
      {attachments.map((row) => (
        <li key={row.id} className="history-row">
          <NewTabLink href={`${href}/${row.id}`} style={{ minWidth: 0, overflowWrap: "anywhere" }}>
            {row.filename}
          </NewTabLink>
          <span className="small muted">
            {formatSize(row.size)}{" "}
            <a className="link-button" href={`${href}/${row.id}?download`} aria-label={`${row.filename} herunterladen`}>
              Herunterladen
            </a>
            {editable && (
              <>
                {" · "}
                <button type="button" className="link-button" disabled={busy} onClick={() => onRemove(row)} aria-label={`${row.filename} entfernen`}>
                  Entfernen
                </button>
              </>
            )}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Ergebnis der letzten Aktion, je Datei eine Zeile */
function Meldungen({ messages }: { messages: Message[] }) {
  if (messages.length === 0) return null;
  return (
    <ul className="upload-messages" aria-live="polite">
      {messages.map((m, i) => (
        <li key={i} className={`banner banner-${m.tone}`}>
          {m.text}
        </li>
      ))}
    </ul>
  );
}

/** Fußbereich der Anhang-Karte: Upload im Entwurf, Nachreichen bei festgeschriebener Rechnung oder reiner Sperr-Hinweis */
function AttachmentFooter({
  editable,
  canAdd,
  busy,
  hintId,
  examples,
  lockHint,
  locked,
  showEmailHint,
  onFiles,
  onLieferschein,
}: {
  editable: boolean;
  canAdd: boolean;
  busy: boolean;
  hintId: string;
  examples: string;
  lockHint: string;
  locked: string;
  showEmailHint: boolean;
  onFiles: (files: File[]) => void;
  /** Öffnet die Auswahl der Lieferscheine; ohne gibt es den Knopf nicht */
  onLieferschein?: () => void;
}) {
  if (editable) {
    return (
      <>
        <p id={hintId} className="small muted" style={{ margin: 0 }}>
          {examples}: nur PDF, bis 20 MB je Datei.{showEmailHint ? " Beim Versand per E-Mail wählst du, welche mitgehen." : ""} {lockHint}
        </p>
        <div className="actions">
          <UploadButton multiple accept="application/pdf,.pdf" disabled={busy} inputLabel="PDF-Anhänge auswählen" aria-describedby={hintId} onFiles={onFiles}>
            {busy ? "Wird hochgeladen …" : "PDF anhängen"}
          </UploadButton>
          {onLieferschein && (
            <button type="button" className="btn" disabled={busy} aria-describedby={hintId} onClick={onLieferschein}>
              Lieferschein anhängen
            </button>
          )}
        </div>
      </>
    );
  }
  if (canAdd) {
    return (
      <>
        <p id={hintId} className="small muted" style={{ margin: 0 }}>
          {locked} Nachgereichte PDF-Anhänge werden dauerhaft gespeichert und lassen sich nicht mehr löschen.
        </p>
        <div className="actions">
          <UploadButton multiple accept="application/pdf,.pdf" disabled={busy} inputLabel="PDF-Anhänge auswählen" aria-describedby={hintId} onFiles={onFiles}>
            {busy ? "Wird hochgeladen …" : "PDF anhängen"}
          </UploadButton>
        </div>
      </>
    );
  }
  return (
    <p className="small muted" style={{ margin: 0 }}>
      {locked}
    </p>
  );
}
