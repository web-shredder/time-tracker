"use client";

// New project and New client from anywhere in the workspace: the Projects and Clients screens,
// the project picker in the entry dialog and quick entry row, and the command menu all open the
// same two dialogs through this provider. After a save the person stays on the screen they were
// on; a toast links to the new record, and the caller's onCreated runs (the entry dialog selects
// the new project).

import { useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from "react";
import type { Role } from "@/lib/session";
import { projectDialogData, type ProjectDialogData } from "@/server/projects";
import { useToast } from "@/ui/Toast";
import { NewClientDialog } from "./NewClientDialog";
import { NewProjectDialog } from "./NewProjectDialog";

export type CreatedProject = { id: string; name: string; clientId: string; clientName: string; clientLogoUrl: string | null };
export type CreatedClient = { id: string; name: string };

export type ProjectDialogOptions = {
  clientId?: string;
  /** A client name to create, such as the query typed in the command menu. */
  newClientName?: string;
  /** A project name to start with. */
  name?: string;
  onCreated?: (project: CreatedProject) => void;
};

export type ClientDialogOptions = { name?: string; onCreated?: (client: CreatedClient) => void };

type CreateApi = {
  canCreate: boolean;
  openProject: (options?: ProjectDialogOptions) => void;
  openClient: (options?: ClientDialogOptions) => void;
  /** Starts loading the dialog's lists, so the dialog opens with them. */
  preload: () => void;
};

const CreateContext = createContext<CreateApi | null>(null);

export function useCreate(): CreateApi | null {
  return useContext(CreateContext);
}

export function CreateProvider({ slug, role, children }: { slug: string; role: Role; children: ReactNode }) {
  const router = useRouter();
  const toast = useToast();
  const canCreate = role !== "member";
  const [data, setData] = useState<ProjectDialogData | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const loading = useRef<Promise<void> | null>(null);
  const [project, setProject] = useState<(ProjectDialogOptions & { key: number }) | null>(null);
  const [client, setClient] = useState<(ClientDialogOptions & { key: number }) | null>(null);

  const load = useCallback(() => {
    if (!canCreate) return Promise.resolve();
    if (!loading.current) {
      loading.current = projectDialogData(slug)
        .then((r) => {
          if (r.ok) {
            setData(r.data);
            setLoadError(null);
          } else setLoadError(r.error);
        })
        .catch(() => setLoadError("Could not reach the server. Try again."))
        .finally(() => {
          // Each open after a save reads the lists again, so a new client is listed.
          setTimeout(() => (loading.current = null), 0);
        });
    }
    return loading.current;
  }, [slug, canCreate]);

  const openProject = useCallback(
    (options: ProjectDialogOptions = {}) => {
      if (!canCreate) return;
      void load();
      setClient(null);
      setProject({ ...options, key: Date.now() });
    },
    [canCreate, load],
  );

  const openClient = useCallback(
    (options: ClientDialogOptions = {}) => {
      if (!canCreate) return;
      setProject(null);
      setClient({ ...options, key: Date.now() });
    },
    [canCreate],
  );

  const api = useMemo<CreateApi>(() => ({ canCreate, openProject, openClient, preload: () => void load() }), [canCreate, openProject, openClient, load]);

  return (
    <CreateContext.Provider value={api}>
      {children}
      {project ? (
        <NewProjectDialog
          key={project.key}
          slug={slug}
          data={data}
          loadError={loadError}
          options={project}
          onClose={() => setProject(null)}
          onCreated={(created) => {
            setProject(null);
            setData(null);
            project.onCreated?.(created);
            toast.show({
              message: `Created ${created.clientName} / ${created.name}.`,
              action: { label: "Open", onClick: () => router.push(`/w/${slug}/projects/${created.id}`) },
              duration: 8000,
            });
            router.refresh();
          }}
        />
      ) : null}
      {client ? (
        <NewClientDialog
          key={client.key}
          slug={slug}
          initialName={client.name ?? ""}
          onClose={() => setClient(null)}
          onCreated={(created, addProject) => {
            setClient(null);
            setData(null);
            client.onCreated?.(created);
            router.refresh();
            if (addProject) {
              openProject({ clientId: created.id });
              return;
            }
            toast.show({
              message: `Created ${created.name}.`,
              action: { label: "Open", onClick: () => router.push(`/w/${slug}/projects?client=${created.id}`) },
              duration: 8000,
            });
          }}
        />
      ) : null}
    </CreateContext.Provider>
  );
}
