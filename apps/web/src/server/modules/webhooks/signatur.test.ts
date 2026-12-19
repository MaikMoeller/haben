import { describe, expect, it } from "vitest";
import { neuesSecret, signatur } from "./signatur.ts";

// Prüfwert aus den Tests der Referenzbibliothek (Python): https://github.com/standard-webhooks/standard-webhooks/blob/d897a9ffdcbb694d8b7fcfbbe18aba43fe0dbddf/libraries/python/tests/test_webhooks.py#L252
describe("Signatur nach Standard Webhooks", () => {
  it("ergibt den Prüfwert der Referenzbibliothek", () => {
    expect(signatur("whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw", "msg_p5jXN8AQM9LWM0D4loKWxJek", 1614265330, '{"test": 2432232314}')).toBe(
      "v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=",
    );
  });

  it("erzeugt ein Secret mit whsec_ und 32 zufälligen Bytes", () => {
    const secret = neuesSecret();
    expect(secret).toMatch(/^whsec_[A-Za-z0-9+/]{43}=$/);
    expect(Buffer.from(secret.slice(6), "base64")).toHaveLength(32);
    expect(neuesSecret()).not.toBe(secret);
  });
});
