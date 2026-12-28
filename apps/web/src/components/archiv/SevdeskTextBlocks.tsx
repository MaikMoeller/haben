import { Link, useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { type Notice, useAction } from "../../lib/use-action.ts";
import { useFokusNachSperre } from "../../lib/use-fokus-nach-sperre.ts";
import { takeOverSevdeskTextBlockList } from "../../server/functions/sevdesk-textbausteine.ts";
import { FormattedText } from "../FormattedText.tsx";
import { NoticeBanner } from "../NoticeBanner.tsx";
import { Status } from "../Status.tsx";
import type { MigrationData } from "./migration-quellen.ts";

type Row = MigrationData["sevdeskTextBlocks"][number];

const KIND_LABEL = { kopf: "Kopftext", fuss: "Fußtext" } as const;

/** Nichts angelegt heißt: Alles Gewählte war schon übernommen, etwa in einem anderen Fenster */
export function resultNotice(created: number): NonNullable<Notice> {
  if (created === 0) return { tone: "info", text: "Schon übernommen, nichts Neues angelegt.", fokus: true };
  return { tone: "ok", text: `${created === 1 ? "Ein Textbaustein" : `${created} Textbausteine`} angelegt.`, fokus: true };
}

/** „Kopftext · Rechnung · Vorgabe in sevDesk“ */
const angaben = (row: Row) =>
  [KIND_LABEL[row.kind], row.objectType === "alle" ? "alle Belegarten" : row.objectType, row.main && "Vorgabe in sevDesk"].filter(Boolean).join(" · ");

/**
 * Kopf- und Fußtexte aus sevDesk als Textbausteine (docs/sevdesk.md, #3775): Übernommen wird nur, was angehakt ist, und
 * nichts davon als Standard. Schon Übernommenes bleibt, wie es in Haben steht.
 */
export function SevdeskTextBlocks({ rows, importing, sicherung }: { rows: Row[]; importing: boolean; sicherung: boolean }) {
  const router = useRouter();
  const takeOver = useServerFn(takeOverSevdeskTextBlockList);
  const action = useAction();
  useFokusNachSperre(action.busy);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const open = rows.filter((row) => row.status === "neu");
  // Ein neuer Abruf kann eine gewählte Vorlage aus der Liste nehmen
  const chosen = open.filter((row) => picked.has(row.externalId));

  const toggle = (id: string, on: boolean) => setPicked((prev) => new Set(on ? [...prev, id] : [...prev].filter((p) => p !== id)));
  const submit = () =>
    action.run(async () => {
      const { created } = await takeOver({ data: { sevIds: chosen.map((row) => row.externalId) } });
      setPicked(new Set());
      await router.invalidate({ sync: true });
      action.setNotice(resultNotice(created));
    });

  return (
    <section className="card stack" aria-labelledby="sevdesk-text-blocks-heading">
      <h2 id="sevdesk-text-blocks-heading" style={{ margin: 0 }}>
        Kopf- und Fußtexte übernehmen
      </h2>
      <p className="small muted" style={{ margin: 0 }}>
        Wähle, welche Texte aus sevDesk <Link to="/textbausteine">Textbausteine</Link> werden. Keiner wird von selbst Standard einer Belegart; das legst du dort
        fest. Platzhalter von sevDesk bleiben als Text stehen; ersetze sie danach im Textbaustein. Vorlagen für E-Mails und Signaturen bleiben im Archiv.
      </p>
      <div className="table">
        {rows.map((row) => (
          <TextRow
            key={row.externalId}
            row={row}
            selected={picked.has(row.externalId)}
            disabled={action.busy || importing}
            onSelect={(on) => toggle(row.externalId, on)}
          />
        ))}
      </div>
      <NoticeBanner notice={action.notice} />
      {action.notice?.tone === "ok" && (
        <p className="small" style={{ margin: 0 }}>
          <Link to="/textbausteine">Zu den Textbausteinen</Link>
        </p>
      )}
      {importing && open.length > 0 && (
        <p className="small" role="status" style={{ margin: 0 }}>
          Die Texte lassen sich übernehmen, sobald {sicherung ? "die Übernahme" : "der Abruf"} aus sevDesk fertig ist.
        </p>
      )}
      {open.length > 0 && (
        <div className="actions" style={{ justifyContent: "space-between", flexWrap: "wrap" }}>
          <div className="actions" style={{ alignItems: "center" }}>
            <button type="button" className="btn" onClick={() => setPicked(new Set(open.map((row) => row.externalId)))} disabled={action.busy || importing}>
              Alle auswählen
            </button>
            <span className="small muted" aria-live="polite">
              {chosen.length} ausgewählt
            </span>
          </div>
          <button type="button" className="btn btn-primary" onClick={submit} disabled={action.busy || importing || chosen.length === 0}>
            {action.busy ? "Übernehme …" : "Als Textbausteine übernehmen"}
          </button>
        </div>
      )}
    </section>
  );
}

function TextRow({ row, selected, disabled, onSelect }: { row: Row; selected: boolean; disabled: boolean; onSelect: (on: boolean) => void }) {
  return (
    <div className="table-row" style={{ display: "grid", gridTemplateColumns: "28px minmax(0, 1fr)", alignItems: "start", paddingBlock: 12 }}>
      <div>
        {row.status === "neu" && (
          <input
            type="checkbox"
            className="row-check"
            aria-label={`${row.name}, ${angaben(row)}, übernehmen`}
            checked={selected}
            disabled={disabled}
            onChange={(event) => onSelect(event.target.checked)}
          />
        )}
      </div>
      <div style={{ minWidth: 0 }}>
        <div style={{ display: "flex", flexWrap: "wrap", gap: "4px 12px", justifyContent: "space-between" }}>
          <span style={{ fontWeight: 500, overflowWrap: "anywhere" }}>{row.name || "Ohne Bezeichnung"}</span>
          {row.status !== "neu" && (
            <div style={{ marginLeft: "auto", maxWidth: "100%" }}>
              {row.status === "vorhanden" ? (
                <Status tone="ok" inline edge>
                  Übernommen
                </Status>
              ) : (
                <Status tone={row.text ? "warn" : "neutral"} emphasis={row.text ? "notice" : undefined} detail={row.grund} inline edge>
                  {row.text ? "Von Hand" : "Nicht nötig"}
                </Status>
              )}
            </div>
          )}
        </div>
        <div className="small muted">{angaben(row)}</div>
        {row.text && (
          <div className="small" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", marginTop: 4 }}>
            <FormattedText text={row.text} />
          </div>
        )}
        {row.placeholders.length > 0 && (
          <div className="small muted" style={{ marginTop: 4, overflowWrap: "anywhere" }}>
            Platzhalter von sevDesk: <span className="mono">{row.placeholders.join(" ")}</span>
          </div>
        )}
      </div>
    </div>
  );
}
