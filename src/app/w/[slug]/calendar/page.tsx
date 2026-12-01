import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getCalendarSettings } from "@/server/calendar/actions";
import { calendarEnabled } from "@/server/calendar/config";
import { loadPicker } from "@/server/time-data";
import { pageAccess } from "../_manage/access";
import { CalendarSettingsScreen } from "./CalendarSettingsScreen";

export const metadata: Metadata = { title: "Google Calendar" };

// Reads the session, so the page renders per request.
export const instant = false;

/** The person's own Google Calendar connection, calendars, settings and remembered assignments. */
export default async function CalendarPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  if (!calendarEnabled()) notFound();
  const { m, db } = await pageAccess(slug, "member");
  const [settings, picker] = await Promise.all([getCalendarSettings(slug), loadPicker(db, m.workspaceId, m.memberId)]);
  if (!settings.ok) throw new Error(settings.error);
  return <CalendarSettingsScreen slug={slug} initial={settings.settings} projects={picker.projects} labels={picker.labels} />;
}
