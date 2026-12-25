import { Link, useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { type Dispatch, type FormEvent, type SetStateAction, useId, useState } from "react";
import { useAction } from "../lib/use-action.ts";
import { emailFehler, useSubmitCheck } from "../lib/use-submit-check.ts";
import { createMarkenprofil, deleteMarkenprofil, setStandardMarkenprofil, updateMarkenprofil } from "../server/functions/markenprofile.ts";
import { AddButton } from "./AddButton.tsx";
import { ConfirmDialog } from "./ConfirmDialog.tsx";
import { Field } from "./Field.tsx";
import { kostenstellenEintraege, type KostenstellenWahlwert } from "./KostenstelleWahl.tsx";
import { NoticeBanner } from "./NoticeBanner.tsx";
import { ScrollTable } from "./ScrollTable.tsx";
import { Select } from "./Select.tsx";
import { Trait } from "./Status.tsx";

export interface MarkenprofilZeile {
  id: string;
  name: string;
  isDefault: boolean;
  brand: string;
  email: string;
  phone: string;
  website: string;
  bankverbindungId: string | null;
  defaultKost1Id: string | null;
  defaultKost2Id: string | null;
}

type Eingabe = Omit<MarkenprofilZeile, "id" | "isDefault">;

const LEER: Eingabe = {
  name: "",
  brand: "",
  email: "",
  phone: "",
  website: "",
  bankverbindungId: null,
  defaultKost1Id: null,
  defaultKost2Id: null,
};

/** Höchstens so viele Profile; die Grenze prüft der Server (MAX_MARKENPROFILE) */
const MAXIMUM = 10;

/**
 * Markenprofile (#245): Ein Unternehmen mit mehreren Marken hat je Marke Gestaltung, Logo, Briefpapier, Kontaktangaben und
 * Zahlungskonto, dazu Absender und Texte (MarkenAbsenderCard, MailTemplatesCard, BelegtexteCard, Textbausteine) und
 * Kostenstellen für den Umsatz je Marke. Mit nur dem Standardprofil bleibt alles wie bisher; die Wahl an Beleg, Kontakt und
 * Serienrechnung kommt erst mit dem zweiten Profil.
 */
export function MarkenprofileCard({
  profile,
  bankverbindungen,
  kostenstellen,
  gewaehlt,
  onWaehlen,
}: {
  profile: MarkenprofilZeile[];
  bankverbindungen: { id: string; bezeichnung: string }[];
  kostenstellen: readonly KostenstellenWahlwert[];
  /** Profil, dessen Gestaltung die Karten darunter zeigen */
  gewaehlt: string | null;
  onWaehlen: (profil: string | null) => void;
}) {
  const router = useRouter();
  const create = useServerFn(createMarkenprofil);
  const update = useServerFn(updateMarkenprofil);
  const alsStandard = useServerFn(setStandardMarkenprofil);
  const remove = useServerFn(deleteMarkenprofil);
  const [loeschen, setLoeschen] = useState<MarkenprofilZeile | null>(null);
  const { busy, notice, run } = useAction();
  // null: Formular zu; "neu" oder die Id des Profils, das gerade bearbeitet wird
  const [offen, setOffen] = useState<string | null>(null);
  const [eingabe, setEingabe] = useState<Eingabe>(LEER);
  const { form, error, check } = useSubmitCheck({
    name: eingabe.name.trim() === "" ? "Gib einen Namen ein, etwa den der Marke." : null,
    email: emailFehler(eingabe.email),
  });
  const standard = profile.find((p) => p.isDefault);
  const aktuell = profile.find((p) => p.id === gewaehlt) ?? standard;

  function oeffnen(row: MarkenprofilZeile | null) {
    if (row) {
      const { name, brand, email, phone, website, bankverbindungId, defaultKost1Id, defaultKost2Id } = row;
      setEingabe({ name, brand, email, phone, website, bankverbindungId, defaultKost1Id, defaultKost2Id });
    } else setEingabe(LEER);
    setOffen(row?.id ?? "neu");
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (!check()) return;
    const id = offen;
    const name = eingabe.name.trim();
    void run(
      async () => {
        if (id === "neu") {
          const neu = await create({ data: eingabe });
          setOffen(null);
          // Gleich die Gestaltung des neuen Profils zeigen: Logo und Briefpapier lädt man für die Marke selbst hoch
          onWaehlen(neu.id);
        } else if (id) {
          await update({ data: { id, profil: eingabe } });
          setOffen(null);
        }
        await router.invalidate();
      },
      id === "neu" ? `Markenprofil „${name}“ angelegt. Darunter stellst du jetzt seine Gestaltung ein.` : `Markenprofil „${name}“ gespeichert.`,
    );
  }

  return (
    <section className="card stack" aria-labelledby="markenprofile-heading">
      <h2 id="markenprofile-heading">Markenprofile</h2>
      <Einleitung mehrere={profile.length > 1} />
      {profile.length > 1 && (
        <Field label="Gestaltung bearbeiten für" hint="Logo, Briefpapier, Farbe, Fußzeile und Layouts darunter gehören zu diesem Profil">
          {(control) => (
            <Select
              {...control}
              value={aktuell?.id ?? ""}
              options={profile.map((p) => ({ value: p.id, label: p.isDefault ? `${p.name} (Standard)` : p.name }))}
              onChange={(value) => onWaehlen(value === standard?.id ? null : value)}
            />
          )}
        </Field>
      )}
      <ConfirmDialog
        open={loeschen !== null}
        title={loeschen ? `Markenprofil „${loeschen.name}“ löschen?` : "Markenprofil löschen?"}
        confirmLabel="Löschen"
        danger
        onConfirm={() =>
          loeschen &&
          void run(async () => {
            await remove({ data: loeschen.id });
            if (gewaehlt === loeschen.id) onWaehlen(null);
            await router.invalidate();
          }, `Markenprofil „${loeschen.name}“ gelöscht.`)
        }
        onClose={() => setLoeschen(null)}
      >
        <p>
          Gestaltung, Logo, Briefpapier, E-Mail-Absender, E-Mail-Vorlagen und Belegtexte des Profils sind danach weg. Seine Textbausteine bleiben zum Einfügen,
          sind aber kein Standard mehr.
        </p>
        <p>
          Entwürfe, Kontakte und Serienrechnungen mit diesem Profil nehmen danach das Standardprofil, ebenso Mahnungen und E-Mails zu seinen Belegen. Kopf- und
          Fußtext bleiben in den Entwürfen stehen; prüfe sie vor dem Festschreiben.
        </p>
        <p>Festgeschriebene Belege behalten ihr PDF.</p>
      </ConfirmDialog>
      <ProfilTabelle
        profile={profile}
        busy={busy}
        onBearbeiten={oeffnen}
        onLoeschen={setLoeschen}
        onStandard={(row) =>
          void run(async () => {
            await alsStandard({ data: row.id });
            onWaehlen(null);
            await router.invalidate();
          }, `„${row.name}“ ist jetzt das Standardprofil.`)
        }
      />
      {offen === null ? (
        profile.length < MAXIMUM && (
          <AddButton flush onClick={() => oeffnen(null)}>
            Markenprofil hinzufügen
          </AddButton>
        )
      ) : (
        <form ref={form} onSubmit={onSubmit} className="stack" aria-label={offen === "neu" ? "Neues Markenprofil" : "Markenprofil bearbeiten"} noValidate>
          <ProfilFelder eingabe={eingabe} setEingabe={setEingabe} error={error} bankverbindungen={bankverbindungen} kostenstellen={kostenstellen} />
          <div className="actions">
            <button type="button" className="btn" onClick={() => setOffen(null)} disabled={busy}>
              Abbrechen
            </button>
            <button type="submit" className="btn btn-primary" disabled={busy}>
              {offen === "neu" ? "Markenprofil anlegen" : "Speichern"}
            </button>
          </div>
        </form>
      )}
      <NoticeBanner notice={notice} />
    </section>
  );
}

/** Wofür Markenprofile da sind; ab dem zweiten auch, wo Absender und Texte stehen */
function Einleitung({ mehrere }: { mehrere: boolean }) {
  return (
    <p className="small muted" style={{ margin: 0 }}>
      Für mehrere Marken unter einem Unternehmen: Jedes Profil hat eigene Gestaltung, eigenes Logo und Briefpapier, eigene Kontaktangaben und ein eigenes
      Zahlungskonto. Name, Anschrift, Steuernummer und Nummernkreise bleiben die aus den Firmendaten. Ab dem zweiten Profil wählst du es an Rechnung, Angebot,
      Kontakt und Serienrechnung.
      {mehrere && (
        <>
          {" "}
          Absender und Vorlagen der E-Mails stellst du unter{" "}
          <Link to="/einstellungen" search={{ bereich: "email" }}>
            E-Mail
          </Link>{" "}
          ein, eigene Texte unter{" "}
          <Link to="/einstellungen" search={{ bereich: "belegtexte" }}>
            Belegtexte
          </Link>{" "}
          und <Link to="/textbausteine">Textbausteine</Link>.
        </>
      )}
    </p>
  );
}

/** Die Profile mit Kontaktangaben und den Knöpfen je Zeile */
function ProfilTabelle({
  profile,
  busy,
  onBearbeiten,
  onStandard,
  onLoeschen,
}: {
  profile: MarkenprofilZeile[];
  busy: boolean;
  onBearbeiten: (row: MarkenprofilZeile) => void;
  onStandard: (row: MarkenprofilZeile) => void;
  onLoeschen: (row: MarkenprofilZeile) => void;
}) {
  if (profile.length === 0) return null;
  return (
    <ScrollTable className="report-table">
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
              {row.name} {row.isDefault && <Trait>Standard</Trait>}
              <div className="small muted">
                {[row.brand, row.email, row.phone, row.website].filter(Boolean).join(" · ") || "Kontaktangaben aus den Firmendaten"}
              </div>
            </td>
            <td>
              <div className="actions" style={{ justifyContent: "flex-end" }}>
                <button type="button" className="btn btn-sm" disabled={busy} onClick={() => onBearbeiten(row)} aria-label={`${row.name} bearbeiten`}>
                  Bearbeiten
                </button>
                {!row.isDefault && (
                  <>
                    <button type="button" className="btn btn-sm" disabled={busy} aria-label={`${row.name} als Standard`} onClick={() => onStandard(row)}>
                      Als Standard
                    </button>
                    <button type="button" className="btn btn-sm btn-danger" disabled={busy} onClick={() => onLoeschen(row)} aria-label={`${row.name} löschen`}>
                      Löschen
                    </button>
                  </>
                )}
              </div>
            </td>
          </tr>
        ))}
      </tbody>
    </ScrollTable>
  );
}

/** Name, Marke, Kontaktangaben, Zahlungskonto und Kostenstellen eines Profils */
function ProfilFelder({
  eingabe,
  setEingabe,
  error,
  bankverbindungen,
  kostenstellen,
}: {
  eingabe: Eingabe;
  setEingabe: Dispatch<SetStateAction<Eingabe>>;
  error: (feld: "name" | "email") => string | undefined;
  bankverbindungen: { id: string; bezeichnung: string }[];
  kostenstellen: readonly KostenstellenWahlwert[];
}) {
  const setze = (feld: keyof Eingabe) => (value: string) => setEingabe((e) => ({ ...e, [feld]: value }));
  return (
    <>
      <div className="form-row cols-2">
        <Field label="Name" hint="Für die Auswahl, steht nicht auf dem Beleg" error={error("name")}>
          {(control) => <input {...control} value={eingabe.name} maxLength={60} onChange={(e) => setze("name")(e.target.value)} />}
        </Field>
        <Field label="Marke" hint="Für die Fußzeile ({marke}) und eigene Layouts; leer = keine">
          {(control) => <input {...control} value={eingabe.brand} maxLength={120} onChange={(e) => setze("brand")(e.target.value)} />}
        </Field>
      </div>
      <div className="form-row cols-2">
        <Field label="E-Mail" hint="Statt der aus den Firmendaten, auch in der E-Rechnung" error={error("email")}>
          {(control) => (
            <input {...control} type="email" value={eingabe.email} maxLength={320} autoCapitalize="off" onChange={(e) => setze("email")(e.target.value)} />
          )}
        </Field>
        <Field label="Telefon" hint="Statt der aus den Firmendaten">
          {(control) => <input {...control} type="tel" value={eingabe.phone} maxLength={40} onChange={(e) => setze("phone")(e.target.value)} />}
        </Field>
      </div>
      <div className="form-row cols-2">
        <Field label="Website" hint="Für die Fußzeile ({website}) und eigene Layouts">
          {(control) => <input {...control} value={eingabe.website} maxLength={200} autoCapitalize="off" onChange={(e) => setze("website")(e.target.value)} />}
        </Field>
        <Field label="Zahlungskonto" hint="Gilt, wenn am Beleg keins gewählt ist">
          {(control) => (
            <Select
              {...control}
              value={eingabe.bankverbindungId ?? ""}
              options={[{ value: "", label: "Standard aus den Firmendaten" }, ...bankverbindungen.map((b) => ({ value: b.id, label: b.bezeichnung }))]}
              onChange={(value) => setEingabe((alt) => ({ ...alt, bankverbindungId: value || null }))}
            />
          )}
        </Field>
      </div>
      <ProfilKostenstellen eingabe={eingabe} setEingabe={setEingabe} kostenstellen={kostenstellen} />
    </>
  );
}

const KOSTENFELDER = [
  { dimension: "kost1", feld: "defaultKost1Id" },
  { dimension: "kost2", feld: "defaultKost2Id" },
] as const;

/** KOST1 und KOST2 des Profils, beide freiwillig; ein Feld steht da, sobald es dafür eine Kostenstelle gibt */
function ProfilKostenstellen({
  eingabe,
  setEingabe,
  kostenstellen,
}: {
  eingabe: Eingabe;
  setEingabe: Dispatch<SetStateAction<Eingabe>>;
  kostenstellen: readonly KostenstellenWahlwert[];
}) {
  const hinweis = useId();
  const felder = KOSTENFELDER.map(({ dimension, feld }) => {
    const value = eingabe[feld] ?? "";
    return { dimension, feld, value, options: kostenstellenEintraege(kostenstellen, value, dimension) };
  }).filter(({ options }) => options.length > 1);
  if (felder.length === 0) return null;
  const archiviert = felder.some(({ value }) => kostenstellen.some((k) => k.id === value && k.archivedAt));
  return (
    <div className="field-group">
      <div className="form-row cols-2">
        {felder.map(({ dimension, feld, value, options }) => (
          <Field key={feld} label={`Kostenstelle (${dimension.toUpperCase()})`} describedBy={hinweis}>
            {(control) => <Select {...control} value={value} options={options} onChange={(id) => setEingabe((alt) => ({ ...alt, [feld]: id || null }))} />}
          </Field>
        ))}
      </div>
      <p id={hinweis} className="field-hint">
        Vorgabe für neue Rechnungspositionen. Den Umsatz der Marke zeigt Auswertungen › Kostenstellen.
        {archiviert && " Eine archivierte Kostenstelle wird nicht mehr vorgegeben."}
      </p>
    </div>
  );
}
