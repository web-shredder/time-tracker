import type { Metadata } from "next";
import { getSession, requireMember } from "@/lib/session";
import { createServerSupabase } from "@/lib/supabase/server";
import { loadPicker, loadWorkspace } from "@/server/time-data";
import { getTimer } from "@/server/timer";
import { loadInbox } from "@/server/notices/inbox";
import { ToastProvider } from "@/ui/Toast";
import { TablePrefsProvider, type InitialPrefs } from "@/ui/columns/TablePrefs";
import { cleanWidths } from "@/domain/table-widths";
import { TimerProvider } from "./timer/Timer";
import { AssistantProvider } from "./assistant/AssistantProvider";
import { WorkspaceFrame } from "./WorkspaceFrame";
import { calendarEnabled } from "@/server/calendar/config";
import { DeletionBanner } from "./_deletion/DeletionBanner";
import { installAdminEmails } from "@/server/install/admins";

// Reads the session and the workspace slug, so the workspace frame renders per request and an
// unknown workspace answers with a real 404.
export const instant = false;

/** The browser tab shows the workspace logo when it has one, otherwise the app icon (src/brand/config.ts). */
export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const session = await getSession();
  const logo = session?.memberships.find((m) => m.slug === slug)?.logoUrl;
  return logo ? { icons: { icon: [{ url: logo }] } } : {};
}

export default async function WorkspaceLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const membership = await requireMember(slug);
  const session = await getSession();

  const supabase = await createServerSupabase();
  const [{ data: me }, workspace, picker, timer, { data: latest }, inbox, { data: tablePrefs }, { data: prefs }] = await Promise.all([
    supabase
      .from("members")
      .select("name, tracks_time, workspace:workspaces(reminder_enabled, reminder_weekday, reminder_hour)")
      .eq("id", membership.memberId)
      .maybeSingle(),
    loadWorkspace(supabase, membership.workspaceId),
    loadPicker(supabase, membership.workspaceId, membership.memberId),
    getTimer(slug),
    supabase
      .from("time_entries")
      .select("project_id")
      .eq("workspace_id", membership.workspaceId)
      .eq("member_id", membership.memberId)
      .order("entry_date", { ascending: false })
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
    loadInbox(supabase, membership.workspaceId, membership.memberId, membership.role),
    supabase.from("member_table_prefs").select("table_key, widths, updated_at").eq("member_id", membership.memberId),
    supabase.from("member_prefs").select("timer_window_auto, reminder_off").eq("member_id", membership.memberId).maybeSingle(),
  ]);
  // The person's column widths, rendered into the first HTML so no table shows its default widths first.
  const initialPrefs: InitialPrefs = {};
  for (const row of tablePrefs ?? []) {
    const widths = cleanWidths(row.widths);
    if (widths) initialPrefs[row.table_key as string] = { widths, updatedAt: row.updated_at as string };
  }
  const email = session?.email ?? "";

  // A scheduled deletion (migration 0040): a banner on every screen, with who scheduled it.
  const { data: deletion } = await supabase
    .from("workspaces")
    .select("deletion_due_at, deletion_requested_by")
    .eq("id", membership.workspaceId)
    .maybeSingle();
  let banner: React.ReactNode = null;
  if (deletion?.deletion_due_at) {
    const { data: by } = deletion.deletion_requested_by
      ? await supabase.from("members").select("name").eq("id", deletion.deletion_requested_by).maybeSingle()
      : { data: null };
    banner = (
      <DeletionBanner
        slug={slug}
        dueAt={deletion.deletion_due_at as string}
        requestedBy={(by?.name as string | undefined) || "An owner"}
        isOwner={membership.role === "owner"}
      />
    );
  }

  // The person's most recent project, named so the assistant can resolve it: the project name
  // alone when only one project the person can log to has it, otherwise with the client.
  const recent = picker.projects.find((p) => p.id === latest?.project_id) ?? null;
  const recentProject = recent
    ? picker.projects.filter((p) => p.name === recent.name).length > 1
      ? `${recent.clientName} ${recent.name}`
      : recent.name
    : null;

  return (
    <ToastProvider>
      <TablePrefsProvider slug={slug} memberId={membership.memberId} initial={initialPrefs}>
      <TimerProvider
        slug={slug}
        initial={timer.ok ? { timer: timer.timer, serverNow: timer.serverNow } : null}
        projects={picker.projects}
        notesRequired={workspace.notesRequired}
      >
        <AssistantProvider
          setup={{
            slug,
            userId: session?.userId ?? "",
            memberId: membership.memberId,
            role: membership.role,
            timezone: workspace.timezone,
            weekStartsOn: workspace.weekStartsOn,
            notesRequired: workspace.notesRequired,
            projects: picker.projects,
            labels: picker.labels,
            recentProject,
          }}
        >
          <WorkspaceFrame
            workspace={{ name: membership.name, slug: membership.slug, logoUrl: membership.logoUrl }}
            workspaces={(session?.memberships ?? []).map((m) => ({ name: m.name, slug: m.slug, logoUrl: m.logoUrl }))}
            user={{ name: me?.name || email, email, avatarUrl: membership.avatarUrl }}
            role={membership.role}
            inbox={inbox}
            timezone={workspace.timezone}
            timerWindowAuto={prefs?.timer_window_auto === true}
            reminder={reminderFor(me, prefs?.reminder_off === true)}
            calendarEnabled={calendarEnabled()}
            banner={banner}
            memberId={membership.memberId}
            installAdmin={installAdminEmails().includes(email.toLowerCase())}
          >
            {children}
          </WorkspaceFrame>
        </AssistantProvider>
      </TimerProvider>
      </TablePrefsProvider>
    </ToastProvider>
  );
}

const DAYS = ["Sundays", "Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays"];

/** The account menu's timesheet reminder switch: shown when the workspace sends reminders and the person tracks time. */
function reminderFor(
  me: { tracks_time?: boolean; workspace?: unknown } | null,
  off: boolean,
): { on: boolean; when: string } | null {
  const ws = (Array.isArray(me?.workspace) ? me?.workspace[0] : me?.workspace) as { reminder_enabled?: boolean; reminder_weekday?: number; reminder_hour?: number } | undefined;
  if (!ws?.reminder_enabled || me?.tracks_time === false) return null;
  const h = Number(ws.reminder_hour ?? 15);
  const time = `${h % 12 === 0 ? 12 : h % 12}:00 ${h < 12 ? "AM" : "PM"}`;
  return { on: !off, when: `${DAYS[Number(ws.reminder_weekday ?? 5)] ?? "Fridays"} at ${time}` };
}
