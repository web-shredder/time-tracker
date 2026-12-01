import { describe, expect, it } from "vitest";
import { screenOf } from "./screen";

const ID = "11111111-1111-4111-8111-111111111111";

describe("screenOf", () => {
  it("names the screen and the record on it", () => {
    expect(screenOf(`/w/e2e/projects/${ID}`, "", "e2e")).toEqual({ route: "project", projectId: ID });
    expect(screenOf("/w/e2e/projects", `?client=${ID}&status=all`, "e2e")).toEqual({ route: "projects", clientId: ID });
    expect(screenOf("/w/e2e/projects", "?q=acme", "e2e")).toEqual({ route: "projects" });
    expect(screenOf("/w/e2e/reports/retainers", "", "e2e")).toEqual({ route: "reports" });
    expect(screenOf("/w/e2e/projects/not-an-id", "", "e2e")).toEqual({ route: "projects" });
  });
});
