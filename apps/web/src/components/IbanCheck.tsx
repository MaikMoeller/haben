import { compactIban, gruppierteIban, type IbanAbgleich, type IbanEntscheidung, isValidIban } from "@haben/core";
import { useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { type ReactNode, useId, useState } from "react";
import { formatDateTime } from "../lib/format.ts";
import { useAction } from "../lib/use-action.ts";
import { decideDocumentIbanFn, saveDocumentIbanFn } from "../server/functions/sepa.ts";
import type { IbanDecisionInput, LieferantBank } from "../server/modules/bank/index.ts";
import { BankverbindungSpeichernDialog } from "./BankverbindungSpeichernDialog.tsx";
import { BankverbindungText } from "./BankverbindungFelder.tsx";
import { Icon } from "./Icon.tsx";
import { NoticeBanner } from "./NoticeBanner.tsx";
import { Status } from "./Status.tsx";

type Props = {
  documentId: string;
  check: IbanAbgleich;
  /** null: Am Beleg hängt kein Kontakt, in den die IBAN kommen könnte */
  lieferant: LieferantBank | null;
  /** Inhaber: Wer entscheidet, wohin Geld geht, und den Kontakt ändert */
  inhaber: boolean;
  /** Entschieden wird erst am gebuchten Beleg; ein offener lässt sich noch löschen */
  booked: boolean;
};

/**
 * IBAN der E-Rechnung (BT-84) gegen die Bankverbindungen des Kontakts am Beleg (#410, #915): bekannt, abweichend oder neu.
 * Weicht sie ab, warnt die Seite mit allen bekannten IBANs; entschieden wird je Beleg nach dem Buchen, oder die geprüfte IBAN
 * kommt ausdrücklich in den Kontakt und ist damit bekannt. Hat der Kontakt keine, gilt die der E-Rechnung erst nach einem von
 * beidem.
 */
export function IbanCheck(props: Props) {
  const { documentId, check, lieferant } = props;
  const router = useRouter();
  const save = useServerFn(saveDocumentIbanFn);
  const [dialog, setDialog] = useState(false);
  const { notice, setNotice } = useAction();
  if (check.art === "keine") return null;
  // BT-84 muss keine IBAN sein (EN 16931); in den Kontakt kommt nur eine gültige
  const speichern = props.inhaber && lieferant && isValidIban(check.rechnungsIban) ? () => setDialog(true) : null;
  return (
    <>
      <NoticeBanner notice={notice} />
      {check.art === "gleich" && <Bekannt check={check} lieferant={lieferant} />}
      {check.art === "abweichend" && <Abweichend {...props} check={check} onSpeichern={speichern} />}
      {check.art === "ungeprueft" && <Neu {...props} check={check} onSpeichern={speichern} />}
      {dialog && lieferant && check.art !== "gleich" && (
        <BankverbindungSpeichernDialog
          iban={check.rechnungsIban}
          kontaktName={lieferant.name}
          bankverbindungen={lieferant.bankverbindungen}
          alsWeitere={
            check.entscheidung && check.entscheidung.wahl !== "e-rechnung"
              ? "E-Rechnungen mit dieser IBAN gehen ohne weitere Prüfung dorthin, dieser Beleg nach deiner Entscheidung nicht."
              : "Dieser Beleg und andere E-Rechnungen mit dieser IBAN gehen ohne weitere Prüfung dorthin."
          }
          onSave={async (bankverbindung) => {
            await save({ data: { documentId, kontakt: { id: lieferant.id, version: lieferant.version }, bankverbindung } });
            await router.invalidate({ sync: true });
            // Der Knopf, der den Dialog geöffnet hat, ist mit dem Hinweis weg
            setNotice({ tone: "ok", text: `Die IBAN steht jetzt im Kontakt „${lieferant.name}“ und ist damit bekannt.`, fokus: true });
          }}
          onClose={() => setDialog(false)}
        />
      )}
    </>
  );
}

/** Bekannt: Auskunft ohne Prüfhinweis, welche Bankverbindung des Kontakts die E-Rechnung nennt; mit einer Entscheidung dagegen, wohin der Beleg geht */
function Bekannt({ check: { rechnungsIban, dagegen }, lieferant }: { check: Extract<IbanAbgleich, { art: "gleich" }>; lieferant: LieferantBank | null }) {
  const imKontakt = (iban: string) => lieferant?.bankverbindungen.find((b) => compactIban(b.iban) === iban) ?? { iban, bezeichnung: "" };
  return (
    <>
      {/* Bezeichnung und IBAN unter dem Wort: Daneben ist am Handy kein Platz */}
      <p style={{ margin: 0 }}>
        <Status tone="ok" detail={<BankverbindungText bankverbindung={imKontakt(rechnungsIban)} />}>
          IBAN der E-Rechnung im Kontakt bekannt
        </Status>
      </p>
      {dagegen && (
        <p className="small" style={{ margin: 0 }}>
          Dieser Beleg geht trotzdem an <BankverbindungText bankverbindung={imKontakt(dagegen.iban)} />
          {dagegen.entfallen && ", die bevorzugte des Kontakts, weil die am Beleg gewählte nicht mehr gilt"}. Entschieden von {dagegen.entscheidung.von} am{" "}
          {formatDateTime(dagegen.entscheidung.am)}.
        </p>
      )}
    </>
  );
}

/** Steht die IBAN der E-Rechnung im Kontakt, aber deaktiviert? Dann gilt sie auch nicht nur für diesen Beleg */
const istDeaktiviert = (lieferant: LieferantBank | null, rechnungsIban: string) =>
  lieferant?.bankverbindungen.some((b) => !b.aktiv && compactIban(b.iban) === rechnungsIban) ?? false;

type FallProps<A extends IbanAbgleich["art"]> = Props & {
  check: Extract<IbanAbgleich, { art: A }>;
  /** Öffnet „Im Kontakt speichern“; null: geht hier nicht */
  onSpeichern: (() => void) | null;
};

function Abweichend({ documentId, check, lieferant, inhaber, booked, onSpeichern }: FallProps<"abweichend">) {
  const { kontaktIban, rechnungsIban, entscheidung } = check;
  const { busy, notice, entscheiden } = useEntscheiden(documentId);
  const bekannt = lieferant?.bankverbindungen.filter((b) => b.aktiv) ?? [];
  const deaktiviert = istDeaktiviert(lieferant, rechnungsIban);
  return (
    <Hinweis entschieden={entscheidung !== null} icon="alert" titel="Bankverbindung prüfen">
      <p style={{ margin: 0 }}>
        Die E-Rechnung nennt {deaktiviert ? "eine IBAN, die im Kontakt des Lieferanten deaktiviert ist" : "eine andere IBAN als der Kontakt des Lieferanten"}.
        Eine ausgetauschte Bankverbindung ist ein bekanntes Muster für Betrug: Prüfe sie über einen bekannten Weg beim Lieferanten, nicht über Telefonnummer
        oder E-Mail aus dieser Rechnung.
      </p>
      <dl className="facts facts-iban">
        <dt>In der E-Rechnung</dt>
        <dd className="mono" translate="no">
          {gruppierteIban(rechnungsIban)}
        </dd>
        <dt>Im Kontakt</dt>
        {bekannt.map((b) => (
          <dd key={b.iban} style={{ gridColumn: 2 }}>
            <span className="mono" translate="no">
              {gruppierteIban(b.iban)}
            </span>
            {bekannt.length > 1 && (
              <span className="small muted"> · {[b.bezeichnung, b.bevorzugt && "bevorzugt"].filter(Boolean).join(", ") || "weitere"}</span>
            )}
          </dd>
        ))}
      </dl>
      {entscheidung ? (
        <Entschieden entscheidung={entscheidung} />
      ) : (
        <p style={{ margin: 0 }}>
          Bis du entscheidest, welche gilt, lässt sich der Beleg unter Überweisungen nicht auswählen.{booked ? "" : " Entscheiden kannst du nach dem Buchen."}
        </p>
      )}
      {inhaber && (
        <div className="actions">
          {booked && (
            <>
              <button
                type="button"
                className="btn"
                disabled={busy || entscheidung?.wahl === "kontakt"}
                onClick={() => void entscheiden({ wahl: "kontakt", kontaktIban, rechnungsIban })}
              >
                IBAN des Kontakts behalten
              </button>
              {!deaktiviert && (
                <button
                  type="button"
                  className="btn"
                  disabled={busy || entscheidung?.wahl === "e-rechnung"}
                  onClick={() => void entscheiden({ wahl: "e-rechnung", kontaktIban, rechnungsIban })}
                >
                  IBAN der E-Rechnung nur für diesen Beleg
                </button>
              )}
            </>
          )}
          <SpeichernKnopf busy={busy} onClick={onSpeichern} />
        </div>
      )}
      {inhaber && booked && (
        <p className="small" style={{ margin: 0 }}>
          Entscheidest du nur für diesen Beleg, bleibt der Kontakt unverändert; ändert sich dort die bevorzugte IBAN, ist neu zu entscheiden.
        </p>
      )}
      <NoticeBanner notice={notice} />
    </Hinweis>
  );
}

const ohneIban = (lieferant: LieferantBank | null, rechnungsIban: string) => {
  if (!lieferant) return "Am Beleg hängt kein Kontakt mit IBAN.";
  if (istDeaktiviert(lieferant, rechnungsIban)) return "Im Kontakt des Lieferanten ist sie deaktiviert.";
  return lieferant.bankverbindungen.length > 0 ? "Im Kontakt des Lieferanten ist jede IBAN deaktiviert." : "Der Kontakt des Lieferanten hat keine IBAN.";
};

/** Kontakt ohne IBAN: Bis sie bestätigt ist oder im Kontakt steht, ist der Beleg unter Überweisungen gesperrt */
function Neu({ documentId, check, lieferant, inhaber, booked, onSpeichern }: FallProps<"ungeprueft">) {
  const { rechnungsIban, entscheidung } = check;
  const { busy, notice, entscheiden } = useEntscheiden(documentId);
  // Eine deaktivierte gibt nur „Im Kontakt speichern“ wieder frei
  const nurBeleg = !entscheidung && !istDeaktiviert(lieferant, rechnungsIban);
  return (
    <Hinweis
      entschieden={entscheidung !== null}
      icon={entscheidung ? "info" : "alert"}
      titel={entscheidung ? "IBAN aus der E-Rechnung bestätigt" : "IBAN aus der E-Rechnung, noch nicht bestätigt"}
    >
      <p style={{ margin: 0 }}>
        IBAN in der E-Rechnung:{" "}
        <span className="mono" translate="no">
          {gruppierteIban(rechnungsIban)}
        </span>
        . {ohneIban(lieferant, rechnungsIban)}
      </p>
      {entscheidung ? (
        <p style={{ margin: 0 }} role="status">
          Bestätigt von {entscheidung.von} am {formatDateTime(entscheidung.am)}. Überweisungen gehen an diese IBAN.
        </p>
      ) : (
        <p style={{ margin: 0 }}>
          Prüfe die Bankverbindung über einen bekannten Weg beim Lieferanten, nicht über Telefonnummer oder E-Mail aus dieser Rechnung. Bis du sie übernimmst,
          lässt sich der Beleg unter Überweisungen nicht auswählen.
          {!booked && nurBeleg && " Nur für diesen Beleg übernehmen kannst du nach dem Buchen."}
        </p>
      )}
      {inhaber && (
        <div className="actions">
          {booked && nurBeleg && (
            <button type="button" className="btn" disabled={busy} onClick={() => void entscheiden({ wahl: "e-rechnung", kontaktIban: null, rechnungsIban })}>
              Nur für diesen Beleg übernehmen
            </button>
          )}
          <SpeichernKnopf busy={busy} onClick={onSpeichern} />
        </div>
      )}
      <NoticeBanner notice={notice} />
    </Hinweis>
  );
}

function SpeichernKnopf({ busy, onClick }: { busy: boolean; onClick: (() => void) | null }) {
  if (!onClick) return null;
  return (
    <button type="button" className="btn" disabled={busy} onClick={onClick}>
      Im Kontakt speichern
    </button>
  );
}

/** Welche IBAN bei einer Abweichung gilt, von wem entschieden */
function Entschieden({ entscheidung: { wahl, kontaktIban, von, am } }: { entscheidung: IbanEntscheidung }) {
  return (
    <p style={{ margin: 0 }} role="status">
      {wahl === "e-rechnung" && "Es gilt die IBAN der E-Rechnung, nur für diesen Beleg."}
      {wahl === "kontakt" && "Es gilt die bevorzugte IBAN des Kontakts."}
      {wahl === "bankverbindung" && <>Es gilt für diesen Beleg die IBAN {gruppierteIban(kontaktIban ?? "")} des Kontakts.</>} Entschieden von {von} am{" "}
      {formatDateTime(am)}.
    </p>
  );
}

function Hinweis({ entschieden, icon, titel, children }: { entschieden: boolean; icon: "alert" | "info"; titel: string; children: ReactNode }) {
  const headingId = useId();
  return (
    <section className={`banner${entschieden ? " banner-info" : ""}`} aria-labelledby={headingId} style={{ flexDirection: "column", gap: 8 }}>
      <h2 id={headingId} style={{ margin: 0, fontSize: 16, display: "flex", gap: 8, alignItems: "center" }}>
        <Icon name={icon} />
        {titel}
      </h2>
      {children}
    </section>
  );
}

/** Entscheidung nur für diesen Beleg; Fehler stehen im Hinweis selbst */
function useEntscheiden(documentId: string) {
  const router = useRouter();
  const decide = useServerFn(decideDocumentIbanFn);
  const { busy, notice, run } = useAction();
  const entscheiden = (decision: IbanDecisionInput) =>
    run(async () => {
      await decide({ data: { documentId, decision } });
      await router.invalidate();
    });
  return { busy, notice, entscheiden };
}
