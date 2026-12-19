import { tabTitel } from "../../../lib/tab-titel.ts";
import { Link, createFileRoute } from "@tanstack/react-router";
import { z } from "zod/mini";
import { FORMAT_LABEL, type InvoiceFormat } from "../../../lib/invoice.ts";
import { getContacts } from "../../../server/functions/contacts.ts";
import { FilterLeiste, FilterSuche, textInAdresse, useTextInAdresse, zaehlerText } from "../../../components/ListenFilter.tsx";
import { Tag } from "../../../components/Status.tsx";
import { menueGruppe } from "../../../lib/menue-gruppe.ts";
import { MoreActionsMenu } from "../../../components/MoreActionsMenu.tsx";

export const Route = createFileRoute("/_app/kontakte/")({
  validateSearch: z.object({
    archiv: z.optional(z.boolean()),
    rolle: z.optional(z.enum(["kunde", "lieferant"])),
    suche: z.optional(textInAdresse(z.string())),
    /** Spaltenkopf sortiert; der Zustand steht im Link, damit er sich teilen lässt (#1112) */
    sort: z.optional(z.enum(["name", "email", "ort", "format"])),
    dir: z.optional(z.enum(["auf", "ab"])),
  }),
  loaderDeps: ({ search }) => ({ archived: search.archiv ?? false, role: search.rolle, query: search.suche?.trim().slice(0, 100) }),
  loader: ({ deps }) => getContacts({ data: deps }),
  head: () => ({ meta: [{ title: tabTitel("Kontakte") }] }),
  component: ContactsPage,
});

const richtungText = (dir: "auf" | "ab") => (dir === "ab" ? "absteigend" : "aufsteigend");

/** Text der Spalte Rechnungsformat; die Sortierung nimmt denselben, damit die Liste so sortiert ist, wie sie aussieht */
const formatText = (c: { leitwegId: string | null; defaultFormat: InvoiceFormat | null }) =>
  c.leitwegId ? "XRechnung (Leitweg-ID)" : c.defaultFormat ? FORMAT_LABEL[c.defaultFormat] : "wie in den Einstellungen";

const ROLE_FILTERS = [
  { label: "Alle", role: undefined },
  { label: "Kunden", role: "kunde" },
  { label: "Lieferanten", role: "lieferant" },
] as const;

function KontaktTabelle() {
  const { contacts } = Route.useLoaderData();
  // Spaltenkopf sortiert: Ohne Auswahl nach Name aufsteigend, ein anderer Kopf aufsteigend, derselbe Kopf nochmal dreht die Richtung (#1112)
  const { sort = "name", dir = "auf" } = Route.useSearch();
  const richtung = dir === "auf" ? 1 : -1;
  const sorted = [...contacts].sort((a, b) => {
    switch (sort) {
      case "email":
        return richtung * (a.email ?? "").localeCompare(b.email ?? "", "de");
      case "ort":
        return richtung * [a.plz, a.ort].filter(Boolean).join(" ").localeCompare([b.plz, b.ort].filter(Boolean).join(" "), "de");
      case "format":
        return richtung * formatText(a).localeCompare(formatText(b), "de");
      default:
        return richtung * a.name.localeCompare(b.name, "de");
    }
  });
  const kopf = (feld: "name" | "email" | "ort" | "format", text: string) => {
    const aktiv = sort === feld;
    const naechste: "auf" | "ab" = aktiv && dir === "auf" ? "ab" : "auf";
    return (
      <Link from="/kontakte/" to="/kontakte" search={(prev) => ({ ...prev, sort: feld, dir: naechste })} className={aktiv ? "sort-head aktiv" : "sort-head"}>
        {text}
        <span className={aktiv ? "" : "muted"} aria-hidden="true">
          {aktiv ? (dir === "auf" ? " \u2191" : " \u2193") : " \u2195"}
        </span>
        {/* Die Richtung im Namen des Links wie in BankSortierKopf, ohne aria-label (siehe Belegliste) */}
        <span className="visually-hidden">{` ${richtungText(naechste)} sortieren${aktiv ? `, zurzeit ${richtungText(dir)} sortiert` : ""}`}</span>
      </Link>
    );
  };
  return (
    <div className="table">
      <div className="table-row head contact-cols">
        {kopf("name", "Name")}
        {kopf("email", "E-Mail")}
        {kopf("ort", "Ort")}
        {kopf("format", "Rechnungsformat")}
      </div>
      {sorted.map((contact) => (
        <Link key={contact.id} to="/kontakte/$id" params={{ id: contact.id }} className="table-row contact-cols">
          <div style={{ minWidth: 0 }}>
            <span className="row-title">{contact.name}</span> {contact.isSupplier && <Tag>{contact.isCustomer ? "Kunde und Lieferant" : "Lieferant"}</Tag>}{" "}
            {contact.archivedAt && <Tag>archiviert</Tag>}
            {contact.kundennummer && (
              <span className="small muted mono" style={{ display: "block" }}>
                {contact.kundennummer}
              </span>
            )}
          </div>
          <div className="small muted ellipsis">
            {contact.email || "–"}
            {contact.telefon && <span style={{ display: "block" }}>{contact.telefon}</span>}
          </div>
          <div className="muted">{[contact.plz, contact.ort].filter(Boolean).join(" ") || "–"}</div>
          <div className="small muted">{formatText(contact)}</div>
        </Link>
      ))}
    </div>
  );
}

function KontaktFilter() {
  const { contacts, gesamt } = Route.useLoaderData();
  const { archiv, rolle, suche, sort, dir } = Route.useSearch();
  const navigate = Route.useNavigate();
  const [query, setQuery] = useTextInAdresse(suche, (suche) => void navigate({ search: (prev) => ({ ...prev, suche }), replace: true, resetScroll: false }));
  const anzahl = zaehlerText(contacts.length, gesamt, ["Kontakt", "Kontakte", "Kontakten"]);
  return (
    <FilterLeiste label="Kontakte filtern" zaehler={sort ? anzahl : `${anzahl}, nach Name ${richtungText(dir ?? "auf")}`}>
      <FilterSuche label="Kontakte durchsuchen" placeholder="Suchen: Name, Nummer, E-Mail, Telefon, Ort" value={query} onChange={setQuery} maxLength={100} />
      <nav aria-label="Rolle und Archivstatus" className="chip-row">
        {ROLE_FILTERS.map((f) => (
          <Link
            key={f.label}
            from="/kontakte/"
            to="/kontakte"
            activeOptions={{ explicitUndefined: true }}
            search={(prev) => ({ ...prev, suche: query || undefined, rolle: f.role })}
            className={rolle === f.role ? "chip active" : "chip"}
            aria-current={rolle === f.role ? "page" : undefined}
          >
            {f.label}
          </Link>
        ))}
        <Link
          from="/kontakte/"
          to="/kontakte"
          activeOptions={{ explicitUndefined: true }}
          search={(prev) => ({ ...prev, suche: query || undefined, archiv: archiv ? undefined : true })}
          className={archiv ? "chip active" : "chip"}
          aria-current={archiv ? "page" : undefined}
        >
          Archivierte zeigen
        </Link>
      </nav>
    </FilterLeiste>
  );
}

function KontakteLeer({ gesamt }: { gesamt: number }) {
  const { rolle, archiv, suche, sort, dir } = Route.useSearch();
  if (rolle || archiv || suche) {
    const text = suche
      ? `Kein Kontakt passt zu „${suche}“.`
      : rolle
        ? `Keine ${rolle === "kunde" ? "Kunden" : "Lieferanten"}.`
        : "Keine Kontakte, auch keine archivierten.";
    return (
      <p className="muted" style={{ margin: 0 }}>
        {text}{" "}
        <Link to="/kontakte" search={{ sort, dir }}>
          Filter zurücksetzen
        </Link>
      </p>
    );
  }
  if (gesamt > 0)
    return (
      <p className="muted" style={{ margin: 0 }}>
        Alle Kontakte sind archiviert.{" "}
        <Link to="/kontakte" search={{ sort, dir, archiv: true }}>
          Archivierte zeigen
        </Link>
      </p>
    );
  return (
    <>
      <p className="muted" style={{ margin: 0 }}>
        Hier stehen deine Kunden und Lieferanten.
      </p>
      <Link to="/kontakte/neu" className="btn btn-primary" style={{ alignSelf: "flex-start" }}>
        Neuer Kontakt
      </Link>
    </>
  );
}

function ContactsPage() {
  const { contacts, gesamt } = Route.useLoaderData();
  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">{menueGruppe("/kontakte")}</div>
          <h1>Kontakte</h1>
        </div>
        <div className="actions">
          <Link to="/kontakte/neu" className="btn btn-primary">
            Neuer Kontakt
          </Link>
          <MoreActionsMenu label="Aktionen für Kontakte" items={[{ key: "csv", label: "CSV importieren", href: "/csv-import?art=kontakte" }]} />
        </div>
      </div>
      {gesamt > 0 && <KontaktFilter />}
      <section className="card" aria-label="Kontaktliste">
        {contacts.length === 0 ? <KontakteLeer gesamt={gesamt} /> : <KontaktTabelle />}
      </section>
    </>
  );
}
