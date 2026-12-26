import { createFileRoute } from "@tanstack/react-router";
import { ENTWURF_TOOLS } from "../../server/modules/api/index.ts";
import { BANKABRUF_TOOLS, handleMcpRequest } from "../../server/modules/mcp/index.ts";

const antworten = ({ request }: { request: Request }) => handleMcpRequest(request, [...ENTWURF_TOOLS, ...BANKABRUF_TOOLS]);

/**
 * MCP-Endpunkt für KI-Assistenten (Streamable HTTP, zustandslos). Clients melden sich mit einem API-Token als
 * Bearer-Header an, nicht mit der Sitzung; ohne eingeschalteten Zugang antwortet er mit 401.
 */
export const Route = createFileRoute("/api/mcp")({
  server: { handlers: { POST: antworten, GET: antworten, DELETE: antworten } },
});
