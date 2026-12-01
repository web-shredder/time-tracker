import { describe, expect, it } from "vitest";
import { appOrigin, emailConfigured, longDate, modelProvider, operatorFrom, operatorName } from "./legal";

const EXAMPLE = {
  BRAND_LEGAL_NAME: "Example Agency LLC",
  BRAND_POSTAL_ADDRESS: "100 Example Street #4, Springfield, ZZ 00000",
  BRAND_PRIVACY_EMAIL: "privacy@example.com",
  BRAND_POLICY_EFFECTIVE_DATE: "2026-12-01",
  BRAND_GOVERNING_LAW: "the State of Example",
  BRAND_DATA_LOCATION: "Exampleland",
  BRAND_SOURCE_URL: "https://example.com/source/",
};

describe("operatorFrom", () => {
  it("is all placeholders when nothing is set", () => {
    const op = operatorFrom({});
    expect(op).toEqual({
      legalName: null,
      postalAddress: null,
      privacyEmail: null,
      effectiveDate: null,
      governingLaw: null,
      dataLocation: null,
      sourceUrl: null,
      configured: false,
    });
    expect(operatorName(op)).toBe("the operator of this installation");
  });

  it("reads each variable and is configured with the four required ones", () => {
    const op = operatorFrom(EXAMPLE);
    expect(op).toEqual({
      legalName: "Example Agency LLC",
      postalAddress: "100 Example Street #4, Springfield, ZZ 00000",
      privacyEmail: "privacy@example.com",
      effectiveDate: "2026-12-01",
      governingLaw: "the State of Example",
      dataLocation: "Exampleland",
      sourceUrl: "https://example.com/source",
      configured: true,
    });
    expect(operatorName(op)).toBe("Example Agency LLC");
  });

  it("is not configured while one required value is missing", () => {
    expect(operatorFrom({ ...EXAMPLE, BRAND_PRIVACY_EMAIL: " " }).configured).toBe(false);
  });

  it("drops malformed values", () => {
    const op = operatorFrom({
      BRAND_PRIVACY_EMAIL: "not an address",
      BRAND_POLICY_EFFECTIVE_DATE: "2026-02-30",
      BRAND_SOURCE_URL: "http://example.com",
    });
    expect(op.privacyEmail).toBeNull();
    expect(op.effectiveDate).toBeNull();
    expect(op.sourceUrl).toBeNull();
  });
});

describe("helpers", () => {
  it("writes dates out in American English", () => {
    expect(longDate("2026-12-01")).toBe("December 1, 2026");
  });

  it("names the model provider from a gateway model id", () => {
    expect(modelProvider("anthropic/claude-sonnet-5.5")).toBe("Anthropic");
    expect(modelProvider("openai/gpt-5")).toBe("OpenAI");
    expect(modelProvider("acme/model")).toBe("the model's provider");
    expect(modelProvider()).toBe("Anthropic");
  });

  it("reads the app origin from APP_URL, then the Vercel production domain", () => {
    expect(appOrigin({ APP_URL: "https://time.example.com/path" })).toBe("https://time.example.com");
    expect(appOrigin({ VERCEL_PROJECT_PRODUCTION_URL: "time.example.com" })).toBe("https://time.example.com");
    expect(appOrigin({})).toBeNull();
  });

  it("treats email as configured only with a key and a sender", () => {
    expect(emailConfigured({ RESEND_API_KEY: "key" })).toBe(false);
    expect(emailConfigured({ RESEND_API_KEY: "key", BRAND_EMAIL_FROM: "notices@example.com" })).toBe(true);
  });
});
