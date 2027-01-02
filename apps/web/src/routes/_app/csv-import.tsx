import { tabTitel } from "../../lib/tab-titel.ts";
import { germanDay, wirtschaftsjahrZu } from "@haben/core";
import { Link, createFileRoute } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useRef, useState, type FormEvent } from "react";
import { z } from "zod/mini";
import { csvImportNotice } from "../../components/CsvImportNotice.ts";
import { NoticeBanner } from "../../components/NoticeBanner.tsx";
import { meldungMitFokus } from "../../lib/fokus-woanders.ts";
import { useAction } from "../../lib/use-action.ts";
import { useFokusNachSperre } from "../../lib/use-fokus-nach-sperre.ts";
import { previewCsvImportFn, runCsvImportFn } from "../../server/functions/csv-import.ts";
import { getFastbillArticlesCsv } from "../../server/functions/fastbill.ts";
import styles from "../../styles/auswertungen.css?url";
import { CsvFileCard, type CsvSettings } from "../../components/CsvFileCard.tsx";
import type { Choices } from "../../components/CsvNameChoice.tsx";
import { CsvMappingCard } from "../../components/CsvMappingCard.tsx";
import { type Preview, PreviewCard } from "../../components/CsvPreviewCard.tsx";

type Kind = Preview["kind"];
type ImportResult = Awaited<ReturnType<typeof runCsvImportFn>>;
/** Spalten je Feld und, ohne Spalte für das Kennzeichen, das Fahrzeug der ganzen Datei */
type Assignment = { mapping: Record<string, number | null> | null; vehicleId: string | null };

export const Route = createFileRoute("/_app/csv-import")({
  // quelle=fastbill: Artikel aus dem Umzug aus FastBill statt aus einer Datei (docs/fastbill.md#artikel)
  validateSearch: z.object({
    art: z.optional(z.enum(["kontakte", "artikel", "anlagen", "fahrten"])),
    quelle: z.optional(z.enum(["fastbill"])),
    stichtag: z.optional(z.iso.date()),
    // Vorschlag für Fahrten ohne Kennzeichen in der Datei, vom Fahrtenbuch aus das gezeigte Fahrzeug
    fahrzeug: z.optional(z.uuid()),
  }),
  head: () => ({ meta: [{ title: tabTitel("CSV-Import") }], links: [{ rel: "stylesheet", href: styles }] }),
  component: CsvImportPage,
});

const KINDS: { kind: Kind; label: string; list: "/kontakte" | "/artikel" | "/anlagen" | "/fahrtenbuch"; back: string; singular: string; plural: string }[] = [
  { kind: "kontakte", label: "Kontakte", list: "/kontakte", back: "Zu den Kontakten", singular: "Kontakt", plural: "Kontakte" },
  { kind: "artikel", label: "Artikel", list: "/artikel", back: "Zum Artikelkatalog", singular: "Artikel", plural: "Artikel" },
  { kind: "anlagen", label: "Anlagen", list: "/anlagen", back: "Zum Anlagenverzeichnis", singular: "Anlage", plural: "Anlagen" },
  { kind: "fahrten", label: "Fahrten", list: "/fahrtenbuch", back: "Zum Fahrtenbuch", singular: "Fahrt", plural: "Fahrten" },
];

const INTRO: Record<Kind, string> = {
  kontakte:
    "Kunden und Lieferanten aus einer Liste übernehmen, etwa aus dem Kontakt-Export von Lexware Office oder aus Excel, auch Debitoren und Kreditoren aus einem DATEV-Export (EXTF_GP_Stamm). Ohne Kundennummer vergibt Haben die nächste, wenn in den Einstellungen ein Format steht.",
  artikel: "Artikel und Leistungen mit Preis, Einheit und Steuersatz übernehmen, etwa aus „Produkte und Services“ von Lexware Office.",
  anlagen:
    "Anlagen aus der bisherigen Buchhaltung mit dem Restbuchwert zum Vortag übernehmen, wie unter „Anlage übernehmen“. Der Import bucht nichts; die Eröffnung bucht Haben mit der ersten AfA.",
  fahrten:
    "Fahrten mit Kilometerstand zu Beginn und am Ende übernehmen, etwa aus einer Fahrtenbuch-App oder einer Tabelle. Was schon im Fahrtenbuch steht, überspringt Haben: Erst ein Quartal und später das ganze Jahr hochzuladen ergibt keine doppelten Fahrten.",
};

function CsvImportPage() {
  const { art, quelle, stichtag, fahrzeug } = Route.useSearch();
  const kind: Kind = art ?? "kontakte";
  const meta = KINDS.find((k) => k.kind === kind)!;
  const initialCutoff = kind === "anlagen" ? stichtag : undefined;
  // Das Fahrzeug der letzten Vorschau gilt auch für die nächste Datei: Sonst landeten die Fahrten einer berichtigten beim
  // vorgeschlagenen. Hier, weil auch der Link zurück es braucht
  const [vehicleId, setVehicleId] = useState(fahrzeug ?? null);
  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">
            <Link to={meta.list} search={kind === "fahrten" && vehicleId ? { fahrzeug: vehicleId } : {}}>
              {kind === "fahrten" ? "Fahrtenbuch" : meta.label}
            </Link>{" "}
            › Import
          </div>
          <h1>CSV-Import</h1>
        </div>
      </div>
      {/* Reiter: Jede Art hat eigene Spalten, eine eigene Vorschau und eine eigene Adresse (DESIGN.md › Filter über Listen) */}
      <nav className="tabs" aria-label="Was importieren">
        {KINDS.map((k) => (
          <Link
            key={k.kind}
            to="/csv-import"
            search={{ art: k.kind }}
            activeProps={{}}
            className={k.kind === kind ? "tab active" : "tab"}
            aria-current={k.kind === kind ? "page" : undefined}
          >
            {k.label}
          </Link>
        ))}
      </nav>
      <p className="muted small" style={{ margin: 0, maxWidth: 760 }}>
        {INTRO[kind]}
      </p>
      {/* Neu aufbauen beim Wechsel der Art: Zuordnung und Vorschau gehören zur Art */}
      <CsvImport
        key={`${kind}:${initialCutoff ?? ""}`}
        kind={kind}
        fastbill={kind === "artikel" && quelle === "fastbill"}
        initialCutoff={initialCutoff}
        vehicleId={vehicleId}
        onVehicle={setVehicleId}
      />
    </>
  );
}

function CsvImport({
  kind,
  fastbill,
  initialCutoff,
  vehicleId,
  onVehicle,
}: {
  kind: Kind;
  fastbill: boolean;
  initialCutoff: string | undefined;
  vehicleId: string | null;
  onVehicle: (vehicleId: string) => void;
}) {
  const meta = KINDS.find((k) => k.kind === kind)!;
  const { wirtschaftsjahrBeginn } = Route.useRouteContext();
  const previewFn = useServerFn(previewCsvImportFn);
  const importFn = useServerFn(runCsvImportFn);
  const fastbillFn = useServerFn(getFastbillArticlesCsv);
  const fileRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [settings, setSettings] = useState<CsvSettings>({
    encoding: "auto",
    delimiter: "auto",
    // Vorgabe: Beginn des laufenden Wirtschaftsjahres (#2880)
    stichtag: initialCutoff ?? wirtschaftsjahrZu(germanDay(), { beginnMonat: wirtschaftsjahrBeginn }).von,
    existingArticles: "ueberspringen",
  });
  const [preview, setPreview] = useState<Preview | null>(null);
  // Je Vorschlag aus DATEV-Stammdaten (erste Zeile) und je Kontakt mit gleicher E-Mail-Adresse die Wahl; fehlt die Zeile, wird sie übersprungen
  const [choices, setChoices] = useState<Choices>(new Map());
  const { busy, notice, setNotice, run } = useAction();
  useFokusNachSperre(busy);
  const resultRef = useRef<HTMLDivElement>(null);
  /** Ohne Zuordnung schlägt Haben die Spalten vor */
  const suggested: Assignment = { mapping: null, vehicleId };
  /** Was die Vorschau zeigt; damit rechnet die nächste weiter, und damit läuft der Import */
  const current: Assignment = { mapping: preview?.mapping ?? null, vehicleId };
  // Die Vorschau gilt nur für die Einstellungen, mit denen sie gerechnet ist; der Import schickt die aktuellen
  const changeSettings = (patch: Partial<CsvSettings>) => {
    setSettings({ ...settings, ...patch });
    setPreview(null);
  };

  const send = (fn: typeof previewFn | typeof importFn, chosen: File, { mapping, vehicleId }: Assignment) => {
    const form = new FormData();
    form.set("file", chosen);
    const options = {
      kind,
      encoding: settings.encoding,
      delimiter: settings.delimiter,
      mapping,
      stichtag: kind === "anlagen" ? settings.stichtag : null,
      vehicleId,
      confirm: [...choices].flatMap(([line, choice]) => (choice === "zuordnen" ? [line] : [])),
      createNew: [...choices].flatMap(([line, choice]) => (choice === "neu" ? [line] : [])),
      existingArticles: settings.existingArticles,
    };
    form.set("options", JSON.stringify(options));
    return fn({ data: form });
  };

  const showPreview = (chosen: File, assignment: Assignment) =>
    void run(async () => {
      const next = (await send(previewFn, chosen, assignment)) as Preview;
      setPreview(next);
      setChoices(new Map());
      if (next.vehicle?.selected) onVehicle(next.vehicle.selected);
    });

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    const chosen = fileRef.current?.files?.[0] ?? null;
    if (!chosen) {
      setNotice({ tone: "danger", text: "Wähle zuerst eine CSV-Datei." });
      return;
    }
    setFile(chosen);
    showPreview(chosen, suggested);
  };

  // Die CSV aus FastBill geht wie eine gewählte Datei durch Vorschau und Import
  const onFastbill = () =>
    void run(async () => {
      const { csv, filename, count } = await fastbillFn();
      const chosen = new File([csv], filename, { type: "text/csv" });
      setFile(chosen);
      setPreview((await send(previewFn, chosen, suggested)) as Preview);
      setChoices(new Map());
      setNotice({ tone: "info", text: `${count} Artikel aus FastBill geholt. Prüf die Vorschau; übernommen wird erst mit dem Knopf darunter.` });
    });

  const onImport = () => {
    if (!file || !preview) return;
    void run(async () => {
      const result = (await send(importFn, file, current)) as ImportResult;
      setPreview(null);
      setNotice(meldungMitFokus(csvImportNotice(result, meta), resultRef.current));
    });
  };

  return (
    <div className="stack">
      <CsvFileCard
        kind={kind}
        fastbill={fastbill}
        busy={busy}
        inputRef={fileRef}
        settings={settings}
        onChange={changeSettings}
        onSubmit={onSubmit}
        onFastbill={onFastbill}
      />
      <NoticeBanner notice={notice} />
      {preview && file && (
        <div ref={resultRef} className="stack">
          {preview.source === "csv" && <CsvMappingCard preview={preview} busy={busy} onChange={(change) => showPreview(file, { ...current, ...change })} />}
          <PreviewCard preview={preview} busy={busy} vehicleId={vehicleId} meta={meta} onImport={onImport} choices={choices} onChoose={setChoices} />
        </div>
      )}
    </div>
  );
}
