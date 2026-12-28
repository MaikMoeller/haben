import { meldungMitFokus } from "../../lib/fokus-woanders.ts";
import { tabTitel } from "../../lib/tab-titel.ts";
import { gewinnermittlungImJahr, currentYear, type Kontenrahmen, type Rechtsform } from "@haben/core";
import { createFileRoute, Link, redirect, useRouter, type LinkProps } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { type FormEvent, useRef, useState } from "react";
import { ConfirmDialog } from "../../components/ConfirmDialog.tsx";
import { BereichFragen, StartFrage, UnternehmenFragen } from "../../components/EinrichtungFragen.tsx";
import { GruendungFrage } from "../../components/GruendungFrage.tsx";
import { NoticeBanner } from "../../components/NoticeBanner.tsx";
import { BEREICH_SCHRITTE, nurGefragteAntworten } from "../../lib/bereiche.ts";
import { type Antworten, antwortenAus, erneutDurchgehen, mitBereich, rueckfrageAenderungen, steuerangabenNach } from "../../lib/einrichtung.ts";
import { type GruendungEingabe, gruendungAus, gruendungBuchung } from "../../lib/gruendung.ts";
import { useAction } from "../../lib/use-action.ts";
import { useHeute } from "../../lib/heute.ts";
import { useSubmitCheck } from "../../lib/use-submit-check.ts";
import { getEinrichtung, saveEinrichtung } from "../../server/functions/einrichtung.ts";

export const Route = createFileRoute("/_app/einrichtung")({
  // Nur der Inhaber richtet ein; die Steuerberatung leitet _app schon um, das hier hält es auch ohne fest
  beforeLoad: ({ context }) => {
    if (context.user.role !== "inhaber") throw redirect({ to: "/" });
  },
  loader: () => getEinrichtung(),
  head: () => ({ meta: [{ title: tabTitel("Einrichtung") }] }),
  component: EinrichtungPage,
});

const SCHRITTE = ["Dein Unternehmen", ...BEREICH_SCHRITTE.map((schritt) => schritt.titel)];

/** Stammkapital (#4172) für eine neue GmbH oder UG ohne Buchung (`neu`); sonst ist `frage` null, und nichts ist zu prüfen */
function useGruendung(neu: { foundedOn: string | null } | null, rechtsform: Rechtsform) {
  const [eingabe, setzen] = useState<GruendungEingabe>({ stammkapital: "", eingefordert: "", tag: neu?.foundedOn ?? "" });
  const heute = useHeute();
  const gesellschaft = neu && (rechtsform === "gmbh" || rechtsform === "ug") ? rechtsform : null;
  const { gruendung, fehler } = gruendungAus(gesellschaft ? eingabe : { ...eingabe, stammkapital: "" }, gesellschaft ?? "gmbh", heute);
  const { form, error, check } = useSubmitCheck(fehler);
  return { frage: gesellschaft && { eingabe, setzen, rechtsform: gesellschaft, heute, error }, gruendung, form, check };
}

function EinrichtungPage() {
  const { stand, locks, gruendung: neu } = Route.useLoaderData();
  // Schon einmal eingerichtet oder Firmendaten gespeichert: aus den Einstellungen gekommen, zurück dorthin
  // Nur beim Öffnen bestimmt: Nach dem Speichern gilt sonst auch die erste Einrichtung als erneut
  const [erneut] = useState(() => erneutDurchgehen(stand));
  const ziel = erneut ? ({ to: "/einstellungen", search: { bereich: "bereiche" } } as const) : ({ to: "/" } as const);
  const router = useRouter();
  const save = useServerFn(saveEinrichtung);
  const { busy, notice, setNotice, run } = useAction();
  // Nach dem Buchen des Stammkapitals oder mit Entwürfen, die nicht mehr zum Voranmeldungszeitraum passen: Hinweis lesen, dann „Weiter“
  const [gespeichert, setGespeichert] = useState<{ entwuerfe: boolean } | null>(null);
  const [schritt, setSchritt] = useState(0);
  const [antworten, setAntworten] = useState<Antworten>(() => antwortenAus(stand));
  // Steuerberatung und Umzug stehen nirgends gespeichert; sie öffnen nur weitere Angaben und Hinweise. Mit SKR04 oder
  // „Meldungen gibt die Steuerberatung ab“ (#3248) gibt es eine Steuerberatung; die Auswahl gilt auch beim ersten Mal,
  // wenn sie schon unter Einstellungen › ELSTER gesetzt ist, sonst stünde sie ungefragt hinter „Weiß ich nicht“
  const [steuerberatung, setSteuerberatung] = useState<boolean | null>(
    (erneut && stand.kontenrahmen === "SKR04") || stand.ausgeblendet.includes("elsterhinweise") ? true : null,
  );
  const [wechsel, setWechsel] = useState<boolean | null>(null);
  const [rueckfrage, setRueckfrage] = useState(false);
  const titel = useRef<HTMLHeadingElement>(null);

  // Nach „Weiter“ und „Zurück“ steht der Fokus am Titel des Schritts, damit Screenreader den neuen Schritt vorlesen; der
  // Titel bleibt dasselbe Element, nur sein Text wechselt
  function wechseln(naechster: number) {
    setSchritt(naechster);
    titel.current?.focus();
  }

  const setzen = <K extends keyof Antworten>(key: K, wert: Antworten[K]) => setAntworten((a) => ({ ...a, [key]: wert }));
  const nachher = steuerangabenNach(stand, antworten);
  const geaendert = rueckfrageAenderungen(stand, antworten);
  // Wer umzieht, übernimmt das Stammkapital mit der Eröffnung
  const { frage, gruendung, form, check } = useGruendung(wechsel === false ? neu : null, nachher.rechtsform);
  const letzter = schritt === SCHRITTE.length - 1;

  function speichern() {
    void run(async () => {
      const { orphanedDrafts } = await save({ data: { ...antworten, bereiche: nurGefragteAntworten(antworten.bereiche, nachher.rechtsform), gruendung } });
      await router.invalidate();
      const entwuerfe = orphanedDrafts.length > 0;
      if (!entwuerfe && !gruendung) return router.navigate(ziel);
      setGespeichert({ entwuerfe });
      // „Fertig“ verschwindet, der Fokus geht auf die Meldung
      setNotice({
        ...meldungMitFokus(gespeichertText(gruendung !== undefined, orphanedDrafts), titel.current?.closest("form") ?? null),
        tone: entwuerfe ? "info" : "ok",
      });
    });
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // Ein getippter Text, der kein Datum ist, meldet sich am Feld; Weiter nähme sonst den Wert davor mit
    if (!check()) return;
    if (!letzter) return wechseln(schritt + 1);
    if (geaendert.length > 0 || gruendung) return setRueckfrage(true);
    speichern();
  }

  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">{erneut ? "Einstellungen" : "Willkommen"}</div>
          <h1>{erneut ? "Fragen zur Einrichtung" : "Haben einrichten"}</h1>
        </div>
      </div>
      <form ref={form} className="card form-card einrichtung" onSubmit={onSubmit} aria-labelledby="einrichtung-schritt" noValidate>
        <div className="form-card-head">
          <div className="small muted">
            Schritt {schritt + 1} von {SCHRITTE.length}
          </div>
          <h2 id="einrichtung-schritt" ref={titel} tabIndex={-1}>
            {SCHRITTE[schritt]}
          </h2>
          {schritt === 0 && (
            <p className="small muted">
              Jede Frage lässt sich überspringen; bei „Weiß ich nicht“ bleibt die bisherige Angabe, die Übersicht fragt später nach.
            </p>
          )}
          {schritt > 0 && (
            <p className="small muted">
              Was du mit „Nein“ beantwortest, verschwindet nur aus dem Menü; bei „Weiß ich noch nicht“ bleibt es, wie es ist. Daten und Links bleiben, und unter
              Einstellungen › Bereiche schaltest du jeden Menüpunkt einzeln wieder ein.
            </p>
          )}
        </div>
        {schritt === 0 && (
          <section className="form-section einrichtung-fragen" aria-labelledby="einrichtung-schritt">
            <UnternehmenFragen
              antworten={antworten}
              setzen={setzen}
              stand={stand}
              locks={locks}
              steuerberatung={steuerberatung}
              setSteuerberatung={setSteuerberatung}
            />
            <StartFrage wechsel={wechsel} setWechsel={setWechsel} euer={gewinnermittlungImJahr(nachher, currentYear()) === "euer"} />
            {frage && <GruendungFrage {...frage} />}
          </section>
        )}
        {schritt > 0 && (
          <BereichFragen
            gruppen={BEREICH_SCHRITTE[schritt - 1]!.gruppen}
            bereiche={antworten.bereiche}
            setzen={(id, wert) => setzen("bereiche", mitBereich(antworten.bereiche, id, wert))}
            rechtsform={nachher.rechtsform}
          />
        )}
        <NoticeBanner notice={notice} />
        {gespeichert ? (
          <GespeichertFuss entwuerfe={gespeichert.entwuerfe} ziel={ziel} />
        ) : (
          <div className="actions form-footer">
            {erneut ? (
              <Link to="/einstellungen" search={{ bereich: "bereiche" }} className="btn">
                Abbrechen
              </Link>
            ) : (
              <Link to="/" className="btn">
                Später
              </Link>
            )}
            {schritt > 0 && (
              <button type="button" className="btn" onClick={() => wechseln(schritt - 1)} disabled={busy}>
                Zurück
              </button>
            )}
            <button type="submit" className="btn btn-primary" disabled={busy}>
              {letzter ? "Fertig" : "Weiter"}
            </button>
          </div>
        )}
      </form>
      <Rueckfrage
        open={rueckfrage}
        geaendert={geaendert}
        gruendung={gruendung}
        kontenrahmen={nachher.kontenrahmen}
        onConfirm={speichern}
        onClose={() => setRueckfrage(false)}
      />
    </>
  );
}

/** Was nach dem Speichern auf der Seite steht, wenn sie nicht gleich weitergeht */
function gespeichertText(gebucht: boolean, entwuerfe: readonly string[]): string {
  const texte = [
    gebucht && "Stammkapital gebucht. Die Einzahlung schlägt Haben in der Bank vor, die Eröffnungsbilanz steht im Jahresabschluss.",
    entwuerfe.length > 0 && `Gespeichert. Entwürfe der Voranmeldung, die nicht mehr zum Zeitraum passen und sich nicht senden lassen: ${entwuerfe.join(", ")}.`,
  ];
  return texte.filter(Boolean).join(" ");
}

function GespeichertFuss({ entwuerfe, ziel }: { entwuerfe: boolean; ziel: Pick<LinkProps, "to" | "search"> }) {
  return (
    <div className="actions form-footer">
      {entwuerfe && (
        <Link to="/umsatzsteuer" className="btn">
          Zur Umsatzsteuer
        </Link>
      )}
      <Link {...ziel} className="btn btn-primary">
        Weiter
      </Link>
    </div>
  );
}

/** Vor dem Speichern: geänderte Angaben beim erneuten Durchgehen und die Buchung des Stammkapitals (#4172) */
function Rueckfrage({
  open,
  geaendert,
  gruendung,
  kontenrahmen,
  onConfirm,
  onClose,
}: {
  open: boolean;
  geaendert: ReturnType<typeof rueckfrageAenderungen>;
  gruendung: Antworten["gruendung"];
  kontenrahmen: Kontenrahmen;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <ConfirmDialog
      open={open}
      title={gruendung ? "Stammkapital buchen?" : "Angaben zur Firma ändern?"}
      confirmLabel={gruendung ? "Buchen" : "Ändern"}
      facts={[
        ...geaendert.map((a) => ({ label: a.feld, value: `${a.nach} (bisher ${a.von})` })),
        ...(gruendung ? gruendungBuchung(kontenrahmen, gruendung) : []),
      ]}
      onConfirm={onConfirm}
      onClose={onClose}
    >
      {gruendung && (
        <p>
          Haben speichert deine Antworten und bucht das Stammkapital. Rechtsform, Kontenrahmen und Beginn des Wirtschaftsjahres stehen damit fest. Im Jahr der
          Buchung lässt sich die Versteuerung nicht mehr umstellen und Kleinunternehmer nicht mehr einschalten. Klär vorher, was davon noch offen ist. Die
          Buchung lässt sich unter Buchungen stornieren, nicht ändern.
        </p>
      )}
      {geaendert.length > 0 && (
        <p>
          Diese Angaben entscheiden über Voranmeldung, EÜR oder Bilanz und Gewerbesteuer. Haben prüft sie wie in den Firmendaten; nach Buchungen im Jahr lässt
          sich manches erst zum Jahreswechsel ändern.
        </p>
      )}
    </ConfirmDialog>
  );
}
