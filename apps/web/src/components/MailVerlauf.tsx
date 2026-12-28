import { formatDateTime } from "../lib/format.ts";
import { AttachmentNames } from "./AttachmentNames.tsx";
import { OutcomeStatus } from "./Status.tsx";
import { TrimmedList } from "./TrimmedList.tsx";

interface Versand {
  id: string;
  recipient: string;
  ok: boolean;
  error: string | null;
  sentFolder: string | null;
  sentFolderError: string | null;
  attachments: string[];
  createdAt: Date;
  /** Zahlungserinnerung, die Haben vorbereitet hat (#4064) */
  vorbereitet?: boolean;
}

/** Bisherige E-Mails zu einem Beleg oder Kunden aus dem Protokoll, mit Ergebnis und Anhängen */
export function MailVerlauf<T extends Versand>({ mails, titel }: { mails: T[]; titel: (mail: T) => string }) {
  if (mails.length === 0) {
    return (
      <p className="small muted" style={{ margin: 0 }}>
        Noch nicht per E-Mail versendet.
      </p>
    );
  }
  const zeile = (m: T) => (
    <div key={m.id} className="history-row">
      <div style={{ minWidth: 0, overflowWrap: "anywhere" }}>
        {titel(m)} an {m.recipient}
        <span className="small muted" style={{ display: "block" }}>
          {formatDateTime(m.createdAt)}
          {m.vorbereitet && " · von Haben vorbereitet"}
          {!m.ok && ` · ${m.error}`}
          {m.ok && m.sentFolder && ` · abgelegt in „${m.sentFolder}“`}
          {m.ok && m.sentFolderError && ` · ${m.sentFolderError}`}
        </span>
        <AttachmentNames names={m.attachments} />
      </div>
      <OutcomeStatus ok={m.ok}>{m.ok ? "Gesendet" : "Fehlgeschlagen"}</OutcomeStatus>
    </div>
  );
  return <TrimmedList items={mails} noun="E-Mails" title="Bisherige E-Mails" renderItem={zeile} />;
}
