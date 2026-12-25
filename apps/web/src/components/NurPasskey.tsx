import { useRouter } from "@tanstack/react-router";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import type { Rolle } from "../lib/rollen.ts";
import { authClient } from "../lib/auth-client.ts";
import { NUR_PASSKEY_ERST_ANMELDEN, PASSKEYS_NUR_PASSKEY } from "../lib/passwort.ts";
import { ConfirmDialog } from "./ConfirmDialog.tsx";

/** Satz über dem Knopf: was die offene Anmeldung mit Passwort bedeutet und was zum Abschalten fehlt */
export function nurPasskeyHinweis(passkeys: number, mitPasskey: boolean): string {
  if (passkeys >= PASSKEYS_NUR_PASSKEY && !mitPasskey) return NUR_PASSKEY_ERST_ANMELDEN;
  if (passkeys >= PASSKEYS_NUR_PASSKEY) {
    return "Solange die Anmeldung mit Passwort offen ist, ist dein Zugang nur so sicher wie das Passwort. Meldest du dich nur mit Passkey an, schalte sie ab.";
  }
  const fehlt = passkeys === 0 ? "zwei Passkeys" : "einen weiteren Passkey";
  return `Lege ${fehlt} an, am besten auf einem anderen Gerät, dann kannst du die Anmeldung mit Passwort abschalten.`;
}

/** Wer die Anmeldung mit Passwort wieder zulässt, wenn kein Passkey mehr geht */
export const NOTAUSGANG: Record<Rolle, ReactNode> = {
  inhaber: (
    <>
      Kommst du an keinen Passkey mehr heran, etwa nach einem Umzug auf eine andere Domain, lässt der Betreiber das Passwort mit{" "}
      <span className="mono" translate="no" style={{ whiteSpace: "nowrap" }}>
        local-owner.ts
      </span>{" "}
      wieder zu.
    </>
  ),
  steuerberatung:
    "Kommst du an keinen Passkey mehr heran, lässt ein Inhaber das Passwort unter Einstellungen › Sicherheit wieder zu oder schickt dir einen Link für ein neues.",
  vertrieb:
    "Kommst du an keinen Passkey mehr heran, lässt ein Inhaber das Passwort unter Einstellungen › Sicherheit wieder zu oder schickt dir einen Link für ein neues.",
};

/** Abmelden und zurück auf diese Seite: Die Anmeldeseite bietet den Passkey an, danach geht das Abschalten */
async function mitPasskeyNeuAnmelden(): Promise<void> {
  await authClient.signOut();
  const hier = window.location.pathname + window.location.search;
  window.location.assign(`/login?weiter=${encodeURIComponent(hier)}`);
}

async function schalten(nurPasskey: boolean): Promise<void> {
  const response = await fetch("/api/auth/password-login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ nurPasskey }),
  }).catch(() => {
    throw new Error("Haben ist gerade nicht erreichbar. Versuche es gleich noch einmal.");
  });
  if (response.ok) return;
  const body = (await response.json().catch(() => null)) as { message?: string } | null;
  throw new Error(response.status === 401 ? "Bitte erneut anmelden." : (body?.message ?? "Das hat nicht geklappt."));
}

/**
 * „Nur mit Passkey anmelden“ (#2280) in der Karte Passkeys: abschalten mit Rückfrage (meldet überall ab), wieder
 * zulassen ohne. Server: server/passwort-anmeldung.ts.
 */
export function NurPasskey({
  passkeys,
  nurPasskey,
  mitPasskey,
  role,
  busy,
  run,
}: {
  passkeys: number;
  nurPasskey: boolean;
  /** Die Sitzung wurde per Passkey eröffnet; sonst lässt sich nicht abschalten */
  mitPasskey: boolean;
  role: Rolle;
  busy: boolean;
  run: (work: () => Promise<void>, success?: string) => Promise<unknown>;
}) {
  const router = useRouter();
  const [fragen, setFragen] = useState(false);
  const hinweisId = useId();
  const moeglich = passkeys >= PASSKEYS_NUR_PASSKEY && mitPasskey;
  // Nach dem Wiederzulassen verschwindet der Knopf; der Fokus geht auf den, der an seine Stelle tritt
  // (erst nach der Sperre durch busy, ein gesperrter Knopf nimmt keinen Fokus an)
  const abschalten = useRef<HTMLButtonElement>(null);
  const vorher = useRef(nurPasskey);
  const fokusOffen = useRef(false);
  useEffect(() => {
    if (vorher.current && !nurPasskey) fokusOffen.current = true;
    vorher.current = nurPasskey;
    if (fokusOffen.current && !busy) {
      fokusOffen.current = false;
      abschalten.current?.focus();
    }
  }, [nurPasskey, busy]);

  return (
    <div className="stack" style={{ gap: 8 }}>
      <h3 style={{ margin: "8px 0 0", fontSize: 16 }}>Anmeldung mit Passwort</h3>
      {nurPasskey ? (
        <>
          <p className="small" style={{ margin: 0 }}>
            Abgeschaltet: Du meldest dich nur mit Passkey an. {NOTAUSGANG[role]}
          </p>
          <div className="actions">
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  await schalten(false);
                  await router.invalidate();
                }, "Die Anmeldung mit Passwort geht wieder.")
              }
            >
              Passwort wieder zulassen
            </button>
          </div>
        </>
      ) : (
        <>
          <p id={hinweisId} className="small muted" style={{ margin: 0 }}>
            {nurPasskeyHinweis(passkeys, mitPasskey)}
          </p>
          <div className="actions">
            {passkeys >= PASSKEYS_NUR_PASSKEY && !mitPasskey && (
              <button type="button" className="btn" disabled={busy} onClick={() => void run(mitPasskeyNeuAnmelden)}>
                Abmelden und mit Passkey anmelden
              </button>
            )}
            <button ref={abschalten} type="button" className="btn" disabled={busy || !moeglich} aria-describedby={hinweisId} onClick={() => setFragen(true)}>
              Nur mit Passkey anmelden
            </button>
          </div>
        </>
      )}
      <ConfirmDialog
        open={fragen}
        title="Nur mit Passkey anmelden?"
        confirmLabel="Passwort abschalten"
        onConfirm={() =>
          void run(async () => {
            await schalten(true);
            window.location.assign("/login?hinweis=nur-passkey");
          })
        }
        onClose={() => setFragen(false)}
      >
        <p>
          Die Anmeldung mit Passwort geht für deinen Zugang nicht mehr. Du wirst auf allen Geräten abgemeldet, auch in diesem Browser, und meldest dich danach
          mit einem Passkey an. Solange das gilt, bleiben mindestens zwei Passkeys.
        </p>
        <p>{NOTAUSGANG[role]}</p>
      </ConfirmDialog>
    </div>
  );
}
