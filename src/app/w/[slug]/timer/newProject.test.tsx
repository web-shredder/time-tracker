// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PickerProject } from "@/server/time-types";
import type { CreatedProject } from "../_create/CreateProvider";

const openProject = vi.fn();
let canCreate = true;
vi.mock("../_create/CreateProvider", () => ({ useCreate: () => ({ canCreate, openProject, openClient: vi.fn(), preload: vi.fn() }) }));

const { useNewProject } = await import("./newProject");

afterEach(() => {
  cleanup();
  openProject.mockReset();
  canCreate = true;
});

const CREATED: CreatedProject = { id: "p9", name: "Launch", clientId: "c1", clientName: "Northwind", clientLogoUrl: null };

function harness(props: { projects?: PickerProject[]; open?: (done: (p: CreatedProject) => void) => void }) {
  const out: { current: ReturnType<typeof useNewProject> | null } = { current: null };
  const select = vi.fn();
  let projectId: string | null = null;
  function Probe() {
    out.current = useNewProject({ projects: props.projects ?? [], projectId, taskId: null, select, open: props.open });
    return null;
  }
  const view = render(<Probe />);
  return {
    out,
    select,
    setProject(id: string) {
      projectId = id;
      view.rerender(<Probe />);
    },
  };
}

describe("useNewProject", () => {
  it("offers New project to people who can create projects and opens the dialog", () => {
    const { out } = harness({});
    expect(out.current?.action?.label()).toBe("New project");
    out.current?.action?.onSelect();
    expect(openProject).toHaveBeenCalledTimes(1);
  });

  it("offers nothing to a member", () => {
    canCreate = false;
    const { out } = harness({});
    expect(out.current?.action).toBeUndefined();
  });

  it("selects the created project and lists it until the picker is refreshed", () => {
    const h = harness({});
    h.out.current?.action?.onSelect();
    const { onCreated } = openProject.mock.calls[0][0] as { onCreated: (p: CreatedProject) => void };
    act(() => onCreated(CREATED));
    expect(h.select).toHaveBeenCalledWith("p9", null);
    h.setProject("p9");
    expect(h.out.current?.options[0]).toMatchObject({ value: "p9", label: "Launch", group: "Northwind" });
  });

  it("uses the window's opener instead of the dialog when one is given", () => {
    const open = vi.fn();
    const { out } = harness({ open });
    out.current?.action?.onSelect();
    expect(open).toHaveBeenCalledTimes(1);
    expect(openProject).not.toHaveBeenCalled();
  });
});
