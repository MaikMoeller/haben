import { useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useState, type FormEvent } from "react";
import { formatDateTime } from "../lib/format.ts";
import { nachPruefung } from "../lib/felder-pruefen.ts";
import { useAction } from "../lib/use-action.ts";
import { useFokusNachSperre } from "../lib/use-fokus-nach-sperre.ts";
import { createWebhookFn, deleteWebhookFn, retryWebhookFn, setWebhookEnabledFn, testWebhookFn, type getWebhookSettings } from "../server/functions/webhooks.ts";
import { ConfirmDialog } from "./ConfirmDialog.tsx";
import { Field } from "./Field.tsx";
import { NewTabLink } from "./NewTabLink.tsx";
import { NoticeBanner } from "./NoticeBanner.tsx";
import { Status } from "./Status.tsx";

const WEBHOOK_DOCS = "https://haben.app/webhooks.html";

type Data = Awaited<ReturnType<typeof getWebhookSettings>>;
type Webhook = Data["webhooks"][number];
type Ereignisse = Data["ereignisse"];

/** Einstellungen → KI-Assistenten und API: Webhooks unter den API-Tokens (#3186) */
export function WebhooksCard({ data }: { data: Data }) {
  const router = useRouter();
  const create = useServerFn(createWebhookFn);
  const setEnabled = useServerFn(setWebhookEnabledFn);
  const remove = useServerFn(deleteWebhookFn);
  const retry = useServerFn(retryWebhookFn);
  const test = useServerFn(testWebhookFn);
  const { busy: zeilenAktion, notice, setNotice, run } = useAction();
  // Eigene Meldung am Formular: Die der Webhooks steht über den Ereignissen
  const anlegen = useAction();
  const busy = zeilenAktion || anlegen.busy;
  const [created, setCreated] = useState<{ url: string; secret: string } | null>(null);
  const [deleting, setDeleting] = useState<Webhook | null>(null);
  const label = (art: string) => data.ereignisse.find((e) => e.id === art)?.label ?? art;
  const aufgegeben = new Set(data.aufgegeben);

  async function onCreate(event: FormEvent<HTMLFormElement>): Promise<boolean> {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    const input = {
      url: String(values.get("url") ?? "").trim(),
      events: values.getAll("events").map(String) as Ereignisse[number]["id"][],
      description: String(values.get("description") ?? "").trim(),
    };
    if (input.events.length === 0) {
      anlegen.setNotice({ tone: "danger", text: "Mindestens ein Ereignis wählen." });
      return false;
    }
    const success = await anlegen.run(async () => {
      setCreated(await create({ data: input }));
      await router.invalidate();
    });
    if (success) form.reset();
    return success;
  }

  const aktion = (work: () => Promise<unknown>, text?: string) =>
    void run(async () => {
      await work();
      await router.invalidate();
    }, text);

  return (
    <>
      <section className="card" aria-labelledby="webhooks-heading">
        <h2 id="webhooks-heading">Webhooks</h2>
        <p className="small muted" style={{ margin: 0, maxWidth: 760 }}>
          Haben meldet Ereignisse an eine Adresse, etwa an n8n: signiert, mit Kennung und Adresse des Objekts in der REST-API. Schlägt eine Zustellung fehl,
          versucht Haben es gut 31 Stunden lang erneut. Webhooks, die ein Werkzeug über die API anlegt, stehen hier mit dem Namen seines Tokens.{" "}
          <NewTabLink href={WEBHOOK_DOCS}>Anleitung zu Webhooks</NewTabLink>
        </p>
        {created && <NeuesSecret created={created} />}
        {data.webhooks.length === 0 ? (
          <p className="small muted" style={{ margin: 0 }}>
            Noch kein Webhook.
          </p>
        ) : (
          data.webhooks.map((webhook) => (
            <WebhookZeile
              key={webhook.id}
              webhook={webhook}
              label={label}
              busy={busy}
              aufgegeben={aufgegeben.has(webhook.id)}
              onToggle={() => aktion(() => setEnabled({ data: { id: webhook.id, enabled: !webhook.enabled || webhook.andereAdresse } }))}
              onTest={() =>
                void run(async () => {
                  const ergebnis = await test({ data: { id: webhook.id } });
                  setNotice({ tone: ergebnis.ok ? "ok" : "danger", text: ergebnis.text });
                })
              }
              onRetry={() =>
                aktion(
                  () => retry({ data: { id: webhook.id } }),
                  // Pausiert oder ohne gültiges Token bleiben sie liegen; das sagt die Meldung statt eines Erfolgs
                  webhook.zustellbar
                    ? "Aufgegebene Zustellungen werden erneut gesendet."
                    : "Aufgegebene Zustellungen gehen hinaus, sobald der Webhook wieder aktiv ist.",
                )
              }
              onDelete={() => setDeleting(webhook)}
            />
          ))
        )}
        <NoticeBanner notice={notice} />
        <WebhookAnlegen ereignisse={data.ereignisse} busy={busy} onCreate={onCreate} />
        <NoticeBanner notice={anlegen.notice} />
        <ConfirmDialog
          open={deleting !== null}
          title="Webhook löschen?"
          confirmLabel="Löschen"
          danger
          onClose={() => setDeleting(null)}
          onConfirm={() => deleting && aktion(() => remove({ data: { id: deleting.id } }), "Webhook gelöscht.")}
        >
          <p>
            An <span className="mono">{deleting?.url}</span> geht dann nichts mehr; noch nicht zugestellte Ereignisse verfallen.
            {deleting?.token && ` Das Werkzeug mit dem Token „${deleting.token}“ legt ihn womöglich neu an.`}
          </p>
        </ConfirmDialog>
      </section>
      <LetzteZustellungen log={data.log} label={label} />
    </>
  );
}

/** Gerade angelegt: das Secret nur jetzt, wie das Token */
function NeuesSecret({ created }: { created: { url: string; secret: string } }) {
  return (
    <div className="stack" style={{ gap: 8 }}>
      <Field label={<>Secret für {created.url} (wird nur jetzt angezeigt)</>}>
        {(control) => <input {...control} readOnly className="mono" value={created.secret} onFocus={(e) => e.currentTarget.select()} />}
      </Field>
      <p className="small muted" style={{ margin: 0 }}>
        Mit dem Secret prüft der Empfänger die Signatur im Header <span className="mono">webhook-signature</span>. Gib es nur dort ein.
      </p>
    </div>
  );
}

function WebhookZeile({
  webhook,
  label,
  busy,
  aufgegeben,
  onToggle,
  onTest,
  onRetry,
  onDelete,
}: {
  webhook: Webhook;
  label: (art: string) => string;
  busy: boolean;
  aufgegeben: boolean;
  onToggle: () => void;
  onTest: () => void;
  onRetry: () => void;
  onDelete: () => void;
}) {
  return (
    <div className="history-row">
      <div style={{ display: "flex", flexDirection: "column", gap: 4, minWidth: 0 }}>
        <span style={{ fontWeight: 500, overflowWrap: "anywhere" }}>
          <span className="mono">{webhook.url}</span>{" "}
          <Status tone={!webhook.enabled || webhook.andereAdresse ? "warn" : webhook.zustellbar ? "ok" : "danger"} inline>
            {!webhook.enabled ? "Pausiert" : webhook.andereAdresse ? "Andere Adresse" : webhook.zustellbar ? "Aktiv" : "Token ungültig"}
          </Status>
        </span>
        {webhook.description && <span className="small">{webhook.description}</span>}
        <span className="small muted">Ereignisse: {webhook.events.map(label).join(" · ")}</span>
        <span className="small muted">
          {webhook.token ? `Angelegt über das API-Token „${webhook.token}“` : "In den Einstellungen angelegt"} · {formatDateTime(webhook.createdAt)}
        </span>
        {webhook.enabled && webhook.andereAdresse && (
          <span className="small">
            Angelegt, als Haben unter einer anderen Adresse lief, etwa in einer Kopie aus dem Backup. Er bekommt hier nichts, bis du ihn fortsetzt.
          </span>
        )}
        {webhook.enabled && !webhook.andereAdresse && !webhook.zustellbar && (
          <span className="small">Das Token dieses Webhooks gilt nicht mehr, er bekommt nichts. Das Werkzeug muss ihn mit einem neuen Token neu anlegen.</span>
        )}
      </div>
      <div className="actions">
        <button type="button" className="btn" disabled={busy} onClick={onToggle}>
          {webhook.enabled && !webhook.andereAdresse ? "Pausieren" : "Fortsetzen"}
        </button>
        <button type="button" className="btn" disabled={busy} onClick={onTest}>
          Test senden
        </button>
        {aufgegeben && (
          <button type="button" className="btn" disabled={busy} onClick={onRetry}>
            Erneut senden
          </button>
        )}
        <button type="button" className="btn btn-danger" disabled={busy} onClick={onDelete}>
          Löschen
        </button>
      </div>
    </div>
  );
}

/** Adresse, Zweck und Ereignisse, nach Bereich gruppiert */
function WebhookAnlegen({
  ereignisse,
  busy,
  onCreate,
}: {
  ereignisse: Ereignisse;
  busy: boolean;
  onCreate: (event: FormEvent<HTMLFormElement>) => Promise<boolean>;
}) {
  useFokusNachSperre(busy);
  const gruppen = [...new Set(ereignisse.map((e) => e.gruppe))];
  return (
    <form noValidate onSubmit={nachPruefung(onCreate)} aria-label="Neuer Webhook">
      <fieldset className="form-grid fieldset-plain" disabled={busy}>
        <Field label="Adresse" hint="Mit http:// oder https://; auch eine Adresse im eigenen Netz, etwa http://n8n:5678/webhook/…">
          {(control) => <input {...control} name="url" type="url" required maxLength={2000} placeholder="https://n8n.example.de/webhook/haben" />}
        </Field>
        <Field label="Wofür (optional)">{(control) => <input {...control} name="description" maxLength={200} placeholder="n8n: bezahlte Rechnungen" />}</Field>
        <fieldset style={{ border: 0, padding: 0, margin: 0, gridColumn: "1 / -1" }}>
          <legend className="small" style={{ fontWeight: 500, marginBottom: 4 }}>
            Ereignisse
          </legend>
          {gruppen.map((gruppe) => (
            <fieldset key={gruppe} style={{ border: 0, padding: 0, margin: "0 0 8px" }}>
              <legend className="small muted">{gruppe}</legend>
              {ereignisse
                .filter((e) => e.gruppe === gruppe)
                .map((e) => (
                  <label key={e.id} className="checkbox">
                    <input type="checkbox" name="events" value={e.id} />
                    <span>
                      {e.label} <span className="mono small muted">{e.id}</span>
                    </span>
                  </label>
                ))}
            </fieldset>
          ))}
        </fieldset>
        <div className="actions" style={{ gridColumn: "1 / -1" }}>
          <button type="submit" className="btn" disabled={busy}>
            Webhook anlegen
          </button>
        </div>
      </fieldset>
    </form>
  );
}

const ZUSTAND = {
  zugestellt: { text: "Zugestellt", tone: "ok" },
  offen: { text: "Offen", tone: "warn" },
  aufgegeben: { text: "Aufgegeben", tone: "danger" },
} as const;

/** Protokoll der letzten Zustellungen ohne Inhalte; Haben hebt es 30 Tage auf */
function LetzteZustellungen({ log, label }: { log: Data["log"]; label: (art: string) => string }) {
  return (
    <section className="card" aria-labelledby="webhooks-log-heading">
      <h2 id="webhooks-log-heading">Letzte Zustellungen</h2>
      <p className="small muted" style={{ margin: 0 }}>
        Die letzten 50 Meldungen an Webhooks, ohne Inhalte, höchstens 30 Tage zurück.
      </p>
      {log.length === 0 ? (
        <p className="small muted" style={{ margin: 0 }}>
          Noch keine Zustellungen.
        </p>
      ) : (
        log.map((z) => (
          <div key={z.id} className="history-row small">
            <span style={{ minWidth: 0, overflowWrap: "anywhere" }}>
              {label(z.type)} · <span className="mono">{new URL(z.url).host}</span>
            </span>
            <span className="muted">
              {formatDateTime(z.occurredAt)} ·{" "}
              <Status tone={ZUSTAND[z.status].tone} emphasis={z.status === "aufgegeben" ? "notice" : undefined} inline>
                {ZUSTAND[z.status].text}
              </Status>{" "}
              {z.httpStatus !== null && `HTTP ${z.httpStatus} · `}
              {z.attempts} {z.attempts === 1 ? "Versuch" : "Versuche"}
              {z.status === "offen" && z.attempts > 0 && `, nächster ${formatDateTime(z.nextAttemptAt)}`}
              {z.error && z.status !== "zugestellt" && ` · ${z.error}`}
            </span>
          </div>
        ))
      )}
    </section>
  );
}
