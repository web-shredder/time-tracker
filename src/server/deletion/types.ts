// Shapes returned by the deletion functions of migration 0040.

export type WorkspaceDeletionSummary = {
  people: number;
  people_all: number;
  clients: number;
  projects: number;
  entries: number;
  minutes: number;
  first_entry: string | null;
  last_entry: string | null;
  logos: number;
  recent_sign_in: boolean;
};

export type RemovalSummary = {
  name: string;
  role: "owner" | "admin" | "manager" | "member";
  self: boolean;
  entries: number;
  minutes: number;
  /** First days of the closed months that hold their entries. */
  closed_months: string[];
  last_owner: boolean;
  pending: boolean;
};

export type AccountWorkspace = {
  workspace_id: string;
  name: string;
  slug: string;
  role: "owner" | "admin" | "manager" | "member";
  member_id: string;
  others: number;
  entries: number;
  minutes: number;
  pending: boolean;
  action: "delete_workspace" | "blocked" | "remove";
};

export type AccountPlan = { workspaces: AccountWorkspace[]; due_at: string | null; recent_sign_in: boolean };

/** The grace period the database uses (app.deletion_grace). */
export const GRACE_DAYS = 7;
