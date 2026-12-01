import type { Metadata } from "next";
import { weekOf, todayIn } from "@/domain/week";
import { isIsoDate } from "@/domain/zoned";
import { requireMember } from "@/lib/session";
import { createServerSupabase } from "@/lib/supabase/server";
import { loadEntries, loadPeople, loadPicker, loadWorkspace } from "@/server/time-data";
import { TimeScreen, type View } from "./TimeScreen";

export const metadata: Metadata = { title: "Time" };

// Reads the session, the workspace slug and the query string, so the page renders per request.
export const instant = false;

export default async function TimePage({ params, searchParams }: PageProps<"/w/[slug]/time">) {
  const { slug } = await params;
  const query = await searchParams;
  const membership = await requireMember(slug);
  const supabase = await createServerSupabase();
  const workspace = await loadWorkspace(supabase, membership.workspaceId);

  const today = todayIn(workspace.timezone);
  const weekParam = typeof query.week === "string" ? query.week : "";
  const date = isIsoDate(weekParam) ? weekParam : today;
  const view: View | null = query.view === "day" || query.view === "week" ? query.view : null;

  const people = await loadPeople(supabase, workspace.id);
  const canPickPerson = membership.role !== "member";
  const personParam = typeof query.person === "string" ? query.person : "";
  const personId =
    canPickPerson && people.some((p) => p.id === personParam) ? personParam : membership.memberId;

  const days = weekOf(date, workspace.weekStartsOn);
  const [entries, picker] = await Promise.all([
    loadEntries(supabase, workspace, personId, days[0], days[6]),
    loadPicker(supabase, workspace.id, personId),
  ]);

  const visiblePeople = canPickPerson ? people : people.filter((p) => p.id === membership.memberId);

  return (
    <TimeScreen
      slug={slug}
      timezone={workspace.timezone}
      weekStartsOn={workspace.weekStartsOn}
      notesRequired={workspace.notesRequired}
      today={today}
      viewerId={membership.memberId}
      people={visiblePeople}
      canPickPerson={canPickPerson}
      initial={{ date, view, personId, entries, picker }}
    />
  );
}
