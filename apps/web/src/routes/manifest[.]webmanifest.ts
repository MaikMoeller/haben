import { createFileRoute } from "@tanstack/react-router";
import { betreiberVerzeichnis } from "../server/betreiber-verzeichnis.ts";
import { manifest } from "../server/manifest.ts";

export const Route = createFileRoute("/manifest.webmanifest")({
  server: { handlers: { GET: () => manifest(betreiberVerzeichnis().marke) } },
});
