// Stub-Worker: legt beim echten Senden die Markierung an wie eric.ts und endet dann, wie Kz 83 es sagt, ohne Antwort.
import { writeFileSync, writeSync } from "node:fs";
import { dirname } from "node:path";

process.once("message", ({ request }) => {
  if (request.echt && !request.xml.includes("VORHER")) writeFileSync(request.echt.markierung, "");
  if (request.xml.includes("NUL")) writeSync(2, "corrupted:\0 x\n");
  if (request.xml.includes("ANGENOMMEN")) angenommen(dirname(request.echt.markierung));
  else if (request.xml.includes("HAENGT")) setInterval(() => {}, 1000);
  else if (request.xml.includes("FEHLER")) process.send({ type: "error", message: "kaputt" }, () => process.exit(0));
  else if (request.xml.includes("ENDE")) process.exit(3);
  else process.kill(process.pid, "SIGSEGV");
});

/** Antwortet mit Transferticket und nennt im Rückgabepuffer das temporäre Verzeichnis */
function angenommen(dir) {
  process.send({ type: "result", result: { code: 0, message: "OK", responseXml: dir, serverResponseXml: "<S/>", transferTicket: "tt-123" } }, () => process.exit(0));
}
