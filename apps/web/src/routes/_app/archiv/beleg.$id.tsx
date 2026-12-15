import { formatEuro } from "@haben/core";
import { Link, createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { AccountingTypeDecision } from "../../../components/archiv/AccountingTypeDecision.tsx";
import { ArchivDateivorschau } from "../../../components/archiv/ArchivDateivorschau.tsx";
import { FileStateCard, MissingFileBanner } from "../../../components/archiv/Dateistand.tsx";
import { LEGACY_TYPES } from "../../../components/archiv/LegacyVouchers.tsx";
import { BuchungLinks } from "../../../components/Ledger.tsx";
import { Optionsfelder } from "../../../components/Optionsfelder.tsx";
import { legacySource } from "../../../lib/altbestand.ts";
import { formatDate, formatDateTime } from "../../../lib/format.ts";
import { getLegacyVoucher } from "../../../server/functions/archiv-beleg.ts";
import styles from "../../../styles/archiv.css?url";
import { NewTabLink } from "../../../components/NewTabLink.tsx";

export const Route = createFileRoute("/_app/archiv/beleg/$id")({
  loader: ({ params }) => getLegacyVoucher({ data: { id: params.id } }),
  head: ({ loaderData }) => ({
    meta: [{ title: `${loaderData?.voucher.number || "Beleg"} · Archiv · Haben` }],
    links: [{ rel: "stylesheet", href: styles }],
  }),
  component: LegacyVoucherPage,
});

const PAYMENT_STATUS: Record<string, string> = {
  balanced: "ausgeglichen",
  cancelled: "storniert",
  openRevenue: "offene Forderung",
  openExpense: "offene Verbindlichkeit",
  // aus sevDesk
  open: "offen",
  partlyPaid: "teilweise bezahlt",
};

function LegacyVoucherPage() {
  const { voucher, files, dunnings, fileState, buchungen } = Route.useLoaderData();
  // Die eigene Datei vor der Datei einer Vorlage, auch wenn sie erst später nachgeladen wurde
  const [selected, setSelected] = useState(files.find((f) => f.role === "pdf")?.id ?? files.find((f) => f.role === "anhang")?.id ?? files[0]?.id ?? null);
  const file = files.find((f) => f.id === selected) ?? null;
  const src = file ? `/api/altbeleg/${file.id}` : null;
  const source = legacySource(voucher.source, voucher.sourceName);
  const reloadIssue = fileState.status === "anhang_fehlt" || !file ? fileState.reloadIssue : null;
  return (
    <>
      <div className="page-head">
        <div>
          <div className="eyebrow">
            <Link to="/archiv" search={{ ansicht: "belege", jahr: Number(voucher.date.slice(0, 4)) }}>
              Archiv
            </Link>{" "}
            › {LEGACY_TYPES[voucher.type] ?? voucher.type} aus {source.name}
          </div>
          <h1>{voucher.number || voucher.contactName || "Beleg"}</h1>
        </div>
        {file && src && (
          <div className="actions">
            <a className="btn archive-download" href={`${src}?download`} download>
              {file.filename} herunterladen
            </a>
          </div>
        )}
      </div>
      <div className="grid-main">
        <section className="card stack" aria-label="Datei">
          {files.length > 1 && selected && (
            <Optionsfelder
              label="Angezeigte Datei"
              options={files.map((f) => ({
                value: f.id,
                label: `${f.role === "xml" ? "E-Rechnung (XML)" : f.role === "vorlage" ? `${f.filename} (aus der Vorlage)` : f.filename}${f.role === "datev-export" ? " (aus DATEV-Export)" : f.reloadedAt && f.role !== "vorlage" ? " (nachgeladen)" : ""}`,
              }))}
              value={selected}
              onChange={setSelected}
            />
          )}
          {reloadIssue && <div className={`banner ${fileState.status === "abruf_fehlgeschlagen" ? "banner-danger" : "banner-info"}`}>{reloadIssue}</div>}
          {file?.role === "vorlage" && (
            <p className="small muted" style={{ margin: 0 }}>
              Aus der Vorlage: {source.product} führt die Datei nur an der Vorlage des wiederkehrenden Belegs, nicht am einzelnen Beleg.
            </p>
          )}
          {file?.role === "datev-export" && (
            <p className="small muted" style={{ margin: 0 }}>
              Belegbild aus dem DATEV-Export von sevDesk.
            </p>
          )}
          {file?.reloadedAt && (
            <p className="small muted" style={{ margin: 0 }}>
              Nachgeladen am {formatDateTime(file.reloadedAt)}. Die übrigen Angaben stammen aus dem ersten Import.
            </p>
          )}
          {!file || !src ? (
            !reloadIssue && (
              <MissingFileBanner
                status={fileState.status}
                product={source.product}
                grund={fileState.ohneBelegGrund}
                bestaetigbar={fileState.canConfirmWithoutFile}
              />
            )
          ) : (
            <ArchivDateivorschau datei={file} src={src} archiv="altbeleg" />
          )}
        </section>
        <div className="stack">
          <section className="card stack" aria-labelledby="facts-heading">
            <h2 id="facts-heading" style={{ margin: 0 }}>
              Angaben
            </h2>
            <AccountingTypeDecision voucher={voucher} />
            <dl className="facts">
              <dt>Kontakt</dt>
              <dd>
                {voucher.contactId ? (
                  <Link to="/kontakte/$id" params={{ id: voucher.contactId }}>
                    {voucher.contactName}
                  </Link>
                ) : (
                  voucher.contactName || "–"
                )}
              </dd>
              <dt>Datum</dt>
              <dd>{formatDate(voucher.date)}</dd>
              {voucher.serviceFrom && (
                <>
                  <dt>Leistung</dt>
                  <dd>
                    {formatDate(voucher.serviceFrom)}
                    {voucher.serviceTo && voucher.serviceTo !== voucher.serviceFrom ? ` bis ${formatDate(voucher.serviceTo)}` : ""}
                  </dd>
                </>
              )}
              {voucher.dueDate && (
                <>
                  <dt>Fällig</dt>
                  <dd>{formatDate(voucher.dueDate)}</dd>
                </>
              )}
              <dt>Status in {source.name}</dt>
              <dd>{voucher.status}</dd>
              {voucher.taxes.map((t) => (
                <TaxRow key={t.rate} rate={t.rate} net={t.net} tax={t.tax} />
              ))}
              <dt>Brutto</dt>
              <dd className="amount" style={{ fontWeight: 600 }}>
                {formatEuro(voucher.gross)}
                {voucher.currency !== "EUR" ? ` (${voucher.currency})` : ""}
              </dd>
              {/* Übernommene Buchungen, die auf diesen Beleg verweisen (#2651), wie an Rechnung und Beleg (#1855) */}
              {buchungen.length > 0 && (
                <>
                  <dt>Im Journal</dt>
                  <dd>
                    <BuchungLinks buchungen={buchungen} />
                  </dd>
                </>
              )}
            </dl>
            {voucher.categories.length > 0 && <div className="small muted">Kategorie: {voucher.categories.map((c) => c.name || c.categoryId).join(", ")}</div>}
            {/* Tags aus sevDesk, nur zum Lesen, bis Haben eigene hat (#2377) */}
            {voucher.tags.length > 0 && (
              <div className="small muted">
                Tags in {source.name}: {voucher.tags.join(", ")}
              </div>
            )}
            {voucher.remark && (
              <p className="small" style={{ margin: 0 }}>
                {voucher.remark}
              </p>
            )}
          </section>
          <FileStateCard
            voucherId={voucher.id}
            fileState={fileState}
            product={source.product}
            facts={[
              { label: "Kontakt", value: voucher.contactName || "–" },
              { label: "Datum", value: formatDate(voucher.date) },
              { label: "Betrag", value: formatEuro(voucher.gross), strong: true },
            ]}
          />
          {voucher.payment && (
            <section className="card stack" aria-labelledby="payment-heading">
              <h2 id="payment-heading" style={{ margin: 0 }}>
                Zahlungen
              </h2>
              {voucher.paymentHistoryIssue && (
                <p className="banner banner-info" role="status">
                  {voucher.paymentHistoryIssue}
                </p>
              )}
              <div className="small">
                {PAYMENT_STATUS[voucher.payment.status] ?? voucher.payment.status}
                {voucher.payment.openAmount ? `, offen ${formatEuro(voucher.payment.openAmount)}` : ""}
              </div>
              {voucher.payment.items.map((item, i) => (
                <div key={i} className="history-row small">
                  <span>{formatDate(item.date)}</span>
                  <span className="muted">{item.account ?? item.type}</span>
                  <span className="amount">{formatEuro(item.amount)}</span>
                </div>
              ))}
            </section>
          )}
          {dunnings.length > 0 && (
            <section className="card stack" aria-labelledby="dunning-heading">
              <h2 id="dunning-heading" style={{ margin: 0 }}>
                Mahnungen
              </h2>
              {dunnings.map((d) => (
                <div key={d.id} className="history-row small">
                  <span>{formatDate(d.date)}</span>
                  <span className="muted">
                    {d.level ? `Stufe ${d.level}` : "Stufe unbekannt"}
                    {d.dueDate ? `, Frist ${formatDate(d.dueDate)}` : ""}
                    {d.files[0] && (
                      <>
                        {" · "}
                        <NewTabLink href={`/api/archiv/mahnungsdatei/${d.files[0].id}`}>PDF</NewTabLink>
                      </>
                    )}
                  </span>
                  <span className="amount">{d.total == null ? "–" : formatEuro(d.total)}</span>
                </div>
              ))}
              <p className="small muted" style={{ margin: 0 }}>
                Aus {source.name} archiviert; ohne Wirkung auf Umsatz, Steuer und offene Posten.
              </p>
            </section>
          )}
          <p className="small muted" style={{ margin: 0 }}>
            Übernommen am {formatDateTime(voucher.createdAt)} · {source.name}-ID {voucher.externalId}
          </p>
        </div>
      </div>
    </>
  );
}

function TaxRow({ rate, net, tax }: { rate: number; net: number; tax: number }) {
  const percent = `${(rate / 100).toLocaleString("de-DE")} %`;
  return (
    <>
      <dt>Netto {percent}</dt>
      <dd className="amount">{formatEuro(net)}</dd>
      <dt>USt {percent}</dt>
      <dd className="amount">{formatEuro(tax)}</dd>
    </>
  );
}
