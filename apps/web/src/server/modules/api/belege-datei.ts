import { sniff } from "../../storage.ts";
import { loadDocumentFile } from "../belege/index.ts";
import { DOCUMENT_MEDIA_TYPES } from "./belege-schemas.ts";
import { DOCUMENT_NOT_FOUND } from "./documents.ts";
import { fileResult, notFound, type ApiRequest, type ApiResult } from "./http.ts";
import type { ApiRoute } from "./routes.ts";

/*
 * Originaldatei eines Belegs über die REST-API (#3872), etwa für die Unterlagen der Steuerberatung. Eigenes Recht, das kein
 * anderes einschließt: Wer Belege nur lesen oder hochladen darf, bekommt keine Dateien.
 */

/** Inhalt, den Haben nicht erkennt; das gibt es nur bei Dateien, die aus einem alten Programm übernommen sind */
const UNKNOWN_TYPE = "application/octet-stream";

async function documentFileHandler(request: ApiRequest): Promise<ApiResult> {
  const file = await loadDocumentFile(request.params.id!);
  if (!file) return notFound(DOCUMENT_NOT_FOUND);
  // Der Typ kommt wie beim Hochladen aus dem Inhalt: Bei übernommenen Belegen hat ihn das alte Programm genannt
  return fileResult(file.bytes, sniff(file.bytes)?.mimeType ?? UNKNOWN_TYPE, file.filename);
}

export const DOCUMENT_FILE_ROUTES: ApiRoute[] = [
  {
    method: "GET",
    path: "/belege/{id}/datei",
    scope: "belege:dateien",
    tag: "Belege",
    summary: "Datei eines Belegs herunterladen",
    description:
      "Die Datei Byte für Byte, wie sie hochgeladen wurde, als Download unter dem Namen des Belegs; auch bei gebuchten, stornierten und " +
      "abgelegten Belegen. Der Beleg bleibt unverändert. Mit sha256 aus GET /belege erkennst du vorher, ob du die Datei schon hast.",
    responses: {
      200: {
        schema: null,
        // Haben erkennt XML immer als application/xml; text/xml gilt nur beim Hochladen
        mediaType: [...DOCUMENT_MEDIA_TYPES.filter((type) => type !== "text/xml"), UNKNOWN_TYPE],
        description: "Die Datei",
      },
    },
    handler: documentFileHandler,
  },
];
