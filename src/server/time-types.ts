/** Shapes shared by the Time screen's server code and its client components. */

export type Result<T extends object = object> = ({ ok: true } & T) | { ok: false; error: string };

/** One time entry as the calendar draws it. Times are minutes after midnight in the workspace zone. */
export type Entry = {
  id: string;
  memberId: string;
  projectId: string;
  taskId: string;
  entryDate: string;
  minutes: number;
  note: string;
  /** null for an entry without start and end times. */
  start: number | null;
  end: number | null;
  /** The Google Calendar event the entry was logged from, with the event's times then. */
  calendar?: EntryCalendarLink | null;
  /** The Asana task the entry is attached to: its gid and the name stored when it was chosen. */
  asana?: { gid: string; name: string } | null;
  /** The entry's billable flag. */
  billable?: boolean;
};

export type EntryCalendarLink = {
  calendarId: string;
  eventId: string;
  /** ISO instants of the event when it was logged, or when the person last kept the entry as it is. */
  startsAt: string | null;
  endsAt: string | null;
};

export type SaveEntryInput = {
  id?: string;
  memberId: string;
  projectId: string;
  taskId: string;
  entryDate: string;
  minutes: number;
  note: string;
  /** ISO instants. Both or neither. */
  startsAt?: string;
  endsAt?: string;
  /** An Asana task gid from the picker; null or "" removes it; undefined keeps what is stored. */
  asanaTaskGid?: string | null;
  /** An explicit billable flag; kept only for an owner, an admin or the project's manager (migration 0048). Undefined follows the task. */
  billable?: boolean;
};

export type PickerTask = {
  id: string;
  name: string;
  /** One sentence: what belongs in the task, then the task it is most often confused with. */
  description?: string | null;
  /** The picker group, such as Plan or Internal. */
  group?: string | null;
  sortOrder?: number | null;
  /** The group's position on the Tasks screen, for the picker's group order. */
  groupOrder?: number | null;
  /** The task's group is hidden on this project; it is listed under Recent only. */
  recentOnly?: boolean;
  /** The billable flag an entry on this task gets by default. */
  billable?: boolean;
};

/** A project the person may log to, with its allowed tasks. */
export type PickerProject = {
  id: string;
  name: string;
  clientName: string;
  /** "Child, under Parent" for a child client, where a picker groups projects by client. */
  clientGroupName?: string;
  /** Project color, 1 to 10, from the project id (see assignProjectColors). */
  color: number;
  tasks: PickerTask[];
  /** Public URL of the client's logo, or null. */
  clientLogoUrl?: string | null;
  /** retainer, fixed_fee, hourly, internal or time_off. */
  type?: string;
  /** The person's most used tasks on the project in the last 30 days, most first (at most 3). */
  recentTaskIds?: string[];
  /** The task of the person's latest entry on the project. */
  lastTaskId?: string | null;
  /** The viewer may set an entry's billable flag on this project: owner, admin, or the project's manager. */
  canSetBillable?: boolean;
};

/** Names for drawing entries, including projects and tasks the person can no longer log to. */
export type Labels = {
  projects: Record<string, { name: string; clientName: string; color: number; clientLogoUrl?: string | null }>;
  tasks: Record<string, string>;
  /** Task descriptions by task id, for tooltips on entries. */
  taskDescriptions?: Record<string, string>;
};

export type Person = {
  id: string;
  name: string;
  email: string;
  weeklyCapacityMinutes: number;
  /** The person's profile photo URL, or null. */
  avatarUrl?: string | null;
};
