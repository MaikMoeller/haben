import { Link, useLocation } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useId, useRef, useState, type RefObject } from "react";
import { EinklappAbschnitt } from "../../components/firma/EinklappAbschnitt.tsx";
import { Field } from "../../components/Field.tsx";
import { FilterLeiste, zaehlerText } from "../../components/ListenFilter.tsx";
import { Select } from "../../components/Select.tsx";
import { Status } from "../../components/Status.tsx";
import { ZeitraumPicker } from "../../components/ZeitraumPicker.tsx";
import {
  ABRUF_ANBIETER,
  ABRUF_ERGEBNISSE,
  AMAZON_REPORT_LABEL,
  ANBIETER_LABEL,
  AUSLOESER_LABEL,
  ERGEBNIS_LABEL,
  ERGEBNIS_TON,
  neueText,
  type AbrufAnbieter,
  type AbrufBezug,
  type AbrufErgebnis,
} from "../../lib/abrufprotokoll.ts";
import { formatDate, formatDateTime } from "../../lib/format.ts";
import type { ListenZeitraum } from "../../lib/listen-zeitraum.ts";
import { getAbrufprotokoll } from "../../server/functions/abrufprotokoll.ts";

/** Erste Seite für den Loader; „Mehr anzeigen“ lädt ältere Läufe über `before` nach */
export const ERSTE_SEITE = 25;
const NAECHSTE_SEITE = 50;

type Lauf = Awaited<ReturnType<typeof getAbrufprotokoll>>["eintraege"][number];

/**
 * Abrufprotokoll (#2874): je Lauf eine aufklappbare Zeile mit Zeitpunkt, Anbieter, Auslöser, Ergebnis und Zahl der neuen
 * Transaktionen bzw. Kurse. Zugeklappt bleibt der Verlauf selten Gebrauchtes; der letzte Lauf steht in der Überschrift.
 * Die Filter stehen in der Adresse (DESIGN.md › Filter über Listen), der Loader der Seite holt die erste Seite damit.
 */
/** Filter des Abrufprotokolls, wie sie in der Adresse der Einstellungen stehen (#2874) */
export type AbrufprotokollFilterDaten = { anbieter?: AbrufAnbieter; ergebnis?: AbrufErgebnis; von?: string; bis?: string };

export function AbrufprotokollAbschnitt({
  protokoll,
  filter,
  onFilter,
}: {
  protokoll: Awaited<ReturnType<typeof getAbrufprotokoll>>;
  filter: AbrufprotokollFilterDaten;
  onFilter: (aenderung: AbrufprotokollFilterDaten) => void;
}) {
  const laden = useServerFn(getAbrufprotokoll);
  const { anbieter, ergebnis } = filter;
  const zeitraum: ListenZeitraum = { von: filter.von, bis: filter.bis };
  const gefiltert = Boolean(anbieter || ergebnis || filter.von || filter.bis);
  const liste = useRef<HTMLDivElement>(null);
  const [offen, setOffen] = useState(false);
  const [eintraege, setEintraege] = useState(protokoll.eintraege);
  const [gesamt, setGesamt] = useState(protokoll.gesamt);
  const [hatMehr, setHatMehr] = useState(protokoll.hatMehr);
  const [busy, setBusy] = useState(false);
  const [fehler, setFehler] = useState<string | null>(null);
  const anker = useLocation({ select: (l) => l.hash });
  useEffect(() => {
    if (anker === "abrufprotokoll") setOffen(true);
  }, [anker]);
  // Nach einem Abruf oder einer Filteränderung liefert der Loader die erste Seite; sie ersetzt den Stand
  useEffect(() => {
    setEintraege(protokoll.eintraege);
    setGesamt(protokoll.gesamt);
    setHatMehr(protokoll.hatMehr);
    liste.current?.scrollTo({ top: 0 });
  }, [protokoll]);

  const kurz = protokoll.letzter
    ? `Letzter Lauf: ${formatDateTime(protokoll.letzter.gestartetAm)} · ${ERGEBNIS_LABEL[protokoll.letzter.ergebnis]}`
    : "Noch keine Läufe";

  async function mehrLaden() {
    setBusy(true);
    setFehler(null);
    try {
      const seite = await laden({
        data: { anbieter, ergebnis, von: filter.von, bis: filter.bis, before: eintraege.at(-1)?.id, limit: NAECHSTE_SEITE },
      });
      setEintraege((alt) => [...alt, ...seite.eintraege]);
      setGesamt(seite.gesamt);
      setHatMehr(seite.hatMehr);
    } catch {
      setFehler("Das Abrufprotokoll konnte nicht geladen werden.");
    } finally {
      setBusy(false);
    }
  }

  const zuruecksetzen = () => onFilter({ anbieter: undefined, ergebnis: undefined, von: undefined, bis: undefined });

  return (
    <div className="card verbindungen-weitere">
      <EinklappAbschnitt id="abrufprotokoll" titel="Abrufprotokoll" kurz={kurz} offen={offen} onOffen={setOffen} ebene={2}>
        {/* Ist das Protokoll schon ohne Filter leer, fehlt die Leiste (DESIGN.md › Filter über Listen) */}
        {(gefiltert || eintraege.length > 0) && (
          <AbrufprotokollFilter
            anbieter={anbieter}
            ergebnis={ergebnis}
            zeitraum={zeitraum}
            busy={busy}
            gezeigt={eintraege.length}
            gesamt={gesamt}
            onAnbieter={(wert) => onFilter({ anbieter: wert, ergebnis, von: filter.von, bis: filter.bis })}
            onErgebnis={(wert) => onFilter({ anbieter, ergebnis: wert, von: filter.von, bis: filter.bis })}
            onZeitraum={(neu) => onFilter({ anbieter, ergebnis, von: neu.von, bis: neu.bis })}
          />
        )}
        <AbrufprotokollInhalt
          eintraege={eintraege}
          hatMehr={hatMehr}
          busy={busy}
          fehler={fehler}
          gefiltert={gefiltert}
          liste={liste}
          onReset={zuruecksetzen}
          onMehr={mehrLaden}
        />
      </EinklappAbschnitt>
    </div>
  );
}

function AbrufprotokollFilter({
  anbieter,
  ergebnis,
  zeitraum,
  busy,
  gezeigt,
  gesamt,
  onAnbieter,
  onErgebnis,
  onZeitraum,
}: {
  anbieter: AbrufAnbieter | undefined;
  ergebnis: AbrufErgebnis | undefined;
  zeitraum: ListenZeitraum;
  busy: boolean;
  gezeigt: number;
  gesamt: number;
  onAnbieter: (wert: AbrufAnbieter | undefined) => void;
  onErgebnis: (wert: AbrufErgebnis | undefined) => void;
  onZeitraum: (zeitraum: ListenZeitraum) => void;
}) {
  return (
    <FilterLeiste label="Abrufprotokoll filtern" zaehler={zaehlerText(gezeigt, gesamt, ["Lauf", "Läufe", "Läufen"])}>
      <ZeitraumPicker zeitraum={zeitraum} onChange={onZeitraum} />
      <Field label="Anbieter" hideLabel>
        {(control) => (
          <Select
            {...control}
            value={anbieter ?? ""}
            disabled={busy}
            onChange={(wert) => onAnbieter((wert || undefined) as AbrufAnbieter | undefined)}
            options={[{ value: "", label: "Alle Anbieter" }, ...ABRUF_ANBIETER.map((wert) => ({ value: wert, label: ANBIETER_LABEL[wert] }))]}
          />
        )}
      </Field>
      <Field label="Ergebnis" hideLabel>
        {(control) => (
          <Select
            {...control}
            value={ergebnis ?? ""}
            disabled={busy}
            onChange={(wert) => onErgebnis((wert || undefined) as AbrufErgebnis | undefined)}
            options={[{ value: "", label: "Alle Ergebnisse" }, ...ABRUF_ERGEBNISSE.map((wert) => ({ value: wert, label: ERGEBNIS_LABEL[wert] }))]}
          />
        )}
      </Field>
    </FilterLeiste>
  );
}

function AbrufprotokollInhalt({
  eintraege,
  hatMehr,
  busy,
  fehler,
  gefiltert,
  liste,
  onReset,
  onMehr,
}: {
  eintraege: Lauf[];
  hatMehr: boolean;
  busy: boolean;
  fehler: string | null;
  gefiltert: boolean;
  liste: RefObject<HTMLDivElement | null>;
  onReset: () => void;
  onMehr: () => void;
}) {
  return (
    <>
      {fehler && (
        <p className="banner banner-danger" role="status">
          {fehler}
        </p>
      )}
      {eintraege.length === 0 ? (
        <p className="small muted" style={{ margin: 0 }}>
          {gefiltert ? "Keine Läufe für diesen Filter." : "Noch keine Abrufe. Der nächste Lauf erscheint hier."}
          {gefiltert && (
            <>
              {" "}
              <button type="button" className="link-button" disabled={busy} onClick={onReset}>
                Filter zurücksetzen
              </button>
            </>
          )}
        </p>
      ) : (
        <div
          ref={liste}
          className="abrufprotokoll-liste"
          // biome-ignore lint/a11y/noNoninteractiveTabindex: Der Bereich rollt und nimmt dafür den Fokus an (WCAG 2.1.1)
          tabIndex={0}
          role="region"
          aria-label="Abrufe"
        >
          {eintraege.map((lauf) => (
            <AbrufprotokollZeile key={lauf.id} lauf={lauf} />
          ))}
        </div>
      )}
      {hatMehr && (
        <button type="button" className="btn btn-ghost" disabled={busy} onClick={onMehr}>
          Mehr anzeigen
        </button>
      )}
    </>
  );
}

function protokollZeitraum(von: string | null, bis: string | null): string | null {
  if (!von && !bis) return null;
  return [von ? formatDate(von) : null, bis ? formatDate(bis) : null].filter(Boolean).join("–");
}

function protokollUmsaetze(n: number): string {
  return n === 0 ? "keine neuen Transaktionen" : `${n.toLocaleString("de-DE")} ${n === 1 ? "neue Transaktion" : "neue Transaktionen"}`;
}

function AbrufprotokollZeile({ lauf }: { lauf: Lauf }) {
  const [offen, setOffen] = useState(false);
  const inhalt = useId();
  const verbindung = lauf.verbindungName && lauf.verbindungName !== ANBIETER_LABEL[lauf.anbieter] ? ` · ${lauf.verbindungName}` : "";
  return (
    <div className="abrufprotokoll-zeile">
      {/* Ein Knopf mit aria-expanded statt <details>, wie in DESIGN.md › Aufklappen für Zeilen ohne EinklappAbschnitt */}
      <button type="button" className="abrufprotokoll-knopf" aria-expanded={offen} aria-controls={inhalt} onClick={() => setOffen((o) => !o)}>
        <span className={`abrufprotokoll-pfeil${offen ? " offen" : ""}`} aria-hidden="true">
          ›
        </span>
        <span className="abrufprotokoll-kopf">
          <span className="abrufprotokoll-zeit">{formatDateTime(lauf.gestartetAm)}</span>
          <span>
            {ANBIETER_LABEL[lauf.anbieter]}
            {verbindung}
          </span>
          <span className="small muted">{AUSLOESER_LABEL[lauf.ausloeser]}</span>
          <Status tone={ERGEBNIS_TON[lauf.ergebnis]} inline emphasis={lauf.ergebnis === "fehler" ? "urgent" : undefined}>
            {ERGEBNIS_LABEL[lauf.ergebnis]}
          </Status>
          <span className="small muted">{neueText(lauf.anbieter, lauf.neueUmsaetze, lauf.neueKurse, lauf.geaenderteKurse)}</span>
        </span>
      </button>
      {/* Der Inhalt bleibt im Dokument, damit aria-controls immer auf ein vorhandenes Element zeigt; zugeklappt ist er hidden */}
      <div id={inhalt} hidden={!offen}>
        {lauf.meldung && <p className="small abrufprotokoll-meldung">{lauf.meldung}</p>}
        {lauf.bezug.length > 0 && (
          <ul className="abrufprotokoll-bezug">
            {lauf.bezug.map((bezug, index) => (
              <BezugZeile key={`${bezug.art}-${index}`} bezug={bezug} />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function BezugZeile({ bezug }: { bezug: AbrufBezug }) {
  if (bezug.art === "konto") {
    const zeitraum = protokollZeitraum(bezug.von, bezug.bis);
    return (
      <li>
        {bezug.kontoName}
        {zeitraum ? ` · ${zeitraum}` : ""} · {protokollUmsaetze(bezug.neu)}{" "}
        <Link to="/bank" search={{ konto: bezug.kontoId, von: bezug.von ?? undefined, bis: bezug.bis ?? undefined, filter: "alle" }}>
          Umsätze ansehen
        </Link>
      </li>
    );
  }
  const zeitraum = protokollZeitraum(bezug.von, bezug.bis);
  return (
    <li>
      {bezug.marketplace ?? "Amazon"} · {AMAZON_REPORT_LABEL[bezug.ergebnis] ?? bezug.ergebnis}
      {zeitraum ? ` · ${zeitraum}` : ""}
      {bezug.kontoId && (
        <>
          {" "}
          <Link to="/bank" search={{ konto: bezug.kontoId, von: bezug.von ?? undefined, bis: bezug.bis ?? undefined, filter: "alle" }}>
            Umsätze ansehen
          </Link>
        </>
      )}
    </li>
  );
}
