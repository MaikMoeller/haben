import { defineConfig } from "vitest/config";
import wurzel from "../../../../../vitest.config.ts";

// Wie die echte Konfiguration, aber nur die Dateien dieses Ordners und ohne migrierte Vorlage
export default defineConfig({ ...wurzel, test: { ...wurzel.test, include: ["apps/web/src/server/test-fixtures/*.fixture.ts"], globalSetup: [] } });
