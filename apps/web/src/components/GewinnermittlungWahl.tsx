import { isEinzelunternehmen } from "@haben/core";
import { Link } from "@tanstack/react-router";
import type { getCompany } from "../server/functions/company.ts";

export function GewinnermittlungWahl({ company }: { company: Awaited<ReturnType<typeof getCompany>>["company"] }) {
  if (!isEinzelunternehmen(company.rechtsform)) return null;
  return (
    <section className="stack" aria-labelledby="gewinnermittlung-titel">
      <h4 id="gewinnermittlung-titel">Gewinnermittlung</h4>
      <p>
        {company.bilanzAbJahr
          ? `Bilanz ab ${company.bilanzAbJahr}. Der geprüfte Einstieg und seine Bestände bleiben nachlesbar.`
          : "Du ermittelst den Gewinn derzeit mit der EÜR. Für einen Bilanzstart prüfst du zuerst die Eröffnungsbestände und gegebenenfalls den Übergangsgewinn."}
      </p>
      <div>
        <Link className="btn" to="/einstellungen/gewinnermittlung">
          {company.bilanzAbJahr ? "Bilanzbeginn ansehen" : "Bilanzbeginn vorbereiten"}
        </Link>
      </div>
    </section>
  );
}
