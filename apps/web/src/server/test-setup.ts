import { setTestEnv } from "./test-umgebung.ts";

// setupFiles von Vitest: läuft in jedem Worker vor den Imports jeder Testdatei, auch mit --no-isolate
setTestEnv();

// Kein Test darf über einen tatsächlich konfigurierten Mailzugang senden oder Belege abrufen.
for (const key of Object.keys(process.env)) {
  if (key.startsWith("HABEN_MAIL_") || key.startsWith("HABEN_SYSTEM_SMTP_URL") || key === "HABEN_SYSTEM_MAIL_FROM") delete process.env[key];
}
