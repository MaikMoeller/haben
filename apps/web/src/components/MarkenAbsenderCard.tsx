import { useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { type FormEvent, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { hatAbsender } from "../lib/marken-versand.ts";
import { useAction } from "../lib/use-action.ts";
import { emailFehler, useSubmitCheck } from "../lib/use-submit-check.ts";
import { sendMarkenTestMail } from "../server/functions/mail.ts";
import { saveMarkenAbsender } from "../server/functions/markenprofile.ts";
import { Field } from "./Field.tsx";
import type { MarkenprofilOption } from "./MarkenprofilWahl.tsx";
import { NoticeBanner } from "./NoticeBanner.tsx";
import { Badge } from "./Status.tsx";

interface Absender {
  mailFromAddress: string;
  mailFromName: string;
  mailReplyTo: string;
}

interface Zeile extends MarkenprofilOption, Absender {}

/** Was gilt, wo das Profil nichts angibt: der Absender aus der Karte „E-Mail-Versand“ */
interface Zugang {
  fromAddress: string;
  fromName: string;
  replyTo: string;
  /** Empfänger der Test-Mail, beim Zugang der Instanz zunächst leer, wenn sich der Inhaber über SSO anmeldet */
  reminderTo: string;
  /** Zugang der Instanz (#2758): Absenderadresse und -name gibt der Betreiber vor, die Oberfläche kennt sie nicht */
  managed?: boolean;
}

/** Der Absender, der für ein Profil gilt */
function absenderText(row: Zeile, firma: Zugang): string {
  const antwort = row.mailReplyTo || (hatAbsender(row) ? firma.replyTo : "");
  if (firma.managed) return [row.mailFromName || "Absender aus dem E-Mail-Versand", antwort && `Antworten an ${antwort}`].filter(Boolean).join(" · ");
  const wer = `${row.mailFromName || firma.fromName} <${row.mailFromAddress || firma.fromAddress}>`;
  return [hatAbsender(row) ? wer : `Wie im E-Mail-Versand: ${wer}`, antwort && `Antworten an ${antwort}`].filter(Boolean).join(" · ");
}

/** Hinweise an den Feldern: was leer gilt und woran es scheitern kann */
const HINWEISE = {
  eigen: {
    name: "Etwa der Name der Marke. Leer: Name aus dem E-Mail-Versand",
    antwort: "Leer: wie im E-Mail-Versand",
  },
  instanz: {
    name: "Etwa der Name der Marke. Leer: Name aus der Konfiguration der Instanz oder den Firmendaten",
    antwort: "Leer: Adresse aus „Antworten, Ablage und Erinnerungen“. Fehlt auch sie, gehen Antworten an den Betreiber",
  },
};

const einleitung = (zugang: Zugang) =>
  zugang.managed
    ? "Rechnungen, Angebote, Auftragsbestätigungen und Mahnungen einer Marke gehen unter ihrem Namen hinaus. Die Absenderadresse gibt die Konfiguration der Instanz vor. Erinnerungen an Fristen behalten den Absender der Instanz."
    : "Rechnungen, Angebote, Auftragsbestätigungen und Mahnungen einer Marke gehen unter ihrem Absender hinaus, über den Zugang oben. Erinnerungen an Fristen behalten den Absender von oben.";

/**
 * Absender je Markenprofil (#245): Rechnungen, Angebote, Auftragsbestätigungen und Mahnungen einer Marke gehen unter ihrem Namen hinaus, über
 * denselben Zugang. Die Karte steht erst da, wenn es mehrere Profile gibt oder eines schon einen eigenen Absender hat.
 */
export function MarkenAbsenderCard({ profile, zugang, companyName }: { profile: Zeile[]; zugang: Zugang | null; companyName: string }) {
  const [offen, setOffen] = useState<Zeile | null>(null);
  /** „Bearbeiten“ der offenen Zeile, dorthin geht der Fokus nach dem Formular zurück */
  const knopf = useRef<HTMLButtonElement>(null);
  const router = useRouter();
  const test = useServerFn(sendMarkenTestMail);
  const { busy, notice, setNotice, run } = useAction();
  if (profile.length < 2 && !profile.some(hatAbsender)) return null;
  if (!zugang) {
    return (
      <section className="card" aria-labelledby="marken-absender-heading">
        <h2 id="marken-absender-heading">Absender je Markenprofil</h2>
        <p className="small muted" style={{ margin: 0 }}>
          Richte zuerst den E-Mail-Versand ein; dann lässt sich hier je Marke ein eigener Absender eintragen.
        </p>
      </section>
    );
  }
  const firma = { ...zugang, fromName: zugang.managed ? "" : zugang.fromName || companyName || "Haben" };

  const testen = (row: Zeile) =>
    void run(async () => {
      const result = await test({ data: row.id });
      const fehler = result.ok ? result.sentFolderError : `Test-Mail für „${row.name}“ fehlgeschlagen: ${result.error}`;
      setNotice(
        fehler
          ? { tone: "danger", text: fehler }
          : { tone: "ok", text: `Test-Mail für „${row.name}“ an ${zugang.reminderTo} gesendet. Sieh dort nach, wer als Absender dasteht.` },
      );
      await router.invalidate();
    });

  return (
    <section className="card stack" aria-labelledby="marken-absender-heading">
      <h2 id="marken-absender-heading">Absender je Markenprofil</h2>
      <p className="small muted" style={{ margin: 0 }}>
        {einleitung(zugang)}
      </p>
      <AbsenderTabelle
        profile={profile}
        firma={firma}
        gesperrt={busy || offen !== null}
        onBearbeiten={(row, button) => {
          knopf.current = button;
          setOffen(row);
        }}
        onTest={testen}
      />
      {offen && (
        <AbsenderFormular
          key={offen.id}
          row={offen}
          firma={firma}
          onDone={(text) => {
            flushSync(() => setOffen(null));
            knopf.current?.focus();
            if (text) setNotice({ tone: "ok", text });
          }}
        />
      )}
      <NoticeBanner notice={notice} />
    </section>
  );
}

/** Die Profile mit dem Absender, der für sie gilt, und den Knöpfen je Zeile */
function AbsenderTabelle({
  profile,
  firma,
  gesperrt,
  onBearbeiten,
  onTest,
}: {
  profile: Zeile[];
  firma: Zugang;
  /** Etwas läuft, oder das Formular darunter ist offen: Es verlöre sonst seine Eingabe, und die Test-Mail ginge noch unter dem alten Absender hinaus */
  gesperrt: boolean;
  onBearbeiten: (row: Zeile, button: HTMLButtonElement) => void;
  onTest: (row: Zeile) => void;
}) {
  return (
    <table className="report-table stack-table">
      <thead>
        <tr>
          <th scope="col">Profil</th>
          <th scope="col">
            <span className="visually-hidden">Aktionen</span>
          </th>
        </tr>
      </thead>
      <tbody>
        {profile.map((row) => (
          <tr key={row.id}>
            <td>
              {row.name} {row.isDefault && <Badge>Standard</Badge>}
              <div className="small muted" style={{ overflowWrap: "anywhere" }}>
                {absenderText(row, firma)}
              </div>
            </td>
            <td>
              <div className="actions" style={{ justifyContent: "flex-end" }}>
                {firma.reminderTo && (
                  <button type="button" className="btn btn-sm" disabled={gesperrt} onClick={() => onTest(row)} aria-label={`Test-Mail für ${row.name} senden`}>
                    Test-Mail
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={gesperrt}
                  onClick={(event) => onBearbeiten(row, event.currentTarget)}
                  aria-label={`Absender von ${row.name} bearbeiten`}
                >
                  Bearbeiten
                </button>
              </div>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Absender, Absendername und Antwortadresse eines Profils; leer gilt der Wert aus dem E-Mail-Versand */
function AbsenderFormular({ row, firma, onDone }: { row: Zeile; firma: Zugang; onDone: (text: string | null) => void }) {
  const router = useRouter();
  const save = useServerFn(saveMarkenAbsender);
  const { busy, notice, run } = useAction();
  const [eingabe, setEingabe] = useState<Absender>({ mailFromAddress: row.mailFromAddress, mailFromName: row.mailFromName, mailReplyTo: row.mailReplyTo });
  const { form, error, check } = useSubmitCheck({ adresse: emailFehler(eingabe.mailFromAddress), antwort: emailFehler(eingabe.mailReplyTo) });
  const hinweis = HINWEISE[firma.managed ? "instanz" : "eigen"];
  const setze = (feld: keyof Absender) => (event: { target: { value: string } }) => setEingabe((e) => ({ ...e, [feld]: event.target.value }));

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (!check()) return;
    void run(async () => {
      await save({ data: { id: row.id, absender: eingabe } });
      await router.invalidate();
      const pruefen = eingabe.mailFromAddress.trim() !== "" && !firma.managed && firma.reminderTo !== "";
      onDone(`Absender von „${row.name}“ gespeichert.${pruefen ? " Schick eine Test-Mail und sieh nach, ob dein Anbieter ihn übernimmt." : ""}`);
    });
  }

  return (
    <form ref={form} className="stack" onSubmit={onSubmit} noValidate aria-labelledby="marken-absender-formular">
      <h3 id="marken-absender-formular" style={{ margin: 0 }}>
        Absender von „{row.name}“
      </h3>
      <div className={firma.managed ? undefined : "form-row cols-2"}>
        {!firma.managed && (
          <Field
            label="Absender"
            hint="Dein Anbieter muss die Adresse für den Zugang erlauben, sonst sendet Haben nicht. Leer: Absender aus dem E-Mail-Versand"
            error={error("adresse")}
          >
            {(control) => (
              <input
                {...control}
                type="email"
                value={eingabe.mailFromAddress}
                maxLength={320}
                autoCapitalize="off"
                autoFocus
                placeholder={firma.fromAddress}
                onChange={setze("mailFromAddress")}
              />
            )}
          </Field>
        )}
        <Field label="Absendername" hint={hinweis.name}>
          {(control) => (
            <input
              {...control}
              value={eingabe.mailFromName}
              maxLength={200}
              autoFocus={firma.managed}
              placeholder={firma.fromName}
              onChange={setze("mailFromName")}
            />
          )}
        </Field>
      </div>
      <Field label="Antworten an" hint={hinweis.antwort} error={error("antwort")}>
        {(control) => (
          <input
            {...control}
            type="email"
            value={eingabe.mailReplyTo}
            maxLength={320}
            autoCapitalize="off"
            placeholder={firma.replyTo}
            onChange={setze("mailReplyTo")}
          />
        )}
      </Field>
      <div className="actions">
        <button type="button" className="btn" onClick={() => onDone(null)} disabled={busy}>
          Abbrechen
        </button>
        <button type="submit" className="btn btn-primary" disabled={busy}>
          Speichern
        </button>
      </div>
      <NoticeBanner notice={notice} />
    </form>
  );
}
