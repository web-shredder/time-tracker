import type { PickerProject } from "@/server/time-types";
import type { ComboboxOption } from "@/ui/Combobox";
import { Logo } from "@/ui/Logo";

/**
 * Project picker options grouped by client, each with the client's logo before the name. A child
 * client's heading reads "Child, under Parent".
 */
export function projectOptions(projects: PickerProject[]): ComboboxOption[] {
  return projects.map((p) => ({
    value: p.id,
    label: p.name,
    group: p.clientGroupName ?? p.clientName,
    leading: <Logo name={p.clientName || p.name} src={p.clientLogoUrl} size={16} />,
  }));
}
