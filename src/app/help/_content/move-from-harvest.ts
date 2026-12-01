import type { Guide } from "./types";

export const moveFromHarvest: Guide = {
  slug: "move-from-harvest",
  title: "Move from Harvest",
  description: "Bring your clients, projects, tasks, people, rates and time entries over from Harvest, match the tasks to the standard list, and add what Harvest does not have.",
  lead: "At the end of this guide your Harvest clients, projects, people and time entries are in the time tracker, with their tasks matched to the standard task list.",
  before: [
    "You are the Owner of the workspace. Only an Owner sees the Import section in Settings.",
    "You have a Harvest login with the Administrator role. Harvest shows other people's time and rates to administrators only.",
    "Each retainer's monthly fee and each contract's end date, to enter after the import.",
  ],
  sections: [
    {
      id: "what-comes-over",
      title: "What the import brings over",
      columns: [
        {
          title: "Brought over",
          items: [
            "Clients",
            "Projects, as retainer, fixed fee, hourly, internal or time off. A project with a monthly budget in Harvest becomes a retainer, with that budget as its monthly hours or monthly fee.",
            "Tasks",
            "People, with their weekly capacity, billable rate and cost rate",
            "Project rates and each person's rate on a project",
            "Time entries, with their notes, billable setting and rates",
            "Archived clients and projects, if you choose to import them",
          ],
        },
        {
          title: "Not brought over",
          items: [
            "Monthly retainer fees for retainers budgeted in hours. Harvest does not store a fee for them, so you enter it after the import.",
            "Contract dates, renewal and notice periods",
            "Client websites, which the time tracker uses for logos",
            "Roles. Each person the import adds is a Member.",
            "Expenses, invoices and estimates",
            "Timers still running, and entries of zero hours",
          ],
        },
      ],
    },
    {
      id: "token",
      title: "Get a personal access token from Harvest",
      steps: [
        { do: "Sign in to Harvest with your administrator login." },
        { do: "Open the Harvest Developers page at id.getharvest.com/developers." },
        { do: "Press **Create new personal access token**." },
        { do: "Enter a name for the token, such as Time tracker import." },
        {
          do: "Press **Create personal access token**.",
          see: "Harvest shows the token and your account ID.",
        },
        { do: "Leave this Harvest page open. You copy the token and the account ID from it in the next part." },
      ],
    },
    {
      id: "connect",
      title: "Connect to Harvest",
      steps: [
        { do: "Open **Settings** in the time tracker." },
        {
          do: "Under **Import**, press **Import from Harvest**.",
          image: { src: "move-from-harvest/01-settings-import.webp", alt: "The Import section of Settings with the Import from Harvest link outlined." },
        },
        { do: "Paste the account ID from Harvest into **Account ID**." },
        { do: "Paste the token from Harvest into **Personal access token**." },
        {
          do: "Press **Check connection**.",
          see: "The page shows your Harvest company name and the name of the person who created the token.",
          image: { src: "move-from-harvest/02-connect.webp", alt: "Step 1, Connect to Harvest, with the account ID and token filled in and the Check connection button outlined." },
        },
      ],
      after: ["Note: The time tracker does not save the token. If you reload the page, paste the token again."],
    },
    {
      id: "preview",
      title: "Check what will be imported",
      steps: [
        { do: "Under **Archived clients and projects**, choose **Import them** or **Leave them out**." },
        { do: "To import only recent history, enter the first date to import in **Earliest date**. Leave it empty to import your whole history." },
        {
          do: "Under **People from Harvest**, choose **Add as invited members** or **Add as archived placeholders**.",
          see: "Invited members sign in with Google using the email address Harvest has. Archived placeholders keep their time entries and cannot sign in.",
        },
        {
          do: "Press **Preview import**.",
          see: "The preview lists the clients, projects, tasks, people, time entries and hours for each year that it found in Harvest. The preview does not save anything.",
          image: { src: "move-from-harvest/03-preview.webp", alt: "The preview with counts of clients, projects by type, tasks, people and time entries, and hours per year." },
        },
        { do: "Read the **Before you import** list under the preview. It names the entries the import leaves out or changes." },
      ],
    },
    {
      id: "import",
      title: "Import",
      steps: [
        {
          do: "Press **Start import**.",
          see: "The page shows the import's progress, then a table of the hours in Harvest and the imported hours for each year.",
          image: { src: "move-from-harvest/04-compare.webp", alt: "The finished import: a table of Harvest hours and imported hours for each year, with the reason for each difference." },
        },
      ],
      after: [
        "A difference marked **Rounding to whole minutes** comes from Harvest storing hours to two decimal places, while the time tracker stores whole minutes. The **Not imported** list under the table names each entry the import left out and why.",
        "Note: If any part of the import fails, the time tracker saves nothing. If you reload the page during the import, the import keeps running.",
      ],
    },
    {
      id: "tasks",
      title: "Match Harvest tasks to the standard task list",
      before: [
        "Each Harvest task moves to one task on the time tracker's standard list, so the reports group the same work under the same task. The time tracker suggests a match for each Harvest task.",
      ],
      steps: [
        { do: "If the page shows **Which list fits your agency?**, choose the list closest to your agency's work." },
        { do: "If you chose a different list from the one marked current, press **Use this list**." },
        {
          do: "Read the suggested task under **Moves to** for each Harvest task.",
          image: { src: "move-from-harvest/05-map-tasks.webp", alt: "The task mapping table: each Harvest task with its entries and hours, and the standard task it moves to, with the reason for the suggestion." },
        },
        { do: "Where a suggestion is wrong, choose another task in **Moves to**." },
        {
          do: "Press **Apply task mapping**.",
          see: "Your time entries now use the standard tasks, with the same hours, billable settings and rates.",
          image: { src: "move-from-harvest/06-mapping-applied.webp", alt: "The message that the task mapping was applied, with the Undo task mapping and Keep this mapping buttons." },
        },
        { do: "Press **Keep this mapping** when the matches are right." },
      ],
      after: [
        "Until you press **Keep this mapping**, **Undo task mapping** puts the entries back on their Harvest tasks.",
        "You can skip this part and match the tasks later from the import page in Settings.",
      ],
    },
    {
      id: "after",
      title: "Add what Harvest does not have",
      before: ["A retainer that Harvest budgets in hours arrives with its monthly hours and no monthly fee."],
      steps: [
        {
          do: "Read the **Next steps** section at the end of the import page. It counts the people who have not signed in, the retainers with no monthly fee and the clients with no website.",
          image: { src: "move-from-harvest/07-next-steps.webp", alt: "The Next steps section: invite people, enter retainer fees and contract dates, add client websites and review roles, each with a link." },
        },
        {
          do: "Press **Open Retainer terms**.",
          see: "A table of your active retainers with their monthly hours, monthly fee and start month.",
        },
        { do: "In **Retainers shown**, choose **Without a monthly fee**." },
        { do: "Type each retainer's fee in its **Monthly fee** field, then press Tab or Enter. The fee saves when you leave the field." },
      ],
      after: [
        "To open the table later, go to **Reports**, then **Retainers**, and press **Retainer terms**.",
        "To add contract end dates, follow Record contracts in [Set up the time tracker](/help/set-up).",
        "To invite the people the import added, follow [Add your team](/help/add-your-team).",
      ],
    },
  ],
  trouble: [
    {
      problem: "After **Check connection**, the page says Harvest shows other people, rates and everyone's time only to administrators.",
      fix: "The token belongs to a Harvest login that is not an administrator, so the import does not run. Ask a Harvest administrator to create the token, or sign in to Harvest as one and create it.",
    },
    {
      problem: "There is no Import section in Settings.",
      fix: "Your role is not Owner. Ask the workspace's Owner to run the import.",
    },
    {
      problem: "The page asks for the token again after a reload.",
      fix: "The time tracker does not save the token. Paste it again from the Harvest Developers page.",
    },
    {
      problem: "**Start import** is grayed out, and the page says the account is too large.",
      fix: "Enter a later **Earliest date** and press **Preview again**, or ask the person who runs your time tracker to import the account for you.",
    },
  ],
};
