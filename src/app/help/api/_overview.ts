import type { ApiPage } from "./_content";

// The first page of the docs: what the time tracker does and where to start. Text follows the help
// pages' wording rules (api-docs.test.tsx). Links use /docs addresses.

export const OVERVIEW: ApiPage = {
  slug: "overview",
  title: "What the time tracker does",
  description: "Track your agency's time against clients and projects, see how many retainer hours each client has used, and bill the work.",
  sections: [
    {
      id: "what-you-can-do",
      title: "What you can do",
      blocks: [
        {
          kind: "list",
          items: [
            "Log time on a week calendar, in a quick entry row or with a timer, against a client, project and task.",
            "Give each retainer its monthly hours and fee, and read reports by client, project, person and team.",
            "Record contract end dates and notice deadlines, and get reminders in the app and by email.",
            "Bring your clients, projects, people, rates and time entries over from Harvest.",
            "Turn on invoices, estimates and expenses when you want to bill from the time tracker.",
            "Read and write time, projects and clients from your own scripts or an AI agent through the [API](/docs/api).",
          ],
        },
      ],
    },
    {
      id: "where-to-start",
      title: "Where to start",
      blocks: [
        { kind: "p", text: "An owner or admin sets up the workspace before the team logs time. If your agency uses Harvest, follow [Move from Harvest](/docs/move-from-harvest) first." },
        { kind: "p", text: "Then follow [Set up the time tracker](/docs/set-up) for the settings, tasks, clients and projects, and [Add your team](/docs/add-your-team) to invite people." },
      ],
    },
  ],
};

export const GUIDES_INDEX = {
  slug: "guides",
  title: "Guides",
  description: "Follow step-by-step instructions with screenshots for each job in the time tracker.",
};
