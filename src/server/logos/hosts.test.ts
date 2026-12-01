import { describe, expect, it } from "vitest";
import { isAllowedHostname, isPublicAddress, normalizeDomain, parseIPv6 } from "./hosts";

describe("isAllowedHostname", () => {
  it.each([
    ["example.com", true],
    ["www.example.co.uk", true],
    ["xn--bcher-kva.example", false], // .example is reserved
    ["xn--bcher-kva.com", true],
    ["a-b.example.org", true],
    ["localhost", false],
    ["intranet", false],
    ["printer.local", false],
    ["db.internal", false],
    ["site.test", false],
    ["app.localhost", false],
    ["1.2.3.4", false],
    ["127.0.0.1", false],
    ["[::1]", false],
    ["::1", false],
    ["example.com.", false],
    ["Example.com", false],
    ["exa_mple.com", false],
    ["-example.com", false],
    ["example-.com", false],
    ["example.com:8080", false],
    ["user@example.com", false],
    ["example.123", false],
    ["", false],
  ])("%s -> %s", (host, allowed) => {
    expect(isAllowedHostname(host)).toBe(allowed);
  });
});

describe("normalizeDomain", () => {
  it.each([
    ["https://www.Example.com/about", "example.com"],
    ["Example.com", "example.com"],
    ["  www.example.com  ", "example.com"],
    ["http://shop.example.com:443/x?y=1#z", "shop.example.com"],
    ["example.com/path", "example.com"],
    ["https://user:pass@example.com/", null],
    ["ftp://example.com", null],
    ["javascript:alert(1)", null],
    ["http://127.0.0.1/", null],
    ["http://[::1]/", null],
    ["http://0x7f000001/", null],
    ["http://2130706433/", null],
    ["localhost", null],
    ["printer.local", null],
    ["exa mple.com", null],
    ["", null],
  ])("%s -> %s", (input, expected) => {
    expect(normalizeDomain(input)).toBe(expected);
  });

  it("refuses non-strings", () => {
    expect(normalizeDomain(null)).toBeNull();
    expect(normalizeDomain(42)).toBeNull();
  });
});

describe("isPublicAddress", () => {
  it.each([
    ["93.184.215.14", true],
    ["8.8.8.8", true],
    ["1.1.1.1", true],
    ["0.0.0.0", false],
    ["10.0.0.1", false],
    ["100.64.0.1", false],
    ["100.127.255.255", false],
    ["100.128.0.1", true],
    ["127.0.0.1", false],
    ["169.254.169.254", false],
    ["172.16.0.1", false],
    ["172.31.255.255", false],
    ["172.32.0.1", true],
    ["192.168.1.1", false],
    ["192.0.2.1", false],
    ["198.18.0.1", false],
    ["224.0.0.1", false],
    ["239.255.255.250", false],
    ["255.255.255.255", false],
    ["2606:4700:4700::1111", true],
    ["2001:4860:4860::8888", true],
    ["::", false],
    ["::1", false],
    ["::ffff:127.0.0.1", false],
    ["::ffff:7f00:1", false],
    ["::ffff:169.254.169.254", false],
    ["::ffff:8.8.8.8", true],
    ["::127.0.0.1", false],
    ["64:ff9b::a9fe:a9fe", false],
    ["64:ff9b::808:808", true],
    ["fe80::1", false],
    ["fc00::1", false],
    ["fd00:ec2::254", false],
    ["ff02::1", false],
    ["2001:db8::1", false],
    ["2002:7f00:1::", false],
    ["2001:0:4136:e378::1", false],
    ["fe80::1%en0", false],
    ["not-an-ip", false],
    ["127.1", false],
  ])("%s -> %s", (address, expected) => {
    expect(isPublicAddress(address)).toBe(expected);
  });

  it("expands IPv6 with an embedded IPv4 tail", () => {
    expect(parseIPv6("::ffff:127.0.0.1")).toEqual([0, 0, 0, 0, 0, 0xffff, 0x7f00, 1]);
    expect(parseIPv6("2001:db8::1")).toEqual([0x2001, 0xdb8, 0, 0, 0, 0, 0, 1]);
  });
});
