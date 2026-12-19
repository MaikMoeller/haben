import { createFileRoute } from "@tanstack/react-router";
import { betreiberDatei } from "../../server/betreiber-verzeichnis.ts";

// Auch vor der Anmeldung erreichbar. Nur die beim Start freigegebenen Adressen, kein Dateizugriff beim Abruf.
export const Route = createFileRoute("/api/betreiber/$datei")({
  server: { handlers: { GET: ({ request, params }) => betreiberDatei(request, params.datei) } },
});
