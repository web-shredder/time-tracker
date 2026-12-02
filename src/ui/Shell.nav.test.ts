import { describe, expect, it } from "vitest";
import { bottomItemsFor, navItemsFor } from "./Shell";

// The navigation with every module off is the app's base list, item for item; modules add their
// sections in place and move the phone bar's overflow into More.

describe("navigation and modules", () => {
  it("is the base list for each role with no modules", () => {
    expect(navItemsFor("owner")).toEqual(["time", "reports", "projects", "clients", "tasks", "team", "settings"]);
    expect(navItemsFor("member")).toEqual(["time", "reports", "projects"]);
    expect(navItemsFor("manager", [])).toEqual(["time", "reports", "projects", "clients", "tasks", "team", "settings"]);
    expect(bottomItemsFor(navItemsFor("owner"))).toEqual({ bar: navItemsFor("owner"), more: [] });
  });

  it("adds the sections of the modules a person sees", () => {
    const all = ["expenses", "invoices", "estimates"] as const;
    expect(navItemsFor("owner", [...all])).toEqual(["time", "expenses", "invoices", "estimates", "reports", "projects", "clients", "tasks", "team", "settings"]);
    expect(navItemsFor("member", ["expenses"])).toEqual(["time", "expenses", "reports", "projects"]);
    const owner = bottomItemsFor(navItemsFor("owner", [...all]), [...all]);
    expect(owner.bar).toEqual(["time", "expenses", "invoices", "estimates"]);
    expect(owner.more).toEqual(["reports", "projects", "clients", "tasks", "team", "settings"]);
    expect(bottomItemsFor(navItemsFor("member", ["expenses"]), ["expenses"])).toEqual({ bar: ["time", "expenses", "reports", "projects"], more: [] });
  });
});
