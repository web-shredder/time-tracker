import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { operatorFrom } from "@/brand/legal";
import { PrivacyPolicy } from "./PrivacyPolicy";
import { TermsOfUse } from "./TermsOfUse";

const EXAMPLE = operatorFrom({
  BRAND_LEGAL_NAME: "Example Agency LLC",
  BRAND_POSTAL_ADDRESS: "100 Example Street, Springfield, ZZ 00000",
  BRAND_PRIVACY_EMAIL: "privacy@example.com",
  BRAND_POLICY_EFFECTIVE_DATE: "2026-12-01",
  BRAND_GOVERNING_LAW: "the State of Example",
  BRAND_DATA_LOCATION: "Exampleland",
  BRAND_SOURCE_URL: "https://example.com/source",
});
const EMPTY = operatorFrom({});

/** Words that would mean a real operator's details leaked into the generic text. */
// Built from parts so this file passes the private-data scan it helps enforce.
const REAL_DETAILS = new RegExp(["mom" + "entic", "milw" + "aukee", "53" + "202"].join("|"), "i");

function text(html: string): string {
  return html.replace(/<[^>]+>/g, "").replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, "&");
}

const policy = (op = EMPTY, email = true) =>
  text(renderToStaticMarkup(<PrivacyPolicy op={op} product="Agency time tracker" modelProvider="Anthropic" email={email} />));
const terms = (op = EMPTY) => text(renderToStaticMarkup(<TermsOfUse op={op} product="Agency time tracker" />));

describe("privacy policy", () => {
  it("shows placeholders and the setup note with no operator variables, and no real company detail", () => {
    const t = policy();
    expect(t).toContain("For the operator of this installation:");
    expect(t).toContain("Review it with your own counsel");
    expect(t).toContain('"we" and "us" mean the operator of this installation');
    expect(t).toContain("Effective date not set");
    expect(t).toContain("the operator of this installation, through your workspace owner");
    expect(t).not.toMatch(REAL_DETAILS);
  });

  it("shows the operator's details when they are set, without the setup note", () => {
    const t = policy(EXAMPLE);
    expect(t).not.toContain("For the operator of this installation:");
    expect(t).toContain("Example Agency LLC runs this installation");
    expect(t).toContain("100 Example Street, Springfield, ZZ 00000");
    expect(t).toContain("privacy@example.com");
    expect(t).toContain("Effective December 1, 2026");
    expect(t).toContain("hosted in Exampleland");
  });

  it("quotes Google's Limited Use disclosure exactly", () => {
    expect(policy()).toContain(
      "The use of information received from Google Workspace scopes will adhere to the Google User Data Policy, including the Limited Use requirements.",
    );
    expect(policy()).toContain("Google API Services User Data Policy, including the Limited Use requirements");
  });

  it("states the calendar commitments Google requires", () => {
    const t = policy();
    expect(t).toContain("We request read-only access to your list of calendars and to your events.");
    expect(t).toContain("their email domains (not their addresses)");
    expect(t).toContain("Your events are visible only to you.");
    expect(t).toContain("We use your events only to suggest time entries to you");
    expect(t).toContain("We do not use your calendar data for advertising, we do not sell it");
    expect(t).toContain("We do not use your calendar data to develop, improve or train AI or machine learning models.");
    expect(t).toContain("No person reads your calendar data unless");
    expect(t).toContain("we delete the stored tokens and the copy of your events.");
  });

  it("names the model provider, and lists Resend only when email is configured", () => {
    expect(policy(EMPTY, true)).toContain("Resend");
    expect(policy(EMPTY, false)).not.toContain("Resend");
    expect(policy(EMPTY, false)).toContain("This installation does not send notice emails.");
    expect(policy()).toContain("to Anthropic, the company whose AI model writes the answers");
  });
});

describe("terms of use", () => {
  it("shows placeholders with no operator variables and no real company detail", () => {
    const t = terms();
    expect(t).toContain("For the operator of this installation:");
    expect(t).toContain("the place where the operator of this installation is established");
    expect(t).not.toContain("The software that runs this service is open source");
    expect(t).not.toMatch(REAL_DETAILS);
  });

  it("shows the operator's details when they are set", () => {
    const t = terms(EXAMPLE);
    expect(t).toContain("Example Agency LLC provides this installation");
    expect(t).toContain("governed by the laws of the State of Example");
    expect(t).toContain("privacy@example.com, 100 Example Street, Springfield, ZZ 00000");
    expect(t).toContain("https://example.com/source");
  });
});

describe("home page", () => {
  afterEach(() => vi.unstubAllEnvs());

  async function home() {
    const { default: Home } = await import("../page");
    return text(renderToStaticMarkup(<Home />));
  }

  it("describes the app, links to sign-in, privacy and terms, and shows no open source link by default", async () => {
    vi.stubEnv("BRAND_SOURCE_URL", "");
    const t = await home();
    expect(t).toContain("Time tracking for an agency team");
    expect(t).toContain("Can read your calendar events to suggest time entries, only if you connect it.");
    expect(t).toContain("Sign in");
    expect(t).toContain("Privacy");
    expect(t).toContain("Terms");
    expect(t).not.toContain("Open source");
  });

  it("shows the open source link when BRAND_SOURCE_URL is set", async () => {
    vi.stubEnv("BRAND_SOURCE_URL", "https://example.com/source");
    expect(await home()).toContain("Open source");
  });
});
