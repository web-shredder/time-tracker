"use client";

import { useEffect, useState } from "react";
import type { PickerProject } from "@/server/time-types";
import type { ComboboxOption } from "@/ui/Combobox";
import { Logo } from "@/ui/Logo";
import { useCreate, type CreatedProject } from "../_create/CreateProvider";
import { projectOptions } from "../time/projectOptions";
import { taskForProject } from "../time/TaskPicker";

/**
 * The timer pickers' "New project" item, for owner, admin and manager (the create provider's
 * canCreate). After the dialog creates the project it is selected, and once the refreshed picker
 * lists it, its first task is chosen.
 */
export function useNewProject({
  projects,
  projectId,
  taskId,
  select,
  open,
}: {
  projects: PickerProject[];
  projectId: string | null;
  taskId: string | null;
  /** Selects a project and task in the picker's form. */
  select: (projectId: string, taskId: string | null) => void;
  /** Replaces opening the dialog here, such as asking the tracker tab to open it. */
  open?: (onCreated: (p: CreatedProject) => void) => void;
}) {
  const create = useCreate();
  const [created, setCreated] = useState<CreatedProject | null>(null);
  const onCreated = (p: CreatedProject) => {
    setCreated(p);
    select(p.id, null);
  };
  const project = projects.find((p) => p.id === projectId) ?? null;

  // The refreshed picker lists the new project: choose its first task once.
  useEffect(() => {
    if (!created || !project || project.id !== created.id || taskId) return;
    select(project.id, taskForProject(project, null));
  }, [created, project, taskId, select]);

  const canCreate = open !== undefined || Boolean(create?.canCreate);
  const action = canCreate
    ? {
        label: () => "New project",
        onSelect: () => (open ? open(onCreated) : create!.openProject({ onCreated })),
      }
    : undefined;

  // Until the refreshed picker lists it, show the new project as the selected option.
  const options: ComboboxOption[] = projectOptions(projects);
  if (created && projectId === created.id && !project) {
    options.unshift({
      value: created.id,
      label: created.name,
      group: created.clientName,
      leading: <Logo name={created.clientName} src={created.clientLogoUrl} size={16} />,
    });
  }
  return { action, options };
}
