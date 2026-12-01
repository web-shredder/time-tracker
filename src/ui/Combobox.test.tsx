// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Combobox, filterOptions, groupOptions, type ComboboxOption } from "./Combobox";

const OPTIONS: ComboboxOption[] = [
  { value: "p1", label: "Website redesign", group: "Acme Health" },
  { value: "p2", label: "Paid search", group: "Acme Health" },
  { value: "p3", label: "SEO retainer", group: "Northwind" },
  { value: "p4", label: "Monthly reporting", group: "Northwind" },
  { value: "p5", label: "Internal", group: "Example Agency" },
];

afterEach(cleanup);

function Harness({ onChange }: { onChange?: (v: string) => void }) {
  const [value, setValue] = useState<string | null>(null);
  return (
    <Combobox
      aria-label="Project"
      options={OPTIONS}
      value={value}
      onChange={(v) => {
        setValue(v);
        onChange?.(v);
      }}
      placeholder="Find a project"
    />
  );
}

describe("filterOptions", () => {
  it("matches a case-insensitive substring of the label", () => {
    expect(filterOptions(OPTIONS, "REDES").map((o) => o.value)).toEqual(["p1"]);
    expect(filterOptions(OPTIONS, "port").map((o) => o.value)).toEqual(["p4"]);
  });

  it("matches the group name", () => {
    expect(filterOptions(OPTIONS, "northwind").map((o) => o.value)).toEqual(["p3", "p4"]);
  });

  it("returns every option for an empty or blank query", () => {
    expect(filterOptions(OPTIONS, "")).toHaveLength(5);
    expect(filterOptions(OPTIONS, "   ")).toHaveLength(5);
  });

  it("returns nothing when no label or group contains the query", () => {
    expect(filterOptions(OPTIONS, "zzz")).toEqual([]);
  });
});

describe("groupOptions", () => {
  it("groups in first-seen order and numbers options across groups", () => {
    const sections = groupOptions(OPTIONS);
    expect(sections.map((s) => s.group)).toEqual(["Acme Health", "Northwind", "Example Agency"]);
    expect(sections.flatMap((s) => s.items.map((i) => i.index))).toEqual([0, 1, 2, 3, 4]);
  });
});

describe("Combobox", () => {
  it("filters options as the person types and shows group headings", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const input = screen.getByRole("combobox");
    await user.type(input, "re");
    const listbox = screen.getByRole("listbox");
    const labels = within(listbox).getAllByRole("option").map((o) => o.textContent);
    expect(labels).toEqual(["Website redesign", "SEO retainer", "Monthly reporting"]);
    expect(within(listbox).getByRole("group", { name: "Acme Health" })).toBeTruthy();
    expect(within(listbox).getByRole("group", { name: "Northwind" })).toBeTruthy();
    expect(input.getAttribute("aria-expanded")).toBe("true");
  });

  it("moves with arrow keys and selects with Enter", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const input = screen.getByRole("combobox");
    await user.type(input, "re");
    // First match is active; ArrowDown twice reaches the third, across a group heading.
    await user.keyboard("{ArrowDown}{ArrowDown}");
    const active = document.getElementById(input.getAttribute("aria-activedescendant")!);
    expect(active?.textContent).toBe("Monthly reporting");
    expect(active?.getAttribute("aria-selected")).toBe("true");
    await user.keyboard("{Enter}");
    expect(onChange).toHaveBeenCalledWith("p4");
    expect(input.getAttribute("aria-expanded")).toBe("false");
    expect((input as HTMLInputElement).value).toBe("Monthly reporting");
  });

  it("wraps from the first option to the last with ArrowUp", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    await user.click(screen.getByRole("combobox"));
    await user.keyboard("{ArrowUp}{Enter}");
    expect(onChange).toHaveBeenCalledWith("p5");
  });

  it("closes on Escape without changing the value", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const input = screen.getByRole("combobox");
    await user.type(input, "paid");
    await user.keyboard("{Escape}");
    expect(input.getAttribute("aria-expanded")).toBe("false");
    expect(onChange).not.toHaveBeenCalled();
    expect((input as HTMLInputElement).value).toBe("");
  });

  it("does nothing on Enter when no option matches", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    await user.type(screen.getByRole("combobox"), "zzz{Enter}");
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByText("No matches")).toBeTruthy();
  });
});
