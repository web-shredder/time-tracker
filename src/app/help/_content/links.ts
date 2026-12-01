/**
 * The guides the app links to, by the screen they are about. Kept apart from the guide text so a
 * link in the app does not load the guides. help.test.ts checks each entry against GUIDES.
 */
export const HELP_LINKS = {
  harvest: { href: "/help/move-from-harvest", title: "Move from Harvest" },
  setUp: { href: "/help/set-up", title: "Set up the time tracker" },
  team: { href: "/help/add-your-team", title: "Add your team" },
} as const;

export type HelpTopic = keyof typeof HELP_LINKS;
