import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { getSession } from "@/lib/session";
import { createServerSupabase } from "@/lib/supabase/server";
import { loadPicker, loadWorkspace } from "@/server/time-data";
import { getTimer } from "@/server/timer";
import { ToastProvider } from "@/ui/Toast";
import { TimerProvider } from "../../w/[slug]/timer/Timer";
import { StandaloneTimerWindow } from "./StandaloneTimerWindow";

// The timer window as its own page, for browsers without Document Picture-in-Picture (Safari).
// The workspace tab opens it in a small window. Reads the session, so it renders per request.
export const instant = false;

export const metadata: Metadata = { title: "Timer" };

export default async function TimerWindowPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const session = await getSession();
  if (!session) redirect(`/sign-in?next=${encodeURIComponent(`/timer-window/${slug}`)}`);
  const membership = session.memberships.find((m) => m.slug === slug);
  if (!membership) notFound();

  const supabase = await createServerSupabase();
  const [workspace, picker, timer] = await Promise.all([
    loadWorkspace(supabase, membership.workspaceId),
    loadPicker(supabase, membership.workspaceId, membership.memberId),
    getTimer(slug),
  ]);

  return (
    <ToastProvider>
      <TimerProvider
        slug={slug}
        initial={timer.ok ? { timer: timer.timer, serverNow: timer.serverNow } : null}
        projects={picker.projects}
        notesRequired={workspace.notesRequired}
      >
        <StandaloneTimerWindow slug={slug} timezone={workspace.timezone} canCreateProjects={membership.role !== "member"} />
      </TimerProvider>
    </ToastProvider>
  );
}
