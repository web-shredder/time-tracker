import type { Guide } from "./types";

export const addYourTeam: Guide = {
  slug: "add-your-team",
  title: "Add your team",
  description: "Invite people, choose their roles, set their hours and rates, put them on projects, and show a new person how to log time.",
  lead: "At the end of this guide your team can sign in, and each person can log time to their projects.",
  before: [
    "You are an Owner or Admin of the workspace.",
    "The email address each person uses to sign in to Google.",
    "Each person's weekly hours and billable rate.",
    "The projects each person works on.",
  ],
  sections: [
    {
      id: "roles",
      title: "Roles",
      before: ["Each person has one role. You choose it when you invite them and can change it later."],
      terms: [
        { term: "Owner", text: "Sees and changes each setting and record. Only an Owner sees cost rates, imports from Harvest and deletes the workspace." },
        { term: "Admin", text: "Sees and changes settings, people, billable rates, clients, projects, contracts and everyone's time. Does not see cost rates." },
        { term: "Manager", text: "Sees the projects they manage, with those projects' billable rates and fees, and changes the time and contracts on them. Creates new projects." },
        { term: "Member", text: "Logs their own time to the projects they are on. Sees no rates or fees." },
      ],
    },
    {
      id: "invite",
      title: "Invite people by email",
      steps: [
        {
          do: "Open **Team** in the left menu.",
        },
        {
          do: "Press **Invite person**.",
          image: { src: "add-your-team/01-invite-person.webp", alt: "The Team screen with the Invite person button outlined at the top right." },
        },
        {
          do: "Enter the email address the person uses to sign in to Google in **Email**.",
        },
        {
          do: "Enter their name in **Name**.",
        },
        {
          do: "Choose their **Role**.",
          image: { src: "add-your-team/02-invite-dialog.webp", alt: "The Invite person dialog with an email address, a name and the role Member filled in." },
        },
        {
          do: "Press **Invite person**.",
          see: "The person is listed with Invited, or with Invitation sent and the date, beside their name.",
          image: { src: "add-your-team/03-invited.webp", alt: "The People list with new people marked Invitation sent and the date." },
        },
        {
          do: "If the screen shows **Send them this link**, press **Copy** and send the link to the person, with a note to sign in with Google using the address you entered.",
        },
      ],
      after: [
        "Note: If your time tracker is set up to send email, it emails the invitation with the link, and the person's row shows the date it was sent. If it is not, the screen shows the link for you to send.",
        "The person joins the first time they sign in with that address. To send the email again, or to copy the link later, point at the person's row on the Team screen and press **Send again** or **Copy invitation link**.",
      ],
    },
    {
      id: "domain",
      title: "Let people at your email domain join",
      before: [
        "With this setting, anyone who signs in with a Google account at your company's email domain joins the workspace without an invitation. They join as Member.",
      ],
      steps: [
        {
          do: "Open **Settings** in the left menu.",
        },
        {
          do: "Under **Automatic joining**, press the button that starts with **Let people at**. It names the domain of your own email address, such as example.com.",
          see: "The domain is listed under Automatic joining.",
          image: { src: "add-your-team/04-automatic-joining.webp", alt: "The Automatic joining section with the button that adds the domain of your email address outlined." },
        },
      ],
      after: [
        "Note: Public email domains such as gmail.com cannot be added. To stop automatic joining, press the X beside the domain.",
        "To change the role of someone who joined this way, open **Edit** from the three dots on their row on the Team screen and choose a **Role**.",
      ],
    },
    {
      id: "hours-and-rates",
      title: "Set weekly hours and rates",
      steps: [
        {
          do: "On **Team**, press the three dots at the end of the person's row.",
          image: { src: "add-your-team/05-row-menu.webp", alt: "A person's row on the Team screen with its menu open, showing Show entries, Edit and Rates." },
        },
        {
          do: "Press **Edit**.",
        },
        {
          do: "Enter the hours they work in a week in **Hours a week**.",
          image: { src: "add-your-team/06-edit-person.webp", alt: "The Edit dialog for a person with the Role and Hours a week fields." },
        },
        {
          do: "Press **Save**.",
        },
        {
          do: "Press the three dots on the same row again.",
        },
        {
          do: "Press **Rates**.",
        },
        {
          do: "Enter their billable rate in **Amount per hour**.",
          image: { src: "add-your-team/07-rates.webp", alt: "The Rates dialog with Rate type, Amount per hour and Starts on." },
        },
        {
          do: "Check the date in **Starts on**. The rate applies to time logged on or after this date.",
        },
        {
          do: "Press **Add rate**.",
          see: "The rate is listed under Billable rate with the word Current.",
        },
      ],
      after: [
        "Note: An Owner also sees **Rate type** in this dialog. Choose **Cost rate** there to enter what the person costs per hour.",
        "Turn off **Tracks time** in the Edit dialog for a person who does not log time, such as an owner who only reads reports. The Capacity report then leaves them out.",
      ],
    },
    {
      id: "projects",
      title: "Put people on projects",
      before: ["A person can log time to a project when they are on it, when a team they are on is added to it, or when **Open to the whole workspace** is checked on the project."],
      steps: [
        {
          do: "Open **Projects** in the left menu.",
        },
        {
          do: "Press the project's name.",
        },
        {
          do: "Open the **People** tab.",
        },
        {
          do: "Choose the person in the list that reads **Choose a person**.",
        },
        {
          do: "Press **Assign person**, the button beside the list.",
          see: "The person is listed on the People tab.",
          image: { src: "add-your-team/08-assign-person.webp", alt: "A project's People tab with a person chosen and the Assign person button outlined." },
        },
      ],
      after: ["People you add in the **People** section of the New project dialog are on the project when it is created. To change who manages a project, check **Manager** beside a person on this tab."],
    },
    {
      id: "teams",
      title: "Put a whole team on a project",
      before: ["A team is a named set of people, such as SEO or Content. Everyone on a team that is added to a project can log time to it, including people added to the team later."],
      steps: [
        {
          do: "Open **Team** in the left menu.",
        },
        {
          do: "Open the **Teams** tab.",
        },
        {
          do: "Press **New team**.",
        },
        {
          do: "Enter the team's **Name**.",
        },
        {
          do: "Press **Create team**.",
        },
        {
          do: "Press **Add people**.",
        },
        {
          do: "Check the box beside each person on the team.",
          image: { src: "add-your-team/09-add-people.webp", alt: "The Add people dialog for a team with two people checked." },
        },
        {
          do: "Press the add button at the bottom of the dialog. It names how many people you checked, such as **Add 2 people**.",
        },
        {
          do: "Open the project from **Projects**.",
        },
        {
          do: "Open the **People** tab.",
        },
        {
          do: "Choose the team in the list that reads **Add a team**.",
        },
        {
          do: "Press **Add team**, the button beside the list.",
          see: "The team is listed on the People tab with its people.",
          image: { src: "add-your-team/10-add-team.webp", alt: "A project's People tab with a team chosen in the Add a team list and the Add team button outlined." },
        },
      ],
    },
    {
      id: "day-one",
      title: "A new person's first day",
      before: ["Send these steps to each new person."],
      steps: [
        {
          do: "Open the web address of the time tracker.",
        },
        {
          do: "Press **Continue with Google**.",
          image: { src: "add-your-team/11-sign-in.webp", alt: "The sign-in page with the Continue with Google button outlined." },
        },
        {
          do: "Choose the Google account with your work email address.",
          see: "The Time screen opens with this week's calendar.",
        },
        {
          do: "Choose a project in **Project**, in the row above the calendar.",
        },
        {
          do: "Choose a task in the box beside it.",
        },
        {
          do: "Enter the time you worked in the box after the task, such as 1:30 for an hour and a half.",
        },
        {
          do: "Press the button at the end of the row. It names the day, such as **Add to Tuesday**.",
          see: "The entry appears on the calendar.",
          image: { src: "add-your-team/12-log-time.webp", alt: "The row above the week calendar with a project, the task Content writing and 1:30 filled in, and the Add to Tuesday button outlined." },
        },
        { do: "To time your work as you go instead, choose the project and task as in steps 4 and 5." },
        {
          do: "Press the round play button in the top bar.",
          see: "The timer runs for the project and task in the row.",
          image: { src: "add-your-team/13-timer.webp", alt: "The top bar with the round play button outlined, which starts the timer." },
        },
        { do: "Press **Stop timer** when you finish.", see: "The time is logged as an entry." },
      ],
      after: ["To log time with a start and an end time, drag down the calendar from the start time to the end time."],
    },
    {
      id: "google-calendar",
      title: "See your Google Calendar on the week",
      before: [
        "Note: **Connect Google Calendar** appears only when the person who runs your time tracker has turned on Google Calendar. Only you see your calendar events.",
      ],
      steps: [
        {
          do: "Press **Connect Google Calendar** above the calendar.",
          image: { src: "add-your-team/14-connect-calendar.webp", alt: "The Time screen toolbar with the Connect Google Calendar button outlined." },
        },
        { do: "Allow access on Google's screen.", see: "Events with no time logged appear on the calendar as outlines." },
        { do: "Click an outlined event to log its time." },
        { do: "Press **Log time**." },
      ],
    },
  ],
  trouble: [
    {
      problem: "After signing in, the person sees **No workspace yet** or **Create a workspace**.",
      fix: "They signed in with a Google account whose email address is not the one you invited. Ask them to sign out and sign in with the invited address, or invite the address they used.",
    },
    {
      problem: "There is no **Invite person** button on the Team screen.",
      fix: "Only an Owner or Admin invites people. Ask an Owner to change your role.",
    },
    {
      problem: "Adding your domain under Automatic joining shows an error.",
      fix: "Public email domains such as gmail.com cannot be used, and a domain can belong to one workspace only. Invite each person by email instead.",
    },
    {
      problem: "A person cannot find a project in the **Project** list.",
      fix: "They are not on the project. Assign them on the project's **People** tab, or add a team they are on.",
    },
  ],
};
