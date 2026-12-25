import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { parseArgs } from "node:util";
import { hashPassword } from "better-auth/crypto";
import postgres from "postgres";
import { APP_RUNNING_LOCK } from "./app-lock.ts";
import { PASSWORT_MIN } from "../../lib/passwort.ts";
import { secretsAusDateien } from "../secret-dateien.ts";

/** Akteur im Audit-Log; nur mit ihm lässt der Trigger user_role_fixed die Rolle setzen */
const RECOVERY_ACTOR = "system:local-owner-recovery";

export interface LocalOwnerRequest {
  userId: string;
  apply: boolean;
  password?: string;
  /** Alle anderen aktiven lokalen Inhaber sperren; freigeben kann sie danach der vorbereitete */
  lockOthers?: boolean;
}

/**
 * Andere aktive lokale Inhaber. Nach dem Wechsel in den Standardmodus melden sie sich wieder mit ihrem alten Passwort oder
 * Passkey an, auch wer beim Anbieter ausgeschieden ist (#3937); `entzogen`, wenn Haben das bei einer Anmeldung erfahren hat.
 */
const otherOwners = (tx: postgres.TransactionSql, userId: string) => tx<{ id: string; name: string; entzogen: boolean }[]>`
  select u.id, u.name, exists (select 1 from sso_roles r where r.user_id = u.id and r.role is distinct from 'inhaber') as entzogen
  from "user" u where u.role = 'inhaber' and u.locked_at is null and u.id <> ${userId} order by u.created_at, u.id`;

/**
 * Sperrt Inhaber so vollständig wie `lockAccount` im Modul zugang: Ihre Tokens werden deaktiviert, offene Einladungen und
 * Links, die sie erzeugt haben oder die für sie gelten, zurückgezogen. Eigenes SQL, weil das Werkzeug nur DATABASE_URL hat.
 */
async function lockOwners(tx: postgres.TransactionSql, ids: string[]) {
  await tx`update "user" set locked_at=now() where id = any(${ids})`;
  await tx`update invitations set revoked_at=now() where created_by = any(${ids}) and accepted_at is null and revoked_at is null`;
  await tx`update password_reset_links set revoked_at=now()
    where (user_id = any(${ids}) or created_by = any(${ids})) and redeemed_at is null and revoked_at is null`;
  const tokens = await tx`update mcp_tokens set disabled_at=now(), disabled_reason='inhaberrolle-entzogen'
    where responsible_id = any(${ids}) and disabled_at is null and revoked_at is null returning id::text, 'api' as kind, responsible_id as owner`;
  const calendars = await tx`update company set calendar_token_disabled_at=now(), calendar_token_disabled_reason='inhaberrolle-entzogen'
    where calendar_token_responsible_id = any(${ids}) and calendar_token_disabled_at is null and calendar_token_hash is not null
    returning id::text, 'kalender' as kind, calendar_token_responsible_id as owner`;
  for (const { id, kind, owner } of [...tokens, ...calendars])
    await tx`insert into token_events (actor, kind, token_id, action, responsible_id) values (${RECOVERY_ACTOR}, ${kind}, ${id}, 'deaktiviert', ${owner})`;
}

/** Offline-Betreiberfunktion: erhält die Konto-ID, SSO-Zuordnungen und sämtliche Buchhaltungsdaten. */
export async function prepareLocalOwner(client: postgres.Sql, request: LocalOwnerRequest) {
  if (request.password !== undefined && request.password.length < PASSWORT_MIN) throw new Error(`Das Passwort muss mindestens ${PASSWORT_MIN} Zeichen haben.`);
  const passwordHash = request.password === undefined ? null : await hashPassword(request.password);
  return client.begin(async (tx) => {
    const [lock] = await tx`select pg_try_advisory_xact_lock(${APP_RUNNING_LOCK}) as free`;
    if (!lock?.free) throw new Error("Haben läuft noch. Zuerst alle Instanzen stoppen.");
    const [user] = await tx`select id, role from "user" where id=${request.userId} for update`;
    if (!user) throw new Error("Das ausgewählte Konto gibt es nicht.");
    if (user.role === "steuerberatung") throw new Error("Aus einem Konto der Steuerberatung wird kein Inhaber.");
    if (user.role === "vertrieb") throw new Error("Aus einem Konto für Angebote und Rechnungen wird kein Inhaber.");
    // Ein vorhandener Inhaber lässt sich auch neben weiteren wiederherstellen (#3937), ein reines SSO-Konto wird nur der erste
    const [other] = await tx`select id from "user" where role='inhaber' and id<>${request.userId}`;
    if (other && user.role !== "inhaber")
      throw new Error("Es gibt bereits einen anderen lokalen Inhaber. Diesen verwenden oder ausdrücklich wiederherstellen.");
    const [credential] = await tx`select id from account where user_id=${request.userId} and provider_id='credential' and password is not null`;
    const [passkey] = await tx`select id from passkey where user_id=${request.userId} limit 1`;
    const others = [...(await otherOwners(tx, request.userId))];
    if (!request.apply) return { applied: false, passwordRequired: !credential && !passkey, others };
    if (!credential && !passkey && !passwordHash)
      throw new Error("Für dieses Konto fehlt ein lokaler Zugang. Passwort über die geschützte Standardeingabe setzen.");
    await tx`select set_config('haben.actor', ${RECOVERY_ACTOR}, true)`;
    await tx`select haben_prepare_local_owner(${request.userId})`;
    // Ein übergebenes Passwort gilt immer, auch für den Notfall mit vergessenem altem Passwort
    if (passwordHash && credential) await tx`update account set password=${passwordHash}, updated_at=now() where id=${credential.id}`;
    else if (passwordHash)
      await tx`insert into account(id,account_id,provider_id,user_id,password) values(${randomUUID()},${request.userId},'credential',${request.userId},${passwordHash})`;
    // Notausgang für „Nur mit Passkey anmelden“ (#2280) und Authenticator (#2260), etwa nach verlorenen Geräten,
    // verlorenen Wiederherstellungscodes oder einem Umzug ohne altes BETTER_AUTH_SECRET
    if (passwordHash) {
      await tx`update "user" set password_login_disabled_at=null, two_factor_enabled=false where id=${request.userId}`;
      await tx`delete from two_factor where user_id=${request.userId}`;
    }
    if (request.lockOthers)
      await lockOwners(
        tx,
        others.map((o) => o.id),
      );
    await tx`delete from session`;
    return { applied: true, passwordRequired: false, others };
  });
}

async function main() {
  const { values } = parseArgs({
    options: {
      konto: { type: "string" },
      uebernehmen: { type: "boolean", default: false },
      "weitere-sperren": { type: "boolean", default: false },
      "passwort-stdin": { type: "boolean", default: false },
    },
  });
  secretsAusDateien({ namen: ["DATABASE_URL"] });
  if (!process.env.DATABASE_URL || !values.konto)
    throw new Error("Aufruf: local-owner.ts --konto <ID> [--uebernehmen] [--weitere-sperren] [--passwort-stdin]; DATABASE_URL muss gesetzt sein.");
  // Nur Pipe/Dateideskriptor; kein Passwort als Argument, keine Ausgabe und kein Echo im Terminal.
  if (values["passwort-stdin"] && process.stdin.isTTY)
    throw new Error("Passwort aus einem geschützten Eingabekanal übergeben, nicht im sichtbaren Terminal eingeben.");
  const password = values["passwort-stdin"] ? readFileSync(0, "utf8").replace(/\r?\n$/, "") : undefined;
  const client = postgres(process.env.DATABASE_URL, { max: 1 });
  try {
    const lockOthers = values["weitere-sperren"];
    const result = await prepareLocalOwner(client, { userId: values.konto, apply: values.uebernehmen, password, lockOthers });
    console.log(
      result.applied
        ? "Lokaler Inhaber vorbereitet. Im SSO-Modus OIDC_ONLY=false setzen, dann Haben starten."
        : `Prüfung bestanden, nichts geändert.${result.passwordRequired ? " Ein lokales Passwort ist erforderlich." : " Lokale Zugangsdaten sind vorhanden."}`,
    );
    if (result.others.length > 0)
      console.log(
        `${lockOthers ? (result.applied ? "Gesperrt" : "Würden gesperrt") : "Können sich im Standardmodus weiter als Inhaber anmelden (--weitere-sperren sperrt sie)"}: ` +
          result.others.map((o) => `${o.name} (${o.id}${o.entzogen ? ", Inhaberrolle beim Anbieter entzogen" : ""})`).join(", "),
      );
  } finally {
    await client.end();
  }
}

if (import.meta.main)
  await main().catch(() => {
    console.error(
      "Vorbereitung fehlgeschlagen. Konto-ID und deren Rolle, exklusiven Stillstand, vorhandenen lokalen Inhaber und geschützte Passworteingabe prüfen.",
    );
    process.exitCode = 1;
  });
