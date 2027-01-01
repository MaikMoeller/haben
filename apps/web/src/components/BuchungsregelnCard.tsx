import { buchungsregelBedingungText } from "@haben/core";
import { useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { useAction } from "../lib/use-action.ts";
import {
  deleteBuchungsregelFn,
  dupliziereBuchungsregelFn,
  type getBuchungsregeln,
  saveBuchungsregelFn,
  setBuchungsregelAktivFn,
  sortiereBuchungsregelnFn,
} from "../server/functions/buchungsregeln.ts";
import { ButtonTip } from "./ButtonTip.tsx";
import { ConfirmDialog } from "./ConfirmDialog.tsx";
import { Icon } from "./Icon.tsx";
import { NoticeBanner } from "./NoticeBanner.tsx";
import { RegelDialog, type RegelEingabe } from "./BuchungsregelForm.tsx";

type Data = Awaited<ReturnType<typeof getBuchungsregeln>>;
type Regel = Data["regeln"][number];
/** Einstellungen › Buchungsregeln (#4497): eigene Regeln für Vorschläge im Bankabgleich */
export function BuchungsregelnCard({ data }: { data: Data }) {
  const router = useRouter();
  const save = useServerFn(saveBuchungsregelFn);
  const setzeRegelAktiv = useServerFn(setBuchungsregelAktivFn);
  const remove = useServerFn(deleteBuchungsregelFn);
  const dupliziere = useServerFn(dupliziereBuchungsregelFn);
  const sortiere = useServerFn(sortiereBuchungsregelnFn);
  const { busy, notice, setNotice, run } = useAction();
  const [dialog, setDialog] = useState<{ regel: Regel | null } | null>(null);
  const [removing, setRemoving] = useState<Regel | null>(null);
  const konten = new Map(data.konten.map((konto) => [konto.id, konto.name]));

  function speichern(eingabe: RegelEingabe) {
    void run(
      async () => {
        await save({ data: eingabe });
        setDialog(null);
        await router.invalidate();
      },
      dialog?.regel ? "Buchungsregel gespeichert." : "Buchungsregel angelegt.",
    );
  }

  function umschalten(regel: Regel) {
    void run(async () => {
      await setzeRegelAktiv({ data: { id: regel.id, aktiv: !regel.aktiv } });
      await router.invalidate();
    });
  }

  function duplizieren(regel: Regel) {
    void run(async () => {
      await dupliziere({ data: { id: regel.id } });
      await router.invalidate();
    }, "Buchungsregel kopiert.");
  }

  function loeschen(regel: Regel) {
    void run(async () => {
      await remove({ data: { id: regel.id } });
      if (dialog?.regel?.id === regel.id) setDialog(null);
      await router.invalidate();
    }, "Buchungsregel gelöscht.");
  }

  function verschieben(index: number, richtung: -1 | 1) {
    const neu = [...data.regeln];
    const [regel] = neu.splice(index, 1);
    if (!regel) return;
    neu.splice(index + richtung, 0, regel);
    void run(async () => {
      await sortiere({ data: { ids: neu.map((eintrag) => eintrag.id) } });
      await router.invalidate();
    });
  }

  return (
    <section className="card" aria-labelledby="buchungsregeln-heading">
      <h2 id="buchungsregeln-heading">Buchungsregeln</h2>
      <p className="small muted" style={{ margin: 0, maxWidth: 760 }}>
        Eine Regel schlägt bei passenden Zahlungen eine Buchung vor. Gebucht wird erst, wenn du den Vorschlag bestätigst. Die Reihenfolge ist die Priorität: Die
        erste passende Regel gewinnt, danach gilt das Gelernte.
      </p>
      <LoeschDialog regel={removing} onClose={() => setRemoving(null)} onConfirm={loeschen} />

      {data.regeln.length === 0 ? (
        <p className="small muted" style={{ margin: 0 }}>
          Noch keine Buchungsregel.
        </p>
      ) : (
        <div>
          {data.regeln.map((regel, index) => (
            <RegelZeile
              key={regel.id}
              regel={regel}
              index={index}
              anzahl={data.regeln.length}
              konten={konten}
              busy={busy}
              onBearbeiten={() => {
                setNotice(null);
                setDialog({ regel });
              }}
              onDuplizieren={() => duplizieren(regel)}
              onUmschalten={() => umschalten(regel)}
              onLoeschen={() => setRemoving(regel)}
              onVerschieben={(richtung) => verschieben(index, richtung)}
            />
          ))}
        </div>
      )}

      <div className="actions">
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy}
          onClick={() => {
            setNotice(null);
            setDialog({ regel: null });
          }}
        >
          Neue Buchungsregel
        </button>
      </div>

      <RegelDialog dialog={dialog} data={data} busy={busy} notice={notice} onClose={() => setDialog(null)} onSave={speichern} />
      <NoticeBanner notice={notice} />
    </section>
  );
}

function LoeschDialog({ regel, onClose, onConfirm }: { regel: Regel | null; onClose: () => void; onConfirm: (regel: Regel) => void }) {
  return (
    <ConfirmDialog
      open={regel !== null}
      title={`Buchungsregel „${regel?.zielText ?? ""}“ löschen?`}
      confirmLabel="Löschen"
      danger
      onConfirm={() => regel && onConfirm(regel)}
      onClose={onClose}
    >
      <p>Die Regel schlägt danach nichts mehr vor. Bereits gebuchte Umsätze bleiben unverändert.</p>
    </ConfirmDialog>
  );
}

function RegelZeile({
  regel,
  index,
  anzahl,
  konten,
  busy,
  onBearbeiten,
  onDuplizieren,
  onUmschalten,
  onLoeschen,
  onVerschieben,
}: {
  regel: Regel;
  index: number;
  anzahl: number;
  konten: Map<string, string>;
  busy: boolean;
  onBearbeiten: () => void;
  onDuplizieren: () => void;
  onUmschalten: () => void;
  onLoeschen: () => void;
  onVerschieben: (richtung: -1 | 1) => void;
}) {
  return (
    <div className="history-row buchungsregel-zeile">
      <div style={{ display: "flex", flexDirection: "column", gap: 4, minWidth: 0 }}>
        <span style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <strong>{regel.zielText}</strong>
          {!regel.aktiv && <span className="badge">Aus</span>}
        </span>
        <span className="small muted" style={{ overflowWrap: "anywhere" }}>
          {regel.alleKonten ? "Alle Konten" : regel.kontoIds.map((id) => konten.get(id) ?? "Konto entfernt").join(", ")}
        </span>
        {regel.bedingungen.map((bedingung, index) => (
          <span key={index} className="small muted" style={{ overflowWrap: "anywhere" }}>
            {buchungsregelBedingungText(bedingung)}
            {regel.bedingungen.length > 1 && index < regel.bedingungen.length - 1 && ` ${regel.alleBedingungen ? "UND" : "ODER"}`}
          </span>
        ))}
      </div>
      <div className="actions" style={{ alignItems: "center" }}>
        <button
          type="button"
          className="btn btn-icon btn-sm"
          aria-label={`${regel.zielText} nach oben`}
          aria-disabled={busy || index === 0 || undefined}
          onClick={() => {
            if (!busy && index > 0) onVerschieben(-1);
          }}
        >
          <Icon name="arrow-up" size={16} />
          <ButtonTip>Nach oben</ButtonTip>
        </button>
        <button
          type="button"
          className="btn btn-icon btn-sm"
          aria-label={`${regel.zielText} nach unten`}
          aria-disabled={busy || index === anzahl - 1 || undefined}
          onClick={() => {
            if (!busy && index < anzahl - 1) onVerschieben(1);
          }}
        >
          <Icon name="arrow-down" size={16} />
          <ButtonTip>Nach unten</ButtonTip>
        </button>
        <button type="button" className="btn btn-icon btn-sm" disabled={busy} onClick={onBearbeiten} aria-label={`${regel.zielText} bearbeiten`}>
          <Icon name="pencil" size={16} />
          <ButtonTip>Bearbeiten</ButtonTip>
        </button>
        <button type="button" className="btn btn-icon btn-sm" disabled={busy} onClick={onDuplizieren} aria-label={`${regel.zielText} duplizieren`}>
          <Icon name="duplicate" size={16} />
          <ButtonTip>Duplizieren</ButtonTip>
        </button>
        <button
          type="button"
          className="btn btn-icon btn-sm"
          disabled={busy}
          onClick={onUmschalten}
          aria-label={`${regel.zielText} ${regel.aktiv ? "deaktivieren" : "aktivieren"}`}
        >
          <Icon name={regel.aktiv ? "pause" : "play"} size={16} />
          <ButtonTip>{regel.aktiv ? "Deaktivieren" : "Aktivieren"}</ButtonTip>
        </button>
        <button type="button" className="btn btn-icon btn-sm btn-danger" disabled={busy} onClick={onLoeschen} aria-label={`${regel.zielText} löschen`}>
          <Icon name="trash" size={16} />
          <ButtonTip>Löschen</ButtonTip>
        </button>
      </div>
    </div>
  );
}
