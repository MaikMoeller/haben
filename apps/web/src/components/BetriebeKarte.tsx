import { ART_DES_BETRIEBS_MAX, BETRIEBE_HINWEIS, EINKUNFTSARTEN, EINKUNFTSART_KEYS, type Bundesland, type Einkunftsart } from "@haben/core";
import { useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { errorMessage, fehlerFelder } from "../lib/format.ts";
import { useAction } from "../lib/use-action.ts";
import { useFokusNachSperre } from "../lib/use-fokus-nach-sperre.ts";
import { useSubmitCheck } from "../lib/use-submit-check.ts";
import { createBetriebFn, saveBetriebe, updateBetriebFn, type getBetriebe } from "../server/functions/kostenstellen.ts";
import { BetriebSteuerdaten, steuerWerteAus, steuerWerteSenden, useSteuerFehler, type BetriebSteuerWerte } from "./BetriebSteuerdaten.tsx";
import { Field } from "./Field.tsx";
import { NoticeBanner } from "./NoticeBanner.tsx";
import { Select } from "./Select.tsx";

type Betrieb = Awaited<ReturnType<typeof getBetriebe>>[number];
type Action = Pick<ReturnType<typeof useAction>, "busy" | "run" | "setNotice">;
const nameError = (name: string) => (!name.trim() ? "Gib einen Namen ein." : null);
const einkunftsartLesen = (value: string): Einkunftsart | null => EINKUNFTSART_KEYS.find((key) => key === value) ?? null;

/** Vorsteuerabzug des Betriebs (§ 15 Abs. 2 und 4 UStG, #484): wie die Firmendaten (null), mit oder ohne */
type Abzug = "firma" | "mit" | "ohne";
const abzugLesen = (wert: boolean | null): Abzug => (wert === null ? "firma" : wert ? "ohne" : "mit");
const abzugSpeichern = (wert: Abzug): boolean | null => (wert === "firma" ? null : wert === "ohne");
const abzugOptionen = (firmaOhne: boolean) => [
  { value: "firma", label: `Wie Firmendaten (${firmaOhne ? "ohne" : "mit"})` },
  { value: "mit", label: "Mit" },
  { value: "ohne", label: "Ohne" },
];
const abzugLesenAuswahl = (value: string): Abzug => (value === "mit" || value === "ohne" ? value : "firma");
const ABZUG_HINWEIS =
  "Ohne Vorsteuerabzug, wenn der Betrieb nur steuerfreie Umsätze ausführt, die den Abzug ausschließen, etwa Heilbehandlung oder Unterricht nach § 4 UStG (§ 15 Abs. 2 und 3). Gilt für Belege, die du danach buchst; gehören Positionen eines Belegs zu Betrieben mit und ohne Abzug, teilt Haben die Vorsteuer je Position.";

/** Der Name geht als Art des Betriebs in die Anlage EÜR; ein längerer sperrt die Abgabe (betriebIssues), darum steht die Grenze am Feld */
const NAME_HINWEIS = `Geht als Art des Betriebs in die Anlage EÜR, dort höchstens ${ART_DES_BETRIEBS_MAX} Zeichen.`;

const einkunftsartOptionen = EINKUNFTSART_KEYS.map((key) => ({ value: key, label: EINKUNFTSARTEN[key] }));

/**
 * Mehrere Betriebe für ein Einzelunternehmen oder einen e.K. (#484): Schalter, Betriebe und ihre Einkunftsart. Der Betrieb
 * einer KOST1-Kostenstelle wird beim Anlegen der Kostenstelle gewählt (CostCentersCard). Der Haken speichert sofort wie
 * SphaerenSchalter; das erste Einschalten legt den ersten Betrieb aus den Firmendaten an.
 */
export function BetriebeKarte({
  betriebe,
  aktiv,
  firmaOhneVorsteuerabzug,
  firmaBundesland,
  offenerBetrieb,
}: {
  betriebe: Betrieb[];
  aktiv: boolean;
  firmaOhneVorsteuerabzug: boolean;
  firmaBundesland: Bundesland | null;
  /** Dieser Betrieb steht zum Bearbeiten offen und hat den Fokus, etwa nach dem Link von einem Hinweis der Jahreserklärung */
  offenerBetrieb?: string | undefined;
}) {
  const router = useRouter();
  const save = useServerFn(saveBetriebe);
  const { busy, notice, run, setNotice } = useAction();
  const [checked, setChecked] = useState(aktiv);

  async function onToggle(next: boolean) {
    // Kein `disabled` während des Speicherns: Ein deaktiviertes Kästchen verlöre den Tastaturfokus
    if (busy) return;
    setChecked(next);
    const ok = await run(
      async () => {
        await save({ data: { mehrereBetriebe: next } });
        await router.invalidate();
      },
      next ? "Mehrere Betriebe eingeschaltet." : "Mehrere Betriebe ausgeschaltet.",
    );
    // Ohne Speichern bleibt der Haken, wie er war
    if (!ok) setChecked(!next);
  }

  return (
    <section className="card stack" aria-labelledby="betriebe-heading">
      <h2 id="betriebe-heading" style={{ margin: 0 }}>
        Betriebe
      </h2>
      <div className="checkbox-hinted">
        <label className="checkbox">
          <input type="checkbox" checked={checked} onChange={(e) => void onToggle(e.target.checked)} aria-describedby="betriebe-hint" />
          <span>Mehrere Betriebe erfassen</span>
        </label>
        <span id="betriebe-hint" className="field-hint">
          Ordnet KOST1-Kostenstellen einem Betrieb zu, etwa Photovoltaik und Lehrtätigkeit. Die Auswertung „Betriebe“ zeigt Ertrag und Aufwand je Betrieb.
          Voranmeldung und Umsatzsteuererklärung bleiben gemeinsam, der Vorsteuerabzug richtet sich nach dem Betrieb. Je Betrieb ist eine eigene Anlage EÜR
          abzugeben; Haben übermittelt sie je Betrieb, mit dem Namen des Betriebs als Art des Betriebs.
        </span>
      </div>
      <NoticeBanner notice={notice} />
      {aktiv && (
        <BetriebeListe
          betriebe={betriebe}
          firmaOhne={firmaOhneVorsteuerabzug}
          firmaLand={firmaBundesland}
          offen={offenerBetrieb}
          busy={busy}
          run={run}
          setNotice={setNotice}
        />
      )}
    </section>
  );
}

function BetriebeListe({
  betriebe,
  firmaOhne,
  firmaLand,
  offen,
  busy,
  run,
  setNotice,
}: { betriebe: Betrieb[]; firmaOhne: boolean; firmaLand: Bundesland | null; offen: string | undefined } & Action) {
  return (
    <>
      <NeuerBetrieb firmaOhne={firmaOhne} firmaLand={firmaLand} busy={busy} run={run} setNotice={setNotice} />
      <div role="group" aria-label="Betriebe der Firma">
        {betriebe.map((betrieb) => (
          <BetriebZeile
            key={betrieb.id}
            betrieb={betrieb}
            firmaOhne={firmaOhne}
            firmaLand={firmaLand}
            offen={betrieb.id === offen}
            busy={busy}
            run={run}
            setNotice={setNotice}
          />
        ))}
      </div>
    </>
  );
}

/**
 * Ein doppelter Name steht am Feld statt als Meldung oben in der Karte (DESIGN.md, Felder): `versuche` nimmt den Fehler des
 * Servers, der das Feld „name“ nennt, und gibt jeden anderen weiter. Das Feld bekommt den Fokus nach dem Entsperren, nach
 * `useFokusNachSperre`. `zuruecksetzen` bei jeder Eingabe.
 */
function useNameFehler(busy: boolean) {
  const feld = useRef<HTMLInputElement | null>(null);
  const [fehler, setFehler] = useState<string | undefined>(undefined);
  const [fokus, setFokus] = useState(false);
  useEffect(() => {
    if (busy || !fokus) return;
    feld.current?.focus();
    setFokus(false);
  }, [busy, fokus]);
  async function versuche(work: () => Promise<unknown>): Promise<boolean> {
    setFehler(undefined);
    try {
      await work();
      return true;
    } catch (error) {
      if (!fehlerFelder(error).includes("name")) throw error;
      setFehler(errorMessage(error));
      setFokus(true);
      return false;
    }
  }
  return { feld, fehler, versuche, zuruecksetzen: () => setFehler(undefined) };
}

function NeuerBetrieb({ firmaOhne, firmaLand, busy, run, setNotice }: { firmaOhne: boolean; firmaLand: Bundesland | null } & Action) {
  const create = useServerFn(createBetriebFn);
  const router = useRouter();
  const [name, setName] = useState("");
  const [einkunftsart, setEinkunftsart] = useState<Einkunftsart | null>(null);
  const [abzug, setAbzug] = useState<Abzug>("firma");
  const leer: BetriebSteuerWerte = { steuernummer: "", bundesland: firmaLand, wIdnr: "" };
  const [steuer, setSteuer] = useState(leer);
  const steuerFehler = useSteuerFehler(busy);
  const { form, check, error } = useSubmitCheck({ name: nameError(name), einkunftsart: einkunftsart ? null : "Wähle die Einkunftsart." });
  useFokusNachSperre(busy);
  const doppelt = useNameFehler(busy);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!check() || !einkunftsart) return;
    void run(async () => {
      const daten = { name, einkunftsart, ohneVorsteuerabzug: abzugSpeichern(abzug), ...steuerWerteSenden(steuer) };
      if (!(await steuerFehler.versuche(() => doppelt.versuche(() => create({ data: daten }))))) return;
      setNotice({ tone: "ok", text: `Betrieb „${name.trim()}“ angelegt.` });
      setName("");
      setEinkunftsart(null);
      setAbzug("firma");
      setSteuer(leer);
      await router.invalidate();
    });
  }

  return (
    <form ref={form} onSubmit={submit} className="stack" aria-label="Neuer Betrieb" noValidate>
      <div className="form-row cols-2">
        <Field label="Name des Betriebs" hint={NAME_HINWEIS} error={error("name") ?? doppelt.fehler}>
          {(control) => (
            <input
              {...control}
              ref={doppelt.feld}
              value={name}
              maxLength={80}
              onChange={(e) => {
                setName(e.target.value);
                doppelt.zuruecksetzen();
              }}
              required
            />
          )}
        </Field>
        <Field label="Einkunftsart" error={error("einkunftsart")}>
          {(control) => (
            <Select
              {...control}
              value={einkunftsart ?? ""}
              onChange={(value) => setEinkunftsart(einkunftsartLesen(value))}
              options={[{ value: "", label: "Bitte wählen" }, ...einkunftsartOptionen]}
              disabled={busy}
            />
          )}
        </Field>
      </div>
      <Field label="Vorsteuerabzug" hint={ABZUG_HINWEIS}>
        {(control) => (
          <Select {...control} value={abzug} onChange={(value) => setAbzug(abzugLesenAuswahl(value))} options={abzugOptionen(firmaOhne)} disabled={busy} />
        )}
      </Field>
      <BetriebSteuerdaten werte={steuer} onChange={setSteuer} steuerFehler={steuerFehler} busy={busy} />
      <p className="muted small" style={{ margin: 0 }}>
        {BETRIEBE_HINWEIS}
      </p>
      <div className="actions">
        <button type="submit" className="btn btn-primary" disabled={busy}>
          Betrieb anlegen
        </button>
      </div>
    </form>
  );
}

function BetriebZeile({
  betrieb,
  firmaOhne,
  firmaLand,
  offen,
  busy,
  run,
  setNotice,
}: { betrieb: Betrieb; firmaOhne: boolean; firmaLand: Bundesland | null; offen: boolean } & Action) {
  const [editing, setEditing] = useState(offen);
  // Nach dem Schließen des Formulars kehrt der Fokus zu „Bearbeiten“ zurück; der Knopf entsteht erst dann neu
  const bearbeiten = useRef<HTMLButtonElement | null>(null);
  const [zurueck, setZurueck] = useState(false);
  useEffect(() => {
    if (editing || !zurueck) return;
    bearbeiten.current?.focus();
    setZurueck(false);
  }, [editing, zurueck]);
  const schliessen = () => {
    setEditing(false);
    setZurueck(true);
  };

  return (
    <div className="history-row">
      <div style={{ minWidth: 0, overflowWrap: "anywhere" }}>
        <div>{betrieb.name}</div>
        <div className="small muted">{betrieb.einkunftsart ? EINKUNFTSARTEN[betrieb.einkunftsart] : "Einkunftsart nicht angegeben"}</div>
        {betrieb.isFallback && <div className="small muted">Für Buchungen ohne KOST1</div>}
        {(betrieb.ohneVorsteuerabzug ?? firmaOhne) && <div className="small muted">Ohne Vorsteuerabzug</div>}
        {betrieb.steuernummer && <div className="small muted">Eigene Steuernummer {betrieb.steuernummer}</div>}
        {betrieb.wIdnr && <div className="small muted">W-IdNr {betrieb.wIdnr}</div>}
      </div>
      {editing ? (
        <BetriebBearbeiten betrieb={betrieb} firmaOhne={firmaOhne} firmaLand={firmaLand} busy={busy} run={run} setNotice={setNotice} onClose={schliessen} />
      ) : (
        <div className="actions">
          <button ref={bearbeiten} type="button" className="btn btn-sm" aria-label={`Betrieb ${betrieb.name} bearbeiten`} onClick={() => setEditing(true)}>
            Bearbeiten
          </button>
        </div>
      )}
    </div>
  );
}

/** Fehlt die Einkunftsart, beginnt die Auswahl bei „Bitte wählen“ und verlangt eine Wahl, statt eine vorzuwählen */
export function BetriebBearbeiten({
  betrieb,
  firmaOhne,
  firmaLand,
  busy,
  run,
  setNotice,
  onClose,
}: { betrieb: Betrieb; firmaOhne: boolean; firmaLand: Bundesland | null; onClose: () => void } & Action) {
  const router = useRouter();
  const update = useServerFn(updateBetriebFn);
  const [name, setName] = useState(betrieb.name);
  const [einkunftsart, setEinkunftsart] = useState<Einkunftsart | null>(betrieb.einkunftsart);
  const [abzug, setAbzug] = useState<Abzug>(abzugLesen(betrieb.ohneVorsteuerabzug));
  const [steuer, setSteuer] = useState(steuerWerteAus(betrieb, firmaLand));
  const steuerFehler = useSteuerFehler(busy);
  const { form, check, error } = useSubmitCheck({ name: nameError(name), einkunftsart: einkunftsart ? null : "Wähle die Einkunftsart." });
  useFokusNachSperre(busy);
  const doppelt = useNameFehler(busy);

  function saveEdit(event: FormEvent) {
    event.preventDefault();
    if (!check() || !einkunftsart) return;
    void run(async () => {
      const daten = { id: betrieb.id, name, einkunftsart, ohneVorsteuerabzug: abzugSpeichern(abzug), ...steuerWerteSenden(steuer) };
      if (!(await steuerFehler.versuche(() => doppelt.versuche(() => update({ data: daten }))))) return;
      setNotice({ tone: "ok", text: "Betrieb geändert." });
      await router.invalidate();
      onClose();
    });
  }

  return (
    <form ref={form} onSubmit={saveEdit} className="stack" style={{ minWidth: 0, maxWidth: "100%", overflowWrap: "anywhere" }} noValidate>
      <Field label={`Name von ${betrieb.name}`} hint={NAME_HINWEIS} error={error("name") ?? doppelt.fehler}>
        {(control) => (
          <input
            {...control}
            ref={doppelt.feld}
            value={name}
            maxLength={80}
            onChange={(e) => {
              setName(e.target.value);
              doppelt.zuruecksetzen();
            }}
            autoFocus
            required
          />
        )}
      </Field>
      <Field label={`Einkunftsart von ${betrieb.name}`} error={error("einkunftsart")}>
        {(control) => (
          <Select
            {...control}
            value={einkunftsart ?? ""}
            onChange={(value) => setEinkunftsart(einkunftsartLesen(value))}
            options={[{ value: "", label: "Bitte wählen" }, ...einkunftsartOptionen]}
            disabled={busy}
          />
        )}
      </Field>
      <Field label={`Vorsteuerabzug von ${betrieb.name}`} hint={ABZUG_HINWEIS}>
        {(control) => (
          <Select {...control} value={abzug} onChange={(value) => setAbzug(abzugLesenAuswahl(value))} options={abzugOptionen(firmaOhne)} disabled={busy} />
        )}
      </Field>
      <BetriebSteuerdaten werte={steuer} onChange={setSteuer} steuerFehler={steuerFehler} busy={busy} betrieb={betrieb.name} />
      <div className="actions">
        <button type="button" className="btn btn-sm" onClick={onClose}>
          Abbrechen
        </button>
        <button type="submit" className="btn btn-sm" disabled={busy}>
          Speichern
        </button>
      </div>
    </form>
  );
}
