import { type Berichtigung15aGrund, berichtigung15aSummen, formatEuro, kz64InWorten, NUTZUNGSAENDERUNG_15A } from "@haben/core";
import { useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { useAction } from "../../lib/use-action.ts";
import { useFokusNachSperre } from "../../lib/use-fokus-nach-sperre.ts";
import { useSubmitCheck } from "../../lib/use-submit-check.ts";
import { deleteBerichtigung15a, saveBerichtigung15a } from "../../server/functions/annual.ts";
import { ConfirmDialog } from "../ConfirmDialog.tsx";
import { Field } from "../Field.tsx";
import { FieldGroup } from "../FieldGroup.tsx";
import { NewTabLink } from "../NewTabLink.tsx";
import { NoticeBanner } from "../NoticeBanner.tsx";
import { Block } from "./Block.tsx";
import { type Betrag15a, berichtigung15aFehler, betraegeAusFormular, type Feld15a, type Formular15a, formularAusEintrag } from "./berichtigung-15a-pruefung.ts";
import type { Data } from "./typen.ts";

/*
 * Berichtigung des Vorsteuerabzugs nach § 15a UStG im Abschnitt Umsatzsteuererklärung der Jahreserklärung (#3144). Haben
 * rechnet sie nicht (#1810): Hier stehen die Beträge der Steuerberatung, die Gründe und eine Notiz, woher sie stammen.
 * Geschützte Leerzeichen (\u00a0) halten „§ 15a“ und „Abs. 1“ zusammen.
 */

export const BERICHTIGUNG_15A_DOCS = "https://haben.app/jahreserklaerung-umsatzsteuer.html#berichtigung-nach--15a";

/** Gründe in der Reihenfolge des Vordrucks, kürzer als dessen Wortlaut (BERICHTIGUNG_15A_GRUENDE) */
const GRUND_TEXT: Record<Berichtigung15aGrund, string> = {
  veraeusserung: "Veräußerung",
  entnahme: "Entnahme oder unentgeltliche Zuwendung (§\u00a03 Abs.\u00a01b UStG)",
  besteuerungsform: "Wechsel zur oder von der Durchschnittssatzbesteuerung (§\u00a015a Abs.\u00a07 UStG)",
  kleinunternehmer: "Wechsel zur oder von der Kleinunternehmerregelung",
  vermietung:
    "Steuerpflichtige statt steuerfreier Vermietung oder umgekehrt, oder ein neuer Schlüssel bei gemischt genutzten Grundstücken (etwa nach Mieterwechsel)",
  eigennutzung: "Steuerfreie Vermietung bisher selbst genutzter Räume oder umgekehrt",
  // Im Vordruck „Nutzungsänderung, und zwar … andere Gründe“: allein gelesen wirkte „Andere Gründe“ wie ein Sammelgrund
  andere: "Andere Nutzungsänderung",
};

const ANDERE_GRUENDE = (Object.keys(GRUND_TEXT) as Berichtigung15aGrund[]).filter((g) => !NUTZUNGSAENDERUNG_15A.includes(g));

const ARTEN: readonly { name: string; frist: string; abziehbar: Betrag15a; zurueck: Betrag15a }[] = [
  {
    name: "Grundstücke und Gebäude",
    frist: "zehn Jahre, §\u00a015a Abs.\u00a01 Satz\u00a02 UStG",
    abziehbar: "grundstueckeAbziehbar",
    zurueck: "grundstueckeZurueck",
  },
  {
    name: "Andere Wirtschaftsgüter und sonstige Leistungen",
    frist: "fünf Jahre, §\u00a015a Abs.\u00a01 Satz\u00a01 UStG",
    abziehbar: "andereAbziehbar",
    zurueck: "andereZurueck",
  },
  { name: "Nur einmal verwendete Wirtschaftsgüter", frist: "§\u00a015a Abs.\u00a02 UStG", abziehbar: "einmaligAbziehbar", zurueck: "einmaligZurueck" },
];

/** Hinter dem Titel des Blocks: was eingetragen ist; ohne Eintrag „Keine“, denn die meisten brauchen keine Berichtigung */
function kurz(ust: Data["ust"]): string {
  if (!ust.berichtigung15a) return "Keine";
  const { abziehbar, zurueck } = berichtigung15aSummen(ust.berichtigung15a);
  return [abziehbar !== 0 && `${formatEuro(abziehbar)} abziehbar`, zurueck !== 0 && `${formatEuro(zurueck)} zurückzuzahlen`].filter(Boolean).join(", ");
}

function Grund({
  grund,
  formular,
  setGrund,
}: {
  grund: Berichtigung15aGrund;
  formular: Formular15a;
  setGrund: (g: Berichtigung15aGrund, an: boolean) => void;
}) {
  return (
    <label className="checkbox">
      <input type="checkbox" checked={formular.gruende.includes(grund)} onChange={(e) => setGrund(grund, e.target.checked)} />
      {GRUND_TEXT[grund]}
    </label>
  );
}

function Betraege({
  formular,
  set,
  error,
}: {
  formular: Formular15a;
  set: (patch: Partial<Formular15a>) => void;
  error: (feld: Betrag15a) => string | undefined;
}) {
  return ARTEN.map((art) => (
    <fieldset key={art.name} className="stack fieldset-plain" style={{ gap: 8 }}>
      <legend>
        {art.name}{" "}
        <span className="small muted" style={{ fontWeight: 400 }}>
          ({art.frist})
        </span>
      </legend>
      <div className="form-row cols-2">
        <Field
          label={
            <>
              Nachträglich abziehbar<span className="visually-hidden">, {art.name}</span>
            </>
          }
          error={error(art.abziehbar)}
        >
          {(control) => <input {...control} inputMode="decimal" value={formular[art.abziehbar]} onChange={(e) => set({ [art.abziehbar]: e.target.value })} />}
        </Field>
        <Field
          label={
            <>
              Zurückzuzahlen<span className="visually-hidden">, {art.name}</span>
            </>
          }
          error={error(art.zurueck)}
        >
          {(control) => <input {...control} inputMode="decimal" value={formular[art.zurueck]} onChange={(e) => set({ [art.zurueck]: e.target.value })} />}
        </Field>
      </div>
    </fieldset>
  ));
}

/**
 * Gleichrangig mit den Arten (fette Legende wie .fieldset-plain), die Nutzungsänderungen als Untergruppe wie im Vordruck.
 * `kaestchen-liste` setzt die Texte der Kästchen in --text statt im --text-subtle der .field.
 */
function Gruende({
  formular,
  set,
  setGrund,
  error,
}: {
  formular: Formular15a;
  set: (patch: Partial<Formular15a>) => void;
  setGrund: (g: Berichtigung15aGrund, an: boolean) => void;
  error: (feld: Feld15a) => string | undefined;
}) {
  return (
    <>
      <FieldGroup label="Grund der Berichtigung" hint="Mindestens einer, wie im Vordruck." error={error("gruende")} className="fieldset-plain kaestchen-liste">
        <div className="stack" style={{ gap: 0 }}>
          {ANDERE_GRUENDE.map((grund) => (
            <Grund key={grund} grund={grund} formular={formular} setGrund={setGrund} />
          ))}
          <FieldGroup label="Nutzungsänderung, und zwar" style={{ marginTop: 8, gap: 0 }}>
            {NUTZUNGSAENDERUNG_15A.map((grund) => (
              <Grund key={grund} grund={grund} formular={formular} setGrund={setGrund} />
            ))}
          </FieldGroup>
        </div>
      </FieldGroup>
      {formular.gruende.includes("andere") && (
        <Field label="Begründung für das Finanzamt" hint="Welche Nutzungsänderung; geht mit der Erklärung an ELSTER." error={error("begruendung")}>
          {(control) => (
            <textarea {...control} required rows={3} maxLength={999} value={formular.begruendung} onChange={(e) => set({ begruendung: e.target.value })} />
          )}
        </Field>
      )}
    </>
  );
}

function Einleitung({ data }: { data: Data }) {
  const { year } = data;
  const kz64 = data.ust.kz64Voranmeldungen;
  return (
    <p className="small muted" style={{ margin: 0 }}>
      Nur nötig, wenn sich bei einem Wirtschaftsgut die Verhältnisse geändert haben, etwa beim Verkauf, bei der Entnahme oder beim Wechsel aus der
      Kleinunternehmerregelung. Haben rechnet und bucht die Berichtigung nicht: Trag ein, was die Steuerberatung für {year} gerechnet hat, alle Berichtigungen
      des Jahres, auch die schon in einer Voranmeldung gemeldeten (Kz{"\u00a0"}64).
      {kz64 !== 0 && ` Kz\u00a064 der gesendeten oder vermerkten Voranmeldungen ${year}: zusammen ${kz64InWorten(kz64)}.`}
      {/* In der EÜR zählt sie ohne Buchung (§ 9b Abs. 2 EStG); in der Bilanz fehlt sie, bis jemand sie bucht */}
      {data.gewinnermittlung === "bilanz" && " Aufwand oder Ertrag daraus buchst du selbst als freie Buchung."}{" "}
      <NewTabLink href={BERICHTIGUNG_15A_DOCS}>Berichtigung nach §{"\u00a0"}15a in der Anleitung</NewTabLink>
    </p>
  );
}

/** Rückfrage vor dem Entfernen; nennt, was wegfällt, weil es die Umsatzsteuer ändert (DESIGN.md, Rückfragen) */
function EntfernenDialog({ data, open, onConfirm, onClose }: { data: Data; open: boolean; onConfirm: () => void; onClose: () => void }) {
  const { abziehbar, zurueck } = berichtigung15aSummen(data.ust.berichtigung15a);
  return (
    <ConfirmDialog
      open={open}
      title="Berichtigung nach § 15a entfernen?"
      confirmLabel="Entfernen"
      danger
      facts={[
        { label: "Jahr", value: String(data.year) },
        { label: "Nachträglich abziehbar", value: formatEuro(abziehbar) },
        { label: "Zurückzuzahlen", value: formatEuro(zurueck) },
      ]}
      onConfirm={onConfirm}
      onClose={onClose}
    >
      <p>
        Beträge, Gründe und Notiz fallen weg, die Umsatzsteuererklärung enthält dann keine Berichtigung nach § 15a mehr. Im Änderungsprotokoll bleiben sie
        stehen.
      </p>
    </ConfirmDialog>
  );
}

function Formular({ data }: { data: Data }) {
  const { ust, year } = data;
  const router = useRouter();
  const save = useServerFn(saveBerichtigung15a);
  const remove = useServerFn(deleteBerichtigung15a);
  const { busy, notice, run } = useAction();
  useFokusNachSperre(busy);
  const [formular, setFormular] = useState<Formular15a>(() => formularAusEintrag(ust.berichtigung15a));
  const [entfernen, setEntfernen] = useState(false);
  // Nach dem Entfernen ist der Knopf „Entfernen“ weg, zu dem der Dialog den Fokus zurückgäbe (docs/barrierefreiheit.md)
  const [entfernt, setEntfernt] = useState(false);
  const speichern = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!entfernt || busy) return;
    speichern.current?.focus();
    setEntfernt(false);
  }, [entfernt, busy]);
  const pruefung = useSubmitCheck(berichtigung15aFehler(formular));
  const set = (patch: Partial<Formular15a>) => setFormular((f) => ({ ...f, ...patch }));
  const setGrund = (grund: Berichtigung15aGrund, an: boolean) =>
    setFormular((f) => ({ ...f, gruende: an ? [...f.gruende, grund] : f.gruende.filter((g) => g !== grund) }));

  function submit(event: FormEvent) {
    event.preventDefault();
    const betraege = betraegeAusFormular(formular);
    if (!pruefung.check() || !betraege) return;
    const begruendung = formular.gruende.includes("andere") ? formular.begruendung : null;
    void run(async () => {
      await save({ data: { year, angaben: { ...betraege, gruende: formular.gruende, begruendung, notiz: formular.notiz } } });
      await router.invalidate();
    }, "Berichtigung gespeichert.");
  }

  async function entfernenBestaetigt() {
    const ok = await run(async () => {
      await remove({ data: { year } });
      setFormular(formularAusEintrag(null));
      await router.invalidate();
    }, "Berichtigung entfernt.");
    if (ok) setEntfernt(true);
  }

  return (
    <>
      <form ref={pruefung.form} noValidate onSubmit={submit} aria-label="Berichtigung nach § 15a" className="stack" style={{ gap: 16 }}>
        <Einleitung data={data} />
        <Betraege formular={formular} set={set} error={pruefung.error} />
        <Gruende formular={formular} set={set} setGrund={setGrund} error={pruefung.error} />
        <Field
          label="Notiz"
          hint="Mindestens 10 Zeichen: woher die Beträge stammen, etwa die Berechnung der Steuerberatung. Bleibt in Haben."
          error={pruefung.error("notiz")}
        >
          {(control) => <textarea {...control} required rows={2} maxLength={2000} value={formular.notiz} onChange={(e) => set({ notiz: e.target.value })} />}
        </Field>
        <NoticeBanner notice={notice} />
        <div className="actions">
          {ust.berichtigung15a && (
            <button type="button" className="btn btn-danger" disabled={busy} onClick={() => setEntfernen(true)}>
              Entfernen
            </button>
          )}
          <button ref={speichern} type="submit" className="btn btn-primary" disabled={busy}>
            Berichtigung speichern
          </button>
        </div>
      </form>
      <EntfernenDialog data={data} open={entfernen} onConfirm={() => void entfernenBestaetigt()} onClose={() => setEntfernen(false)} />
    </>
  );
}

export function Berichtigung15aBlock({ data }: { data: Data }) {
  return (
    <Block id="ust-15a" title="Berichtigung nach § 15a" summary={kurz(data.ust)}>
      <Formular data={data} />
    </Block>
  );
}
