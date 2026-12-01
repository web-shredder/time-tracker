import { describe, expect, it } from "vitest";
import { brandFrom, DEFAULT_BRAND, emailSender } from "./config";

describe("brandFrom", () => {
  it("uses the neutral defaults when nothing is set", () => {
    expect(brandFrom({})).toEqual(DEFAULT_BRAND);
    expect(DEFAULT_BRAND.name).toBe("Agency time tracker");
  });

  it("treats blank values as unset", () => {
    expect(brandFrom({ NEXT_PUBLIC_BRAND_NAME: "  ", NEXT_PUBLIC_BRAND_MARK_URL: "" })).toEqual(DEFAULT_BRAND);
  });

  it("reads each variable", () => {
    expect(
      brandFrom({
        NEXT_PUBLIC_BRAND_NAME: "Hours",
        NEXT_PUBLIC_BRAND_MARK_URL: "/mark.png",
        NEXT_PUBLIC_BRAND_ICON_URL: "/icon.png",
        NEXT_PUBLIC_BRAND_APPLE_ICON_URL: "/apple.png",
        NEXT_PUBLIC_BRAND_SUPPORT_EMAIL: "help@example.com",
      }),
    ).toMatchObject({ name: "Hours", markUrl: "/mark.png", iconUrl: "/icon.png", appleIconUrl: "/apple.png", supportEmail: "help@example.com" });
  });

  it("shows the maker credit unless NEXT_PUBLIC_BRAND_CREDIT is off", () => {
    expect(brandFrom({}).credit).toEqual(DEFAULT_BRAND.credit);
    expect(brandFrom({ NEXT_PUBLIC_BRAND_CREDIT: "off" }).credit).toBeNull();
    expect(brandFrom({ NEXT_PUBLIC_BRAND_CREDIT: "OFF" }).credit).toBeNull();
  });
});

describe("emailSender", () => {
  it("has no sender by default, so email stays off", () => {
    expect(emailSender({})).toEqual({ from: null, replyTo: null });
  });

  it("prefers the BRAND_ names and still reads the older NOTICE_ names", () => {
    expect(emailSender({ BRAND_EMAIL_FROM: "A <a@example.com>", NOTICE_FROM: "B <b@example.com>" }).from).toBe("A <a@example.com>");
    expect(emailSender({ NOTICE_FROM: "B <b@example.com>", NOTICE_REPLY_TO: "r@example.com" })).toEqual({
      from: "B <b@example.com>",
      replyTo: "r@example.com",
    });
  });

  it("gives a bare sender address the product name", () => {
    expect(emailSender({ BRAND_EMAIL_FROM: "notices@example.com" }).from).toBe(`${DEFAULT_BRAND.name} <notices@example.com>`);
    expect(emailSender({ BRAND_EMAIL_FROM: "notices@example.com", NEXT_PUBLIC_BRAND_NAME: "Hours" }).from).toBe("Hours <notices@example.com>");
  });

  it("falls back to the support address for replies", () => {
    expect(emailSender({ BRAND_EMAIL_FROM: "A <a@example.com>", NEXT_PUBLIC_BRAND_SUPPORT_EMAIL: "help@example.com" }).replyTo).toBe(
      "help@example.com",
    );
  });
});
