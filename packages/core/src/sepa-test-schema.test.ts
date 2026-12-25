import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { loadVerifiedSchema } from "./sepa-test-schema.ts";

const schema = "<schema>DK</schema>";
const hash = createHash("sha256").update(schema).digest("hex");

describe("loadVerifiedSchema", () => {
  it("retries a transient network failure and still verifies the schema hash", async () => {
    const responses: (Response | Error)[] = [new Error("temporary network failure"), new Response(schema, { status: 200 })];
    let calls = 0;
    const fetcher = async () => {
      calls++;
      const response = responses.shift()!;
      if (response instanceof Error) throw response;
      return response;
    };

    await expect(loadVerifiedSchema("https://example.test/schema.xsd", hash, fetcher, async () => {})).resolves.toBe(schema);
    expect(calls).toBe(2);
  });

  it("does not retry or accept a schema with a different hash", async () => {
    let calls = 0;
    const fetcher = async () => {
      calls++;
      return new Response("<schema>changed</schema>", { status: 200 });
    };

    await expect(loadVerifiedSchema("https://example.test/schema.xsd", hash, fetcher, async () => {})).resolves.toBeNull();
    expect(calls).toBe(1);
  });
});
