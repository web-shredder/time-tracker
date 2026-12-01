// The invitation email's words. Plain and literal. The subject carries no text the inviter chose;
// the workspace and inviter names sit on their own labeled lines in the body, cleaned of links,
// email addresses, phone numbers and control characters and cut to 80 characters, with a fixed
// line saying who entered them. No images. No "server-only" import, so tests run it.

import { plainHtml } from "@/server/email/send";

export type InvitationInput = {
  inviterName: string;
  /** The inviting person's sign-in address, or null when unknown. */
  inviterEmail: string | null;
  workspaceName: string;
  productName: string;
  /** The invited address. */
  email: string;
  /** Absolute sign-in link that opens the workspace afterwards. */
  link: string;
};

export const NAME_MAX = 80;

/**
 * A name typed by the inviter, safe to show in an email: control characters removed, web
 * addresses, email addresses and phone numbers taken out, spaces collapsed, at most 80 characters.
 */
export function cleanEmailName(raw: string): string {
  let s = String(raw ?? "")
    .replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁠-⁤﻿]/g, " ")
    .replace(/[^\s@]+@[^\s@]+/g, " ")
    .replace(/\b(?:https?|ftp):\/\/\S+/gi, " ")
    .replace(/\bwww\.\S+/gi, " ")
    .replace(/\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:[a-z]{2,24})(?:\/\S*)?\b/gi, " ")
    .replace(/\+?\d[\d\s().-]{5,}\d/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (s.length > NAME_MAX) s = `${s.slice(0, NAME_MAX - 3).trimEnd()}...`;
  return s;
}

/** The sign-in link for a workspace: origin + /sign-in?next=/w/<slug>/time. */
export function invitationLink(origin: string, slug: string): string {
  return `${origin.replace(/\/+$/, "")}/sign-in?next=${encodeURIComponent(`/w/${slug}/time`)}`;
}

export function invitationEmail(i: InvitationInput): { subject: string; text: string; html: string } {
  const workspace = cleanEmailName(i.workspaceName) || "(no name)";
  const inviter = cleanEmailName(i.inviterName) || "(no name)";
  const by = i.inviterEmail ? `${inviter} (${i.inviterEmail})` : inviter;
  const subject = `You are invited to a workspace on ${i.productName}`;
  const head = [
    `You are invited to a workspace on ${i.productName}.`,
    `Workspace: ${workspace}`,
    `Invited by: ${by}`,
    "These names were entered by the person who invited you.",
    `To join, sign in with Google using this email address, ${i.email}.`,
  ];
  const tail = "If you do not know the person who invited you, you can ignore this email.";
  const text = [...head, "", `Sign in: ${i.link}`, "", tail, ""].join("\n");
  const html = plainHtml(head, { href: i.link, label: `Sign in to ${i.productName}` }, [tail]);
  return { subject, text, html };
}
