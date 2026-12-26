import { getRouteApi, useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useState, type FormEvent } from "react";
import { formatDateTime } from "../lib/format.ts";
import { EINLADBARE_ROLLEN, type EinladbareRolle, ROLLEN_LABEL } from "../lib/rollen.ts";
import { Select } from "./Select.tsx";
import { useAction } from "../lib/use-action.ts";
import { NoticeBanner } from "./NoticeBanner.tsx";
import { changeAccountFn, createInvitationFn, revokeInvitationFn, type getZugaenge } from "../server/functions/zugang.ts";
import { ConfirmDialog } from "./ConfirmDialog.tsx";
import { Field } from "./Field.tsx";
import { Status, type StatusLook } from "./Status.tsx";
import { type Account, type Aktion, ZugangZeile } from "./ZugangZeile.tsx";
import { nachPruefung } from "../lib/felder-pruefen.ts";
import { NewTabLink } from "./NewTabLink.tsx";

type Data = Extract<Awaited<ReturnType<typeof getZugaenge>>, { mode: "lokal" }>;

const INVITATION_STATUS: Record<"offen" | "eingeloest" | "zurueckgezogen" | "abgelaufen", StatusLook> = {
  offen: { text: "Offen", tone: "info" },
  eingeloest: { text: "Eingelöst", tone: "ok" },
  zurueckgezogen: { text: "Zurückgezogen" },
  abgelaufen: { text: "Abgelaufen", tone: "warn" },
};

/** Was der Zugang je Rolle darf, am Feld, an dem die Wahl fällt */
const ROLLEN_HINWEIS: Record<EinladbareRolle, string> = {
  steuerberatung:
    "Die Steuerberatung liest nur: Auswertungen, Journal, Kontenblätter, Belege und Rechnungen ansehen, Dateien, DATEV-Export und Jahresarchiv herunterladen.",
  vertrieb: "Mitarbeiter schreiben und versenden Angebote und bereiten Rechnungen als Entwurf vor, ohne Zahlungen und Buchhaltung.",
  inhaber: "Ein Inhaber hat dieselben Rechte wie du: buchen, festschreiben, an ELSTER senden, Einstellungen ändern, auch deinen Zugang sperren oder entfernen.",
};

export const STEUERBERATUNG_DOCS = "https://haben.app/steuerberatung.html";

const app = getRouteApi("/_app");

/** Einstellungen → Sicherheit: Zugänge mit Rolle, Einladung, Link für ein neues Passwort, Sperren und Entfernen */
export function ZugaengeCard({ data }: { data: Data }) {
  const router = useRouter();
  const change = useServerFn(changeAccountFn);
  const { user } = app.useRouteContext();
  const { busy, notice, run } = useAction();
  /** Wonach der Dialog gerade fragt: Entfernen immer, Sperren nur bei einem Inhaber, dessen Tokens dabei enden */
  const [question, setQuestion] = useState<{ account: Account; action: "sperren" | "entfernen" } | null>(null);

  const act: Aktion = (userId, action, success, danach) =>
    void run(async () => {
      await change({ data: { userId, action } });
      await router.invalidate();
      danach?.();
    }, success);
  const lock = (account: Account) => act(account.id, "sperren", `${account.name} gesperrt.`);
  const remove = (account: Account) => act(account.id, "entfernen", `Zugang ${account.name} entfernt.`);

  return (
    <section className="card" aria-labelledby="zugaenge-heading">
      <h2 id="zugaenge-heading">Zugänge</h2>
      <p className="small muted" style={{ margin: 0, maxWidth: 760 }}>
        Steuerberatung, Mitarbeiter und weitere Inhaber bekommen per Einladungslink einen eigenen Zugang; was er darf, bestimmt die Rolle. Jede Anmeldung steht
        im Änderungsprotokoll. <NewTabLink href={STEUERBERATUNG_DOCS}>Mehr dazu</NewTabLink>
      </p>

      {data.accounts.map((account) => (
        <ZugangZeile
          key={account.id}
          account={account}
          eigener={account.id === user.id}
          link={data.passwordLinks.find((link) => link.userId === account.id)}
          gueltigStunden={data.linkGueltigStunden}
          busy={busy}
          run={run}
          act={act}
          onLock={() => (account.role === "inhaber" ? setQuestion({ account, action: "sperren" }) : lock(account))}
          onRemove={() => setQuestion({ account, action: "entfernen" })}
        />
      ))}

      <ConfirmDialog
        open={question?.action === "sperren"}
        title={`Zugang ${question?.account.name} sperren?`}
        confirmLabel="Sperren"
        onConfirm={() => question && lock(question.account)}
        onClose={() => setQuestion(null)}
      >
        <p>Die laufenden Sitzungen enden sofort, eine neue Anmeldung geht erst wieder, wenn ein Inhaber den Zugang freigibt.</p>
        <InhaberFolgen />
      </ConfirmDialog>
      <ConfirmDialog
        open={question?.action === "entfernen"}
        title={`Zugang ${question?.account.name} entfernen?`}
        confirmLabel="Entfernen"
        danger
        onConfirm={() => question && remove(question.account)}
        onClose={() => setQuestion(null)}
      >
        <p>Der Zugang wird mit Passwort, Passkeys und Sitzungen gelöscht. Name, E-Mail und Rolle bleiben im Änderungsprotokoll.</p>
        {question?.account.role === "inhaber" && <InhaberFolgen />}
      </ConfirmDialog>

      <Einladungen data={data} busy={busy} run={run} />
      <NoticeBanner notice={notice} />
    </section>
  );
}

/** Was beim Sperren und Entfernen eines Inhabers außer dem Zugang endet (revokeEntrances im Modul zugang) */
const InhaberFolgen = () => (
  <p>
    API-Tokens und Kalender-Abo, für die dieser Inhaber verantwortlich ist, werden deaktiviert, bis ein anderer Inhaber sie übernimmt. Scheidet er aus, widerruf
    sie besser, denn er kennt sie noch. Seine offenen Einladungen und Links für neue Passwörter gelten nicht mehr.
  </p>
);

type NeuerLink = { label: string; role: EinladbareRolle; url: string; expiresAt: Date };

/** Der eben erzeugte Einladungslink mit seiner Rolle; Haben zeigt ihn nur jetzt */
function ErzeugterLink({ link, gueltigStunden }: { link: NeuerLink; gueltigStunden: number }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="stack" style={{ gap: 8 }}>
      <Field
        label={
          <>
            Einladungslink für „{link.label}“ · {ROLLEN_LABEL[link.role]} (wird nur jetzt angezeigt, gültig bis {formatDateTime(link.expiresAt)})
          </>
        }
      >
        {(control) => <input {...control} readOnly className="mono" value={link.url} onFocus={(e) => e.currentTarget.select()} />}
      </Field>
      <div className="actions">
        <button type="button" className="btn btn-primary" onClick={() => void navigator.clipboard?.writeText(link.url).then(() => setCopied(true))}>
          {copied ? "Kopiert" : "Link kopieren"}
        </button>
      </div>
      <p className="small muted" style={{ margin: 0 }}>
        Schick den Link auf einem sicheren Weg. Er gilt einmal und {gueltigStunden} Stunden; wer ihn hat, legt damit den Zugang
        {link.role === "inhaber" && " mit allen Rechten"} an.
      </p>
    </div>
  );
}

/** Einladen: Rolle wählen, Link erzeugen und einmal zeigen, offene zurückziehen, frühere Einladungen */
function Einladungen({ data, busy, run }: { data: Data; busy: boolean; run: ReturnType<typeof useAction>["run"] }) {
  const router = useRouter();
  const create = useServerFn(createInvitationFn);
  const revoke = useServerFn(revokeInvitationFn);
  const [created, setCreated] = useState<NeuerLink | null>(null);
  const [role, setRole] = useState<EinladbareRolle>("steuerberatung");

  function onInvite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const label = String(new FormData(form).get("label") ?? "").trim();
    void run(async () => {
      const { url, expiresAt } = await create({ data: { label, role } });
      setCreated({ label, role, url, expiresAt: new Date(expiresAt) });
      form.reset();
      // Die nächste Einladung bekommt alle Rechte nur mit neuer Wahl
      setRole("steuerberatung");
      await router.invalidate();
    });
  }

  const open = data.invitations.filter((i) => i.status === "offen");

  return (
    <>
      <h3 style={{ margin: "8px 0 0", fontSize: 16 }}>Zugang einladen</h3>
      {/* Je Link neu: „Kopiert“ gilt nur für den Link, der gerade dasteht */}
      {created && <ErzeugterLink key={created.url} link={created} gueltigStunden={data.gueltigStunden} />}
      {open.map((invitation) => (
        <div key={invitation.id} className="history-row">
          <span className="small" style={{ overflowWrap: "anywhere" }}>
            {invitation.label} · {ROLLEN_LABEL[invitation.role]}{" "}
            <Status tone={INVITATION_STATUS.offen.tone} inline>
              {INVITATION_STATUS.offen.text}
            </Status>
            <span className="small muted" style={{ display: "block" }}>
              gültig bis {formatDateTime(invitation.expiresAt)}
            </span>
          </span>
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await revoke({ data: invitation.id });
                await router.invalidate();
              }, "Einladung zurückgezogen.")
            }
          >
            Zurückziehen
          </button>
        </div>
      ))}
      <form noValidate className="form-grid" onSubmit={nachPruefung(onInvite)} aria-label="Neue Einladung">
        <Field label="Rolle" hint={ROLLEN_HINWEIS[role]} announceHint>
          {(control) => (
            <Select
              {...control}
              value={role}
              options={EINLADBARE_ROLLEN.map((rolle) => ({ value: rolle, label: ROLLEN_LABEL[rolle] }))}
              onChange={(value) => setRole(value as EinladbareRolle)}
            />
          )}
        </Field>
        <Field label="Bezeichnung">
          {(control) => <input {...control} name="label" required maxLength={80} placeholder={role === "steuerberatung" ? "Kanzlei Muster" : "Erika Muster"} />}
        </Field>
        <div className="actions" style={{ alignSelf: "end" }}>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            Einladungslink erzeugen
          </button>
        </div>
      </form>
      <FruehereEinladungen invitations={data.invitations} />
    </>
  );
}

/** Die letzten zehn eingelösten, zurückgezogenen und abgelaufenen Einladungen */
function FruehereEinladungen({ invitations }: { invitations: Data["invitations"] }) {
  const history = invitations.filter((i) => i.status !== "offen").slice(0, 10);
  if (history.length === 0) return null;
  return (
    <details>
      <summary className="small">Frühere Einladungen</summary>
      {history.map((invitation) => (
        <div key={invitation.id} className="history-row small">
          <span style={{ overflowWrap: "anywhere" }}>
            {invitation.label} · {ROLLEN_LABEL[invitation.role]}
            {invitation.acceptedEmail ? ` · ${invitation.acceptedEmail}` : ""}
          </span>
          <Status tone={INVITATION_STATUS[invitation.status].tone} inline>
            {INVITATION_STATUS[invitation.status].text}
          </Status>
        </div>
      ))}
    </details>
  );
}
