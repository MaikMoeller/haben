import { beforeEach, describe, expect, it, vi } from "vitest";
import { ladeAdressbuch, vergissAdressbuchFuerTests } from "./adressbuch.ts";

const stammdaten = vi.hoisted(() => ({ listContacts: vi.fn(), listAllContactPersons: vi.fn(), listDeletedContactPersonIds: vi.fn() }));
vi.mock("../stammdaten/index.ts", () => stammdaten);

describe("Zwischenspeicher des Adressbuchs", () => {
  beforeEach(() => vergissAdressbuchFuerTests());

  it("behält einen gescheiterten Bau nicht, die nächste Anfrage baut neu", async () => {
    stammdaten.listContacts.mockRejectedValueOnce(new Error("Datenbank kurz weg")).mockResolvedValue([]);
    stammdaten.listAllContactPersons.mockResolvedValue([]);
    stammdaten.listDeletedContactPersonIds.mockResolvedValue([]);
    const jetzt = Date.now();
    await expect(ladeAdressbuch(jetzt)).rejects.toThrow("Datenbank kurz weg");
    await expect(ladeAdressbuch(jetzt + 1)).resolves.toMatchObject({ entfernt: [] });
    expect(stammdaten.listContacts).toHaveBeenCalledTimes(2);
  });

  it("meldet eine Person als entfernt, die während des Baus gelöscht wird (#3832)", async () => {
    let geloescht: string[] = [];
    stammdaten.listContacts.mockResolvedValue([]);
    stammdaten.listAllContactPersons.mockImplementation(async () => {
      await new Promise((fertig) => setTimeout(fertig, 5));
      geloescht = ["p1"];
      return [];
    });
    stammdaten.listDeletedContactPersonIds.mockImplementation(async () => geloescht);
    expect((await ladeAdressbuch()).entfernt).toEqual(["/api/carddav/kontakte/p1.vcf"]);
  });
});
