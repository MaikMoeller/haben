import { describe, expect, it, vi } from "vitest";
import { blockedHost, endpointAllowedAtFetch, endpointBlockedReason } from "./extraction-endpunkt.ts";

vi.mock("node:dns/promises", () => ({ lookup: vi.fn() }));
import { lookup } from "node:dns/promises";

const dns = vi.mocked(lookup);

describe("Adressen der KI-Auslesung aus den Einstellungen", () => {
  it("sperrt lokale Namen, Metadaten-Hosts und private Netze", () => {
    for (const host of [
      "localhost",
      "localhost.",
      "ki.localhost",
      "metadata.google.internal",
      "metadata.google.internal.",
      "metadata.goog",
      "instance-data",
      "0.0.0.0",
      "10.1.2.3",
      "100.64.0.1",
      "127.0.0.1",
      "169.254.169.254",
      "172.16.0.1",
      "172.31.255.255",
      "192.168.1.1",
      "198.18.0.1",
      "224.0.0.1",
      "::",
      "::1",
      "::ffff:127.0.0.1",
      "fd00:ec2::254",
      "fe80::1",
      "ff02::1",
    ]) {
      expect(blockedHost(host), host).toBe(true);
    }
  });

  it("erlaubt öffentliche Hostnamen und Adressen", () => {
    for (const host of ["ki.example.de", "openrouter.ai", "8.8.8.8", "2606:4700:4700::1111", "februar.de", "fc-ai.de"]) {
      expect(blockedHost(host), host).toBe(false);
    }
  });

  it("sperrt Haben selbst und lokale Namen beim Abruf", async () => {
    expect(endpointBlockedReason(new URL("https://haben.example.de/v1"), "https://haben.example.de")).toContain("Haben selbst");
    // Auch ein anderer Port derselben Instanz ist Haben selbst
    expect(endpointBlockedReason(new URL("https://haben.example.de:8443/v1"), "https://haben.example.de")).toContain("Haben selbst");
    expect(await endpointAllowedAtFetch("http://localhost:11434/v1")).toContain("lokales oder internes Netz");
  });

  it("löst beim Abruf auf und sperrt private Ziele, unbekannte Hosts fail-closed", async () => {
    dns.mockResolvedValueOnce([{ address: "93.184.216.34", family: 4 }] as never);
    expect(await endpointAllowedAtFetch("https://ki.example.de/v1")).toBeNull();

    dns.mockResolvedValueOnce([{ address: "10.0.0.7", family: 4 }] as never);
    expect(await endpointAllowedAtFetch("https://ki.example.de/v1")).toContain("löst auf ein lokales");

    dns.mockRejectedValueOnce(new Error("ENOTFOUND"));
    expect(await endpointAllowedAtFetch("https://ki.example.de/v1")).toContain("konnte nicht aufgelöst werden");
  });
});
