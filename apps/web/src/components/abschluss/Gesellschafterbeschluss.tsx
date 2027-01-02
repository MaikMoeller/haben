import { addDays, beschlussErgebnis, formatEuro, type Abschluss, type Kontenrahmen } from "@haben/core";
import { useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useId, useState, type FormEvent } from "react";
import type { beschlussStand } from "../../server/modules/jahreserklaerung/index.ts";
import { erstelleBeschlussFn, unterschreibeBeschlussFn } from "../../server/functions/gesellschafterbeschluss.ts";
import { formatDate, formatDateTime } from "../../lib/format.ts";
import { useHeute } from "../../lib/heute.ts";
import { useAction } from "../../lib/use-action.ts";
import { useFokusNachSperre } from "../../lib/use-fokus-nach-sperre.ts";
import { datumFehler, useSubmitCheck } from "../../lib/use-submit-check.ts";
import { Field } from "../Field.tsx";
import { FilePicker } from "../FilePicker.tsx";
import { FormDialog } from "../FormDialog.tsx";
import { NoticeBanner } from "../NoticeBanner.tsx";
import { Status } from "../Status.tsx";
import { DatumFeld } from "../DatumFeld.tsx";
import { NewTabLink } from "../NewTabLink.tsx";

type Stand = Awaited<ReturnType<typeof beschlussStand>>;
type Props = { year: number; stichtag: string; stand: Stand; report: Abschluss; kontenrahmen: Kontenrahmen; blockiert: string | null };
const dateiUrl = (id: string, art: "vorlage" | "unterschrift") => `/api/gesellschafterbeschluss/${id}?art=${art}`;

/** Beschlussfassung bleibt eine Handlung des Gesellschafters; ein erzeugtes PDF ist nur eine Vorlage. */
export function Gesellschafterbeschluss(props: Props) {
  const [offen, setOffen] = useState(false);
  const grund = props.blockiert || props.stand.hinweis;
  return (
    <section className="card stack" aria-labelledby="beschluss-heading">
      <h2 id="beschluss-heading" style={{ margin: 0 }}>
        Gesellschafterprotokoll
      </h2>
      <p className="small muted" style={{ margin: 0, maxWidth: 760 }}>
        Für eine GmbH mit einem Gesellschafter: Jahresabschluss feststellen und Gewinn oder Verlust auf neue Rechnung vortragen. Prüfe die Vorlage,
        unterschreibe sie und lege das unterschriebene PDF hier ab. Eine Geschäftsführerentlastung und eine Ausschüttung sind nicht enthalten.
      </p>
      {grund ? (
        <p className="small" style={{ margin: 0 }}>
          {grund}
        </p>
      ) : (
        <div className="actions">
          <button type="button" className="btn" onClick={() => setOffen(true)}>
            Beschlussvorlage erstellen
          </button>
        </div>
      )}
      <FormDialog open={offen} title={`Beschlussvorlage ${props.year}`} onClose={() => setOffen(false)}>
        <BeschlussForm {...props} onClose={() => setOffen(false)} />
      </FormDialog>
      {props.stand.vorlagen.map((v) => (
        <BeschlussVerlauf key={v.id} vorlage={v} blockiert={props.blockiert} />
      ))}
    </section>
  );
}

function BeschlussForm({ year, stichtag, stand, report, kontenrahmen, onClose }: Props & { onClose: () => void }) {
  const today = useHeute();
  const erstellen = useServerFn(erstelleBeschlussFn);
  const router = useRouter();
  const { busy, notice, run } = useAction();
  useFokusNachSperre(busy);
  const [werte, setWerte] = useState({
    gesellschafter: stand.gesellschafter,
    ort: stand.ort,
    datum: today,
    fassungDatum: today,
    fassungBezeichnung: `Jahresabschluss ${year} mit Bilanz, GuV und ergänzenden Angaben`,
  });
  const [allein, setAllein] = useState(false);
  const [geprueft, setGeprueft] = useState(false);
  // Nach dem Bilanzstichtag, dem Ende des Wirtschaftsjahres; der Server prüft dasselbe (gesellschafterbeschluss.ts)
  const min = addDays(stichtag, 1);
  const { form, error, check } = useSubmitCheck({
    gesellschafter: werte.gesellschafter.trim() ? null : "Trag den Alleingesellschafter ein.",
    ort: werte.ort.trim() ? null : "Trag den Ort ein.",
    datum: datumFehler(werte.datum, min, today),
    fassungDatum: datumFehler(werte.fassungDatum, min, werte.datum),
    fassungBezeichnung: werte.fassungBezeichnung.trim() ? null : "Bezeichne die vollständige Abschlussfassung.",
    allein: allein ? null : "Bestätige die alleinige Beteiligung.",
    geprueft: geprueft ? null : "Prüfe den vollständigen Abschluss und den Vortrag.",
  });
  const ergebnis = beschlussErgebnis(report, kontenrahmen);
  async function speichern(e: FormEvent) {
    e.preventDefault();
    if (!check()) return;
    await run(async () => {
      await erstellen({ data: { year, ...werte, alleinigerGesellschafter: true, geprueft: true } });
      await router.invalidate();
      onClose();
    });
  }
  return (
    <form ref={form} onSubmit={speichern} noValidate>
      <fieldset className="fieldset-plain stack" disabled={busy}>
        <BeschlussFelder werte={werte} setWerte={setWerte} error={error} min={min} today={today} />
        <p className="small">
          Die bezeichnete Fassung ist der vollständige Jahresabschluss. Das Protokoll enthält dessen Eckwerte; es ersetzt Bilanz, GuV und ergänzende Angaben
          nicht. Prüfe auch, dass der Gesellschaftsvertrag den vollständigen Ergebnisvortrag erlaubt (§ 29 Abs. 2 GmbHG).
        </p>
        <dl className="facts" style={{ gridTemplateColumns: "minmax(0, 1fr) auto" }}>
          <dt>Bisheriger Gewinn-/Verlustvortrag</dt>
          <dd className="amount">{formatEuro(ergebnis.ergebnisvortrag)}</dd>
          <dt>Jahresergebnis</dt>
          <dd className="amount">{formatEuro(ergebnis.jahresergebnis)}</dd>
          <dt>Auf neue Rechnung vorzutragen</dt>
          <dd className="amount">{formatEuro(ergebnis.neuerVortrag)}</dd>
        </dl>
        <Bestaetigung label="Ich halte sämtliche Geschäftsanteile der GmbH." error={error("allein")} checked={allein} onChange={setAllein} />
        <Bestaetigung
          label="Ich habe den vollständigen Jahresabschluss und den Ergebnisvortrag geprüft."
          error={error("geprueft")}
          checked={geprueft}
          onChange={setGeprueft}
        />
      </fieldset>
      <NoticeBanner notice={notice} />
      <div className="actions">
        <button type="button" className="btn" disabled={busy} onClick={onClose}>
          Abbrechen
        </button>
        <button type="submit" className="btn btn-primary" disabled={busy}>
          PDF erstellen
        </button>
      </div>
    </form>
  );
}

function BeschlussVerlauf({ vorlage: v, blockiert }: { vorlage: Stand["vorlagen"][number]; blockiert: string | null }) {
  const [offen, setOffen] = useState(false);
  return (
    <div className="stack" style={{ borderTop: "1px solid var(--border-color)", paddingTop: 16 }}>
      <div className="actions">
        <strong>Beschluss vom {formatDate(v.snapshot.datum)}</strong>
        <Status tone={v.dateien.length ? "ok" : "neutral"} draft={!v.dateien.length} inline>
          {v.dateien.length ? "Unterschrieben abgelegt" : "Vorlage"}
        </Status>
      </div>
      <p className="small muted" style={{ margin: 0 }}>
        Abschlussfassung: {v.snapshot.fassungBezeichnung} vom {formatDate(v.snapshot.fassungDatum)}. Erstellt {formatDateTime(v.createdAt)}.
      </p>
      <div className="actions">
        <NewTabLink className="btn" href={dateiUrl(v.id, "vorlage")}>
          Vorlage als PDF öffnen
        </NewTabLink>
        {!blockiert && (
          <button type="button" className="btn" onClick={() => setOffen(true)}>
            {v.dateien.length ? "Weitere Fassung ablegen" : "Unterschriebenes Protokoll ablegen"}
          </button>
        )}
      </div>
      {v.dateien.length > 0 && (
        <ul className="stack" style={{ margin: 0 }}>
          {v.dateien.map((f) => (
            <li key={f.id} style={{ overflowWrap: "anywhere" }}>
              <NewTabLink href={dateiUrl(f.id, "unterschrift")}>{f.filename}</NewTabLink> · {formatDateTime(f.createdAt)}
              {f.note && (
                <p className="small" style={{ margin: 0 }}>
                  {f.note}
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
      <FormDialog open={offen} title="Unterschriebenes Protokoll ablegen" onClose={() => setOffen(false)}>
        <UnterschriftForm vorlage={v} weitere={v.dateien.length > 0} onClose={() => setOffen(false)} />
      </FormDialog>
    </div>
  );
}

function UnterschriftForm({ vorlage, weitere, onClose }: { vorlage: Stand["vorlagen"][number]; weitere: boolean; onClose: () => void }) {
  const upload = useServerFn(unterschreibeBeschlussFn);
  const router = useRouter();
  const { busy, notice, run } = useAction();
  useFokusNachSperre(busy);
  const [file, setFile] = useState<File | null>(null);
  const [note, setNote] = useState("");
  const [bestatigt, setBestaetigt] = useState(false);
  const { form, error, check } = useSubmitCheck({
    file: file ? null : "Wähle das unterschriebene PDF.",
    note: weitere && !note.trim() ? "Erläutere die weitere Fassung." : null,
    bestaetigt: bestatigt ? null : "Prüfe und bestätige die Datei.",
  });
  async function speichern(e: FormEvent) {
    e.preventDefault();
    if (!check() || !file) return;
    const data = new FormData();
    data.set("id", vorlage.id);
    data.set("file", file);
    data.set("note", note);
    data.set("unterschrieben", "true");
    await run(async () => {
      await upload({ data });
      await router.invalidate();
      onClose();
    });
  }
  return (
    <form ref={form} onSubmit={speichern} noValidate>
      <fieldset className="fieldset-plain stack" disabled={busy}>
        <p className="small" style={{ margin: 0, overflowWrap: "anywhere" }}>
          Beschluss vom {formatDate(vorlage.snapshot.datum)} für {vorlage.year}. Abschlussfassung: {vorlage.snapshot.fassungBezeichnung} vom{" "}
          {formatDate(vorlage.snapshot.fassungDatum)}.
        </p>
        <Field label="Unterschriebenes PDF" hint="Höchstens 20 MB. Gespeicherte Fassungen bleiben erhalten." error={error("file")}>
          {(c) => <FilePicker {...c} accept="application/pdf" required onChange={(e) => setFile(e.target.files?.[0] ?? null)} />}
        </Field>
        <Field label={weitere ? "Grund der weiteren Fassung" : "Notiz (optional)"} error={error("note")}>
          {(c) => <textarea {...c} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} rows={2} />}
        </Field>
        <Bestaetigung
          label="Das Protokoll ist unterschrieben und entspricht dieser Vorlage einschließlich Beschlusstag."
          error={error("bestaetigt")}
          checked={bestatigt}
          onChange={setBestaetigt}
        />
        <p className="small muted">Haben prüft die Unterschrift nicht. Die Ablage übermittelt nichts an Finanzamt oder Unternehmensregister.</p>
      </fieldset>
      <NoticeBanner notice={notice} />
      <div className="actions">
        <button type="button" className="btn" disabled={busy} onClick={onClose}>
          Abbrechen
        </button>
        <button type="submit" className="btn btn-primary" disabled={busy}>
          Protokoll ablegen
        </button>
      </div>
    </form>
  );
}

function Bestaetigung({ label, error, checked, onChange }: { label: string; error: string | undefined; checked: boolean; onChange: (value: boolean) => void }) {
  const id = useId();
  return (
    <div className="checkbox-hinted">
      <label className="checkbox">
        <input
          type="checkbox"
          checked={checked}
          onChange={(event) => onChange(event.target.checked)}
          required
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? id : undefined}
        />
        {label}
      </label>
      {error && (
        <span id={id} className="field-error">
          {error}
        </span>
      )}
    </div>
  );
}

type BeschlussWerte = { gesellschafter: string; ort: string; datum: string; fassungDatum: string; fassungBezeichnung: string };

function BeschlussFelder({
  werte,
  setWerte,
  error,
  min,
  today,
}: {
  werte: BeschlussWerte;
  setWerte: (werte: BeschlussWerte) => void;
  error: (key: keyof BeschlussWerte) => string | undefined;
  min: string;
  today: string;
}) {
  return (
    <>
      {(
        [
          ["gesellschafter", "Alleingesellschafter"],
          ["ort", "Ort der Beschlussfassung"],
          ["fassungBezeichnung", "Bezeichnung der Abschlussfassung"],
        ] as const
      ).map(([key, label]) => (
        <Field key={key} label={label} error={error(key)}>
          {(c) => (
            <input
              {...c}
              name={key}
              autoComplete={key === "gesellschafter" ? "name" : key === "ort" ? "address-level2" : "off"}
              value={werte[key]}
              onChange={(e) => setWerte({ ...werte, [key]: e.target.value })}
              maxLength={200}
              required
            />
          )}
        </Field>
      ))}
      {(
        [
          ["fassungDatum", "Abschlussfassung vom"],
          ["datum", "Beschlusstag"],
        ] as const
      ).map(([key, label]) => (
        <Field key={key} label={label} error={error(key)}>
          {(c) => (
            <DatumFeld
              {...c}
              min={min}
              max={key === "datum" ? today : werte.datum}
              value={werte[key]}
              onChange={(wert) => setWerte({ ...werte, [key]: wert })}
              required
            />
          )}
        </Field>
      ))}
    </>
  );
}
