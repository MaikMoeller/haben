/*
 * Zugang für KI-Assistenten über MCP (#96): Endpunkt /api/mcp, API-Tokens, Protokoll der Werkzeugaufrufe und die
 * lesenden Werkzeuge. Lokale Clients mit API-Token, Connectors (claude.ai) per OAuth (oauth.ts). Dieselben Tokens melden
 * sich mit eigenen Rechten an der REST-API an (modules/api, #199); dort stehen auch die Werkzeuge für Entwürfe (#3885).
 *
 * Öffentliche Schnittstelle des Moduls: Andere Module, Server Functions und Routen importieren nur von hier
 * (Modulgrenzen, scripts/modulgrenzen/regel.ts).
 */
export { handleMcpRequest, rateLimited } from "./server.ts";
export { ladeStand } from "./stand.ts";
export {
  authenticateBasicToken,
  authenticateMcp,
  createMcpToken,
  hasScope,
  listMcpTokens,
  mcpEnabled,
  McpError,
  mcpTokenInputSchema,
  revokeMcpToken,
  reactivateMcpToken,
  setMcpEnabled,
  tokenActor,
  QUELLEN_RECHTE,
  TOKEN_SCOPE_LABELS,
  TOKEN_SCOPES,
  type McpAccess,
  type TokenScope,
} from "./tokens.ts";
export { recentMcpCalls, recordMcpCall } from "./aufrufe.ts";
export { assistantName, assistantReference, createdByAssistant } from "./entwurf-herkunft.ts";
export { BANKABRUF_TOOLS } from "./bankabruf.ts";
export { MCP_TOOLS } from "./tools.ts";
export { euro, link, type McpWriteTool, writeTool, type WriteToolContext } from "./werkzeug.ts";
export {
  authorizationServerMetadata,
  checkAuthorizeRequest,
  decideAuthorization,
  handleMetadata,
  handlePreflight,
  handleRegister,
  handleToken,
  OAUTH_EXTRA_SCOPES,
  oauthAvailable,
  protectedResourceMetadata,
  resetOAuthStateForTests,
  type AuthorizeParams,
  type OAuthExtraScope,
  type ConsentOwner,
} from "./oauth.ts";
