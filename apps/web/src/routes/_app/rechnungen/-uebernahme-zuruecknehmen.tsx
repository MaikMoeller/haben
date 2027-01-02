import { belegartWorte, formatEuro, kaeuferAnzeige, periodKey, periodLabel, periodsLabel, type VatPeriod } from "@haben/core";
import { Link, useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { Fragment, useRef, useState } from "react";
import { ConfirmDialog } from "../../../components/ConfirmDialog.tsx";
import { Field } from "../../../components/Field.tsx";
import { Icon } from "../../../components/Icon.tsx";
import { formatDate } from "../../../lib/format.ts";
import type { useAction } from "../../../lib/use-action.ts";
import { meldungMitFokus } from "../../../lib/fokus-woanders.ts";
import { wirkungText } from "../../../lib/voranmeldung-frage.ts";
import { meldeGebucht, mitVoranmeldungFrage } from "../../../lib/voranmeldung-rueckfrage.ts";
import { getRuecknahmeFolgen, withdrawForeignInvoiceFn } from "../../../server/functions/fremdrechnung-ruecknahme.ts";
import type { Detail } from "./-rechnung-daten.ts";

type Folgen = Awaited<ReturnType<typeof getRuecknahmeFolgen>>;

const ZM_BERICHTIGEN =
  "Waren Kunde, Betrag oder Steuerfall falsch, berichtige sie innerhalb eines Monats, nachdem du den Fehler erkannt hast (§ 18a Abs. 10 UStG).";
// Erst danach: Dazwischen fehlt die Rechnung ganz. Die Pflicht gilt nur für zu wenig gemeldete Steuer (lib/voranmeldung-frage.ts)
const VORANMELDUNG_BERICHTIGEN =
  "Waren Beträge, Datum oder Steuerfall falsch, prüfe sie nach der neuen Übernahme: Zu wenig gemeldete Steuer musst du dann unverzüglich berichtigen (§ 153 Abs. 1 AO), zu viel gemeldete kannst du berichtigen.";

/** Was vor der Rücknahme zu wissen ist, je Punkt ein Satz mit der Folge zuerst; leer ohne Besonderheit */
export function ruecknahmeHinweise({ voranmeldungen, zm }: Folgen, gemahnt: boolean): string[] {
  return [
    ...(zm.length > 0
      ? [
          `${zm.length > 1 ? "Die abgegebenen Zusammenfassenden Meldungen" : "Die abgegebene Zusammenfassende Meldung"} ${periodsLabel(zm)} ${zm.length > 1 ? "nennen" : "nennt"} diesen Kunden. ${ZM_BERICHTIGEN}`,
        ]
      : []),
    ...(voranmeldungen.length > 0
      ? [
          voranmeldungen.length > 1
            ? `Die Voranmeldungen ${periodsLabel(voranmeldungen)} sind schon abgegeben. War nur der Kunde falsch, stimmen sie nach der neuen Übernahme wieder. ${VORANMELDUNG_BERICHTIGEN}`
            : `Die Voranmeldung ${periodsLabel(voranmeldungen)} ist schon abgegeben. War nur der Kunde falsch, stimmt sie nach der neuen Übernahme wieder. ${VORANMELDUNG_BERICHTIGEN}`,
        ]
      : []),
    ...(gemahnt ? ["Zu dieser Rechnung gibt es schon eine Mahnung. Sag dem Empfänger Bescheid, falls sie an den falschen Kunden ging."] : []),
  ];
}

/** Je abgegebener Voranmeldung die Änderung der Steuer, als Zeile im Dialog (DESIGN.md, Rückfrage vor dem Buchen) */
export const wirkungAlsFakten = (voranmeldungen: Folgen["voranmeldungen"]) =>
  voranmeldungen.map((v) => ({ label: `Voranmeldung ${periodLabel(v)}`, value: wirkungText(v) }));

/** Dritter Weg unter „Korrigieren“ (#3969): eine falsch erfasste Übernahme zurücknehmen, ohne Stornorechnung und ohne neue Nummer */
export function UebernahmeZuruecknehmen({ data, action }: { data: Detail; action: Pick<ReturnType<typeof useAction>, "busy" | "run" | "setNotice"> }) {
  const { invoice, uebernahme } = data;
  const { wort } = belegartWorte(invoice.documentType);
  const router = useRouter();
  const pruefen = useServerFn(getRuecknahmeFolgen);
  const zuruecknehmen = useServerFn(withdrawForeignInvoiceFn);
  const knopf = useRef<HTMLButtonElement>(null);
  const [folgen, setFolgen] = useState<Folgen | null>(null);
  const [grund, setGrund] = useState("");
  if (!uebernahme || uebernahme.zurueckgenommen) return null;
  const oeffnen = () =>
    void action.run(async () => {
      const ergebnis = await pruefen({ data: invoice.id });
      setGrund("");
      setFolgen(ergebnis);
    });
  const bestaetigt = (betroffen: Folgen["voranmeldungen"]) =>
    void action.run(async () => {
      const voranmeldungen = betroffen.map(periodKey);
      // Die Voranmeldungen standen schon im Dialog; nur eine inzwischen abgegebene fragt noch einmal
      await mitVoranmeldungFrage((optionen: { data: { id: string; grund: string; voranmeldungen?: string[] } }) =>
        zuruecknehmen({ data: { ...optionen.data, voranmeldungen: [...voranmeldungen, ...(optionen.data.voranmeldungen ?? [])] } }),
      )({ data: { id: invoice.id, grund } });
      await router.invalidate({ sync: true });
      // Mit der Karte „Korrigieren“ verschwindet der Knopf
      action.setNotice(meldungMitFokus("Übernahme zurückgenommen.", knopf.current));
      if (betroffen.length > 0) meldeGebucht(betroffen, "buchen");
    });
  const buyer = invoice.buyer as { name: string } | null;
  return (
    <div className="korrektur-aktion">
      <button
        ref={knopf}
        type="button"
        className="btn btn-danger"
        onClick={oeffnen}
        disabled={action.busy || uebernahme.problem !== null}
        aria-describedby="amend-withdraw-hint"
      >
        Übernahme zurücknehmen
      </button>
      <p id="amend-withdraw-hint" className="field-hint">
        {uebernahme.problem ?? `Nur wenn du die ${wort} falsch übernommen hast, etwa beim falschen Kunden. Danach übernimmst du dieselbe Datei neu.`}
      </p>
      <ConfirmDialog
        open={folgen !== null}
        title="Übernahme zurücknehmen?"
        facts={[
          { label: "Nummer", value: invoice.number ?? "–" },
          ...(buyer ? [{ label: "Kunde", value: kaeuferAnzeige(buyer) }] : []),
          { label: "Betrag", value: formatEuro(invoice.gross), strong: true },
          ...wirkungAlsFakten(folgen?.voranmeldungen ?? []),
        ]}
        confirmLabel="Zurücknehmen"
        danger
        fokusDanach={knopf}
        onConfirm={() => bestaetigt(folgen?.voranmeldungen ?? [])}
        onClose={() => setFolgen(null)}
      >
        <p>
          Nur für Fehler beim Übernehmen. Ist die {wort} selbst falsch oder das Geschäft nicht zustande gekommen, brauchst du ein Storno oder eine Korrektur.
        </p>
        <p>
          Haben bucht die {wort} am Tag der ursprünglichen Buchung zurück, ohne Stornorechnung. Ihre Nummer ist danach für die neue Übernahme frei; die
          zurückgenommene {wort} bleibt in der Liste.
        </p>
        {folgen &&
          ruecknahmeHinweise(folgen, data.dunnings.length > 0).map((text) => (
            <div key={text} className="banner banner-warn" role="status">
              <Icon name="alert" />
              <span>{text}</span>
            </div>
          ))}
        <Field label="Grund (optional)">
          {(control) => <input {...control} value={grund} maxLength={500} onChange={(e) => setGrund(e.target.value)} placeholder="z. B. falscher Kunde" />}
        </Field>
      </ConfirmDialog>
    </div>
  );
}

function ZmLinks({ zeitraeume }: { zeitraeume: readonly VatPeriod[] }) {
  return zeitraeume.map((zeitraum, index) => (
    <Fragment key={periodKey(zeitraum)}>
      {index > 0 && ", "}
      <Link to="/umsatzsteuer/zm/$quartal" params={{ quartal: periodKey(zeitraum) }}>
        {periodLabel(zeitraum)}
      </Link>
    </Fragment>
  ));
}

/** Im Kopf der zurückgenommenen Rechnung: wann, warum und wie es weitergeht; dazu die ZM, solange sie den alten Kunden nennt */
export function UebernahmeZurueckgenommen({ data, inhaber }: { data: Detail; inhaber: boolean }) {
  const stand = data.uebernahme?.zurueckgenommen;
  if (!stand) return null;
  return (
    <>
      <div className="banner banner-danger" role="status">
        <Icon name="alert" />
        <span>
          Übernahme zurückgenommen am {formatDate(stand.am)}
          {stand.grund && ` (${stand.grund})`}.
          {stand.neu && (
            <>
              {" "}
              Neu übernommen als{" "}
              <Link to="/rechnungen/$id" params={{ id: stand.neu.id }}>
                {belegartWorte(data.invoice.documentType).wort} {stand.neu.number}
              </Link>
              .
            </>
          )}
          {inhaber && !stand.neu && (
            <>
              {" "}
              {stand.wartet ? "Die Datei wartet wieder unter „Zu übernehmen“ auf der Seite " : "Neu übernehmen kannst du die Datei auf der Seite "}
              <Link to="/rechnungen">Rechnungen</Link>.
            </>
          )}
        </span>
      </div>
      {stand.zm.length > 0 && (
        <div className="banner banner-warn" role="status">
          <Icon name="alert" />
          <span>
            Für diesen Kunden weicht Haben von der abgegebenen Zusammenfassenden Meldung ab:{" "}
            {inhaber ? <ZmLinks zeitraeume={stand.zm} /> : periodsLabel(stand.zm)}. {ZM_BERICHTIGEN}
          </span>
        </div>
      )}
    </>
  );
}
