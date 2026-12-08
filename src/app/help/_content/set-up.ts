import type { Guide } from "./types";

export const setUp: Guide = {
  slug: "set-up",
  title: "Set up the time tracker",
  description: "Set your workspace settings, tasks, clients, projects, contracts and holidays, then find each report, close a month and download your data.",
  lead: "At the end of this guide your workspace has its settings, tasks, clients, projects, contracts and holidays, and you know where to find each report.",
  before: [
    "You are an Owner or Admin of the workspace.",
    "Your clients and their websites.",
    "For each retainer: the monthly hours, the monthly fee and the month it starts.",
    "For each contract: the end date, how it renews and how many days of notice it needs.",
    "If your agency uses Harvest, follow [Move from Harvest](/help/move-from-harvest) first. You can then skip the clients and projects the import added.",
  ],
  sections: [
    {
      id: "settings",
      title: "Check the workspace settings",
      steps: [
        { do: "Open **Settings** in the left menu." },
        { do: "Check the **Workspace name**. Everyone in the workspace sees it in the top bar." },
        { do: "Choose your **Time zone**.", see: "The time tracker uses this time zone to decide which day and month each entry belongs to." },
        { do: "Choose the first day of your week in **Week starts on**." },
        {
          do: "Enter your **Billable target**: the percent of available hours your team should bill, such as 75.",
          see: "The Capacity report compares each person's billable hours with this target.",
        },
        { do: "Uncheck **Notes required** if your team does not need to write a note on each entry. A new workspace starts with it checked." },
        {
          do: "Press **Save settings**.",
          image: { src: "set-up/01-workspace-settings.webp", alt: "The Workspace section of Settings with the name, time zone, week start, billable target and Notes required filled in, and the Save settings button outlined." },
        },
      ],
    },
    {
      id: "tasks",
      title: "Check the task list",
      before: [
        "Tasks are the kinds of work people log time under, such as Content writing or Client meetings. Each new project gets the tasks for its type: client work tasks for retainer, fixed fee and hourly projects, internal tasks for internal projects, and time off tasks for time off.",
      ],
      steps: [
        {
          do: "Open **Tasks** in the left menu.",
          see: "The **Standard list** tab lists the tasks under headings such as Plan and Create.",
          image: { src: "set-up/02-tasks.webp", alt: "The Tasks screen with the Standard list tab, the first task under the Plan heading and the Add task button outlined." },
        },
        { do: "Press the pencil button on a task's row to rename it or change its description." },
        { do: "Press **Add task** to add a task your agency uses that is not on the list." },
      ],
    },
    {
      id: "clients",
      title: "Add clients",
      steps: [
        { do: "Open **Clients** in the left menu." },
        { do: "Press **New client**." },
        { do: "Enter the **Client name**." },
        {
          do: "Enter the client's website in **Website**, such as example.com.",
          see: "The time tracker shows the website's browser icon as the client's logo.",
          image: { src: "set-up/03-new-client.webp", alt: "The New client dialog with a client name and a website filled in." },
        },
        { do: "Press **Create client**." },
      ],
      after: ["Press **Create and add a project** in place of **Create client** to create the client and open the New project dialog for it."],
    },
    {
      id: "projects",
      title: "Add projects",
      steps: [
        { do: "Open **Projects** in the left menu." },
        { do: "Press **New project**." },
        { do: "Choose the client in **Client**." },
        { do: "Enter the **Project name**. If you leave it empty, the project is named after its type, such as Retainer." },
        { do: "Choose the **Type**: Retainer, Fixed fee, Hourly, Internal or Time off." },
        { do: "For a retainer, enter the **Monthly hours**." },
        { do: "For a retainer, enter the **Monthly fee**." },
        {
          do: "For a retainer, choose the **Start month**: the first month its hours and fee count.",
          image: { src: "set-up/04-new-project.webp", alt: "The New project dialog for a retainer with the client, name, type, monthly hours, monthly fee and start month filled in." },
        },
        { do: "Choose each person who works on the project in **Add person**." },
        {
          do: "Turn on **Manager** beside the person who manages the project.",
          image: { src: "set-up/05-new-project-people.webp", alt: "The People section of the New project dialog with two people listed and the Manager switch turned on for one of them." },
        },
        { do: "Press **Create project**.", see: "The project is listed on the Projects screen." },
      ],
      after: [
        "For a fixed fee or hourly project, the dialog asks for a fee, an hours budget, dates and an optional project rate in place of the monthly hours and fee. The next part shows how to fill them in.",
        "To change a retainer's hours or fee later, open the project and use the **Terms** tab. The change applies from the month you choose.",
      ],
    },
    {
      id: "budgets",
      title: "Set a project's fee and hours budget",
      before: [
        "A fixed fee or hourly project is judged against its hours budget, the way a retainer is judged against its monthly hours. The **Projects** report shows which projects are over their budget, projected to go over or past their end date.",
      ],
      steps: [
        { do: "Open **Projects** in the left menu." },
        { do: "Press **New project**." },
        { do: "Choose **Fixed fee** or **Hourly** as the **Type**." },
        { do: "Enter the **Project rate**, the hourly rate the estimate uses. Leave it empty to use each person's rate." },
        { do: "Enter the **Total fee**. On an hourly project the field is **Cap**: the most the client pays." },
        {
          do: "Press **Use 80 hours** under **Hours budget** to take the estimate from the fee, or type the hours the work was sold at.",
          see: "The hours budget is the fee divided by the rate. An estimate you use stays marked as estimated until someone types the hours.",
          image: { src: "set-up/13-project-budget.webp", alt: "The Budget, dates and rate section of the New project dialog with a total fee of 12,000, the line About 80 hours at $150 an hour (project rate) under Hours budget, and the Use 80 hours button outlined." },
        },
        { do: "Choose the **Start date**." },
        { do: "Choose the **End date**." },
        { do: "Press **Create project**.", see: "The project is listed in the **Projects** report with its hours against its budget." },
      ],
      after: [
        "To fill in the budgets of many projects in one sitting, open the **Projects** report and press **Set budgets**.",
        "To change a budget later, open the project and press **Edit budget**. The change and its note are kept in the project's budget history.",
        "Without a project rate or assigned people's rates, the estimate uses the **Standard hourly rate for estimates** in Settings.",
      ],
    },
    {
      id: "contracts",
      title: "Record contracts",
      before: ["A contract records a project's end date, how it renews and its notice period. The Renewals report and the renewal notices use these dates."],
      steps: [
        { do: "Open the project from **Projects**." },
        { do: "Open the **Contract** tab." },
        { do: "Press **Add contract**." },
        { do: "Check the **Start date**. It shows today's date until you change it." },
        { do: "Enter the **End date**." },
        { do: "Choose how the contract continues in **Renewal**: **Renews automatically**, **Renewed by agreement** or **Does not renew**." },
        { do: "For a contract that renews automatically, enter the **Renewal term** in months." },
        {
          do: "Enter the **Notice period**: the days before the end date by which notice is due.",
          see: "The dialog shows the notice deadline under the field.",
        },
        {
          do: "Choose the **Responsible person**. They receive this contract's notices, as do the workspace's Owners and Admins.",
          image: { src: "set-up/06-contract.webp", alt: "The Add contract dialog with a start date, end date, renewal, notice period and responsible person." },
        },
        { do: "Press **Add contract**." },
      ],
    },
    {
      id: "notices",
      title: "Choose when renewal notices arrive",
      steps: [
        { do: "Open **Settings** in the left menu." },
        {
          do: "Under **Notices**, uncheck each notice you do not want, such as **90 days before the notice deadline**. A new workspace has each one checked.",
          image: { src: "set-up/07-notices.webp", alt: "The Notices section of Settings with the list of notice days, such as 30 days before the notice deadline, each checked." },
        },
        { do: "Press **Save notices**.", see: "Notices appear in the bell in the top bar." },
      ],
      after: ["Note: Notices are also sent by email when the person who runs your time tracker has set up email. The Notices section shows whether email delivery is on."],
    },
    {
      id: "holidays",
      title: "Add holidays",
      before: ["The Capacity report subtracts each holiday from each person's available hours."],
      steps: [
        { do: "Open **Settings** in the left menu." },
        { do: "Under **Holidays**, choose the year." },
        {
          do: "Press the button that adds that year's United States federal holidays, such as **Add 2027 United States federal holidays**.",
          image: { src: "set-up/08-holidays.webp", alt: "The Holidays section of Settings with the year and the button that adds the federal holidays." },
        },
        { do: "Enter the **Date** of another day the agency is closed." },
        { do: "Enter its **Name**." },
        { do: "Press **Add holiday**." },
      ],
    },
    {
      id: "billing",
      title: "Enter what you billed each month",
      before: [
        "Until you enter what you billed, the reports use each retainer's monthly fee and each hourly project's hours times its rates. An amount you enter replaces that figure.",
      ],
      steps: [
        { do: "Open **Reports** in the left menu." },
        { do: "Open the **Billing** tab." },
        { do: "Click the cell for the project and the month." },
        { do: "Type the amount you billed." },
        {
          do: "Press Enter.",
          see: "The amount is saved and the cell below is selected.",
          image: { src: "set-up/09-billing.webp", alt: "The Billing screen with two retainers in rows and months in columns: gray monthly fees, and one billed amount of $5,800 in black." },
        },
      ],
      after: [
        "A gray amount is the retainer's monthly fee, shown until you enter a billed amount.",
        "You can also paste a column of amounts copied from a spreadsheet into the first cell of a column.",
      ],
    },
    {
      id: "reports",
      title: "Find the right report",
      before: ["Each tab at the top of the Reports screen is one report."],
      terms: [
        { term: "Retainers", text: "Hours used against each retainer's monthly hours this month, and which retainers are over or are projected to go over." },
        { term: "Projects", text: "Hours used to date against each fixed fee and hourly project's hours budget, and which projects are over, projected to go over or past their end date." },
        { term: "Renewals", text: "Contracts in order of their notice deadline, with overdue notices at the top." },
        { term: "Time", text: "Hours logged, billable hours and billable amount for any dates, by client, project, task or person." },
        { term: "Capacity", text: "Each person's available, logged and billable hours against the billable target, and the hours left to sell." },
        { term: "Efficiency", text: "Fees and fee per hour for each client. An Owner also sees the margin per hour." },
        { term: "Trends", text: "Hours, fees, retainers over their hours and the share of hours billed, month by month, for the agency, for each client and for each person." },
        { term: "Billing", text: "The amount billed for each project each month." },
      ],
      steps: [
        {
          do: "Open **Reports** in the left menu.",
          image: { src: "set-up/10-reports.webp", alt: "The row of report tabs: Retainers, Projects, Renewals, Time, Capacity, Efficiency, Forecast, Trends and Billing." },
        },
        { do: "Press the tab of the report you want." },
      ],
    },
    {
      id: "close-month",
      title: "Close a month",
      before: ["Close a month after you invoice it."],
      steps: [
        { do: "Open **Settings** in the left menu." },
        {
          do: "Under **Closed months**, press the lock button beside the month.",
          see: "The month shows Closed. No one can add, change or delete its entries until it is reopened.",
          image: { src: "set-up/11-close-month.webp", alt: "The Closed months section with the lock button beside the previous month outlined." },
        },
      ],
      after: ["To reopen a month, press the lock button beside it again, then press **Reopen month** in the box that opens."],
    },
    {
      id: "download",
      title: "Download your data",
      steps: [
        { do: "Open **Settings** in the left menu." },
        {
          do: "Under **Data export**, press **Download all data**.",
          see: "Your browser saves one ZIP file with one CSV file for each kind of record, such as clients, projects and time entries.",
          image: { src: "set-up/12-download.webp", alt: "The Data export section of Settings with its download link outlined." },
        },
      ],
      after: ["Note: Cost rates are in the file only when an Owner downloads it. Google Calendar data is not included."],
    },
    {
      id: "workspaces",
      title: "More than one workspace",
      before: ["A person can belong to several workspaces. Each person sets their own order, and nobody else sees it."],
      steps: [
        {
          do: "Press the workspace name at the top left, then press **Manage workspaces**.",
          see: "The Workspaces page lists each workspace you belong to, with your role in it.",
        },
        {
          do: "Drag a workspace up or down, or press **Make default** on its row.",
          see: "The workspace at the top is marked **Default**. It opens after you sign in, and the menu at the top left lists your workspaces in this order.",
        },
        { do: "To start another workspace, press **New workspace**, enter a **Workspace name** and a **Web address**, and press **Create workspace**." },
      ],
      after: ["Note: **New workspace** appears only for people this installation lets create workspaces. The person who runs the installation sets that on the Installation page."],
    },
  ],
  trouble: [
    {
      problem: "There is no **New project** button on the Projects screen.",
      fix: "Your role is Member. Ask an Owner or Admin to make you a Manager on the Team screen.",
    },
    {
      problem: "An entry cannot be saved, and the message says **This month is closed.**",
      fix: "An Owner or Admin reopens the month under **Closed months** in Settings.",
    },
    {
      problem: "A retainer is missing from the Retainers report.",
      fix: "The report lists a retainer from the month its terms start. Open the project's **Terms** tab and check the start month.",
    },
    {
      problem: "A client shows a letter in place of a logo.",
      fix: "The client has no website, or the website has no icon. On the Clients screen, open **Edit** from the three dots on the client's row to add the website or upload a logo.",
    },
  ],
};
