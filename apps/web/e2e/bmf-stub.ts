/** Nur der E2E-Server für belege-steuern-fremdwaehrung lädt diesen Stub; Anfragen an das echte BMF sind ausgeschlossen. */
const originalFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = new URL(typeof input === "string" || input instanceof URL ? input.toString() : input.url);
  if (url.hostname === "www.bundesfinanzministerium.de") {
    return Promise.resolve(new Response("Land;ISO-Code;Januar;Dezember\nTestland;XTS;1,08;1,08\n", { headers: { "content-type": "text/csv" } }));
  }
  return originalFetch(input, init);
};
