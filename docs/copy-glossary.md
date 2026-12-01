# Copy glossary

The interface uses one word for each thing, and the same word on each screen. Written for the retheme of 2026-11-30.

| Term | Means | Use | Do not use |
|---|---|---|---|
| Entry | One block of logged time: a project, a task, a date, a duration and an optional note. | "New entry", "Edit entry", "Entry deleted.", "No entries this week." | time log, record, item |
| Duration | The length of an entry in hours and minutes, written 1:30. | Field label "Duration" | hours (as a field label), length |
| Start time | The clock time an entry begins. An entry without one has no start. | Field label "Start time"; calendar row "No start" | all day, untimed |
| Project | Work for one client that people log time to. | "New project", "Create project \"Launch\"", "Projects" | job, engagement |
| Client | The company a project belongs to. | "New client", "Create client \"Acme\"", "Create and add a project", "Clients" | customer, account, "Add client" |
| Task | The kind of work an entry is logged as, such as Content writing or Client meetings. A task names the kind of work, not the client, the project or the service line. Each task has a one-sentence description: what belongs in it, then the task it is confused with ("Use Content writing for drafting the piece itself."). | "Add task", "Edit task", "Tasks", picker placeholder "Task" | activity, category, service |
| Task group | The heading a task appears under in the task picker and on the Tasks screen, such as Plan, Create or Internal. Each group has a kind (client work, internal or time off) that decides which projects list its tasks. A project can hide a group from its picker; the tasks stay on the project. "Recent" in the picker is not a group: it repeats the person's three most used tasks on the project in the last 30 days. | Field "Group"; picker headings; buttons "Add group", "Rename task group"; switch "Plan shown in this project's task picker" with text "Shown" or "Hidden"; section "Hours by task group" | category, section, bucket |
| Team | A named set of people, such as SEO or Content. A person can be on several. A team assigned to a project gives its people access to that project, as if each was assigned. | Tab "Teams"; "New team", "Add people", "Add a team", "Archive team"; column "Teams"; filter "All teams"; Settings "Also send to a team" | group (for people), squad, department |
| Project group | A label on projects beyond their client, such as a service line. A project can be in several. It filters lists and reports and changes no one's access. | "Project groups" (toolbar button and dialog); "New group", "Add projects to Websites"; column "Groups"; filters "All groups" (Projects) and "All project groups" (reports); Agency health "Compare groups" | tag, category, portfolio |
| Parent client, child client | A client that other clients are served through or belong to, such as an agency partner or a parent company, and those clients. One level only. Where a list groups projects by client, a child client is named "Child, under Parent" ("Example Client D, under Example Agency Partner"); on Clients it is listed under its parent or followed by "under Parent" in small text. | Field "Parent client"; switch "Show as tree"; toggle "Roll up to parent"; confirmation buttons "Only this client" and "With 3 child clients"; toast "2 child clients made inactive." | sub-client, account family, "via" (in names the interface writes) |
| Standard list | The workspace's tasks for each kind of project: client work for retainer, fixed fee and hourly projects, internal tasks for internal projects, time off tasks for the time off project. New projects get the list for their kind. | Tab "Standard list"; "Apply the standard list", "Apply to all 4"; notice "4 projects use a different list" | template, default tasks, task set |
| Merged task | An archived task whose entries moved to a standard task when the workspace moved to the standard list. Each entry keeps its old task as its original task, so the change can be reverted. | Tab "Archived and merged"; column "Merged into" | deleted task, old task (in the interface) |
| Person, people | Someone in the workspace. "Member" is only the name of a role. | "Invite person", "Assign person", "People" tab | user, member (as a noun for everyone), teammate |
| Role | Owner, Admin, Manager or Member. | Field label "Role" | permission, level |
| Rate | Money per hour. A billable rate is charged to the client; a cost rate is what the person costs. A project rate replaces each person's billable rate on one project. | "Billable rate", "Cost rate", "Project rate", "Rate type" | price, kind, bill rate |
| Retainer | A project type with monthly hours and an optional monthly fee. | Type label "Retainer" | subscription, plan |
| Terms | A retainer's monthly hours, monthly fee and rollover from a start month. | "Add terms", "Change terms", "Edit terms" | contract (that is the agreement's dates), agreement |
| Contract | A project's agreement with the client over time: start date, end date, renewal, notice period and responsible person. Any billable project can have one. The current contract is the one with the latest start date. | Tab "Contract"; "Add contract", "Edit contract", "End contract"; "Earlier contracts"; "Add contracts" (several at once) | agreement (except "Signed agreement", the link to the signed document), deal, SOW |
| Renewal | How a contract continues after its end date: "Renews automatically" (for a term in months unless notice is given), "Renewed by agreement" (needs a new agreement), "Does not renew". Short forms in tables: "Automatic", "By agreement", "None". "Renew" records the next contract. | Field "Renewal"; button "Renew"; report "Renewals" | extension, rollover (that is unused hours) |
| Notice deadline | The last day to give notice that a contract ends or to agree on a renewal: the end date minus the notice period. Written with the date in words and the days left: "Notice due by March 2, 2027, in 92 days". | Column "Notice deadline"; field "Notice period" (days before the end date) | cancellation date, cutoff |
| Notice | A message in the bell about a contract milestone, kept per person with its own read and dismissed state, and emailed when email delivery is on. | Control "Notices"; "Mark read", "Mark all read", "Dismiss notice"; Settings section "Notices" | notification, alert, reminder |
| Rollover | Unused retainer hours added to the next 1 to 3 months. | Field label "Rollover" | carryover |
| Closed month | A month whose entries cannot be added, changed or deleted (the month lock). | Section "Closed months"; actions "Close" and "Reopen" with the month name; tag "Closed" | locked month, month lock (in the interface), frozen |
| Workspace | One agency's clients, projects and people. | "Workspace name", "Switch workspace" | team, organization, account |
| Archive, restore | Hide a project, task or person from active lists, and bring it back. Clients do not use these words. | "Archive project", "Restore project" | delete (for archive), unarchive |
| Active, inactive | The two states of a client. An inactive client is hidden from the project picker and the New project client list, stays in report filters, and keeps its past entries in reports. Making a client inactive archives its active projects; making it active again restores the projects that were archived with it, and projects archived on their own stay archived. Projects, tasks and people keep Archive and Restore. | Tabs "Active", "Inactive"; "Make inactive", "Make active"; switch "Example Client A is active"; toasts "Example Client A is inactive. 2 projects archived." and "Example Client A is active. 2 projects restored." | archived client, restore client, disabled |
| Copy | Add entries to an empty day from the last earlier day that has entries, or to an empty week from the week before. | "Copy from the last day with entries", "Copy entries from last week", toast "Copied 4 entries from Friday, November 27." | duplicate (for this), clone |
| Duplicate | Make a second copy of one entry. | "Duplicate entry" | copy (for this), clone |
| No hours set | The status of a retainer month whose terms have no monthly hours (a fee only). Hours used are shown without "/ allotted"; the retainer is never over or under. | Status "No hours set"; summary "1 retainer has no hours set." | no allotment, 0 hours, unlimited |
| Column widths | The widths a person drags table columns to, saved for that person. | Table menu "Table settings", item "Reset column widths"; handle name "Resize Client column" | layout, view, preferences |
| Timer window | The small window a person opens from the top bar to start, stop and change the timer while working in other windows. It stays on top of other windows in Chrome, Edge and Firefox. | Button "Open timer window", "Close timer window"; account menu "Open the timer window when a timer starts"; in the window "New timer", "Edit timer", "Edit entry", "Logged 1:30", "Undo" | mini player, popout, widget, picture-in-picture (in the interface) |
| Trends | The Reports area with Agency health, Client health and Team health over a range of months. | Report tab "Trends"; screen switch "Agency", "Clients", "Team" | analytics, insights, dashboards |
| What changed | The three largest changes between the last complete month and the month before or a year earlier, as sentences with figures. | Section "What changed" | highlights, insights |
| To date | The current, partial month or week in a trend. | "November 2026, to date" | so far, MTD |
| Fee per hour worked | Fees divided by hours on client work (retainer, fixed-fee and hourly projects). | "Fee per hour worked", "Fee per hour" in tables | effective rate, blended rate, EHR |
| Billed amount | What a client was billed for one project in one month, entered on the Billing screen or the project's Billing tab. The reports count it in place of the standing fee or the hours at rate. | Column "Billed"; label "Billed"; tab and screen "Billing"; "Add billed amount", "Use standing fee" | invoice, revenue, actual |
| Standing fee | A retainer's monthly fee from its terms, counted for a month without a billed amount. | Label "Standing fee"; column "Standing fee" | default fee, base fee, list price |
| Tracks time | A person's setting: off leaves them out of capacity, utilization and the weekdays with no time; their logged hours still count. | Switch "Tracks time"; "Does not track time" | billable person, active tracker |
| Retainer delivery | How many retainers ran over, on track or under half their hours in each complete month. | Section "Retainer delivery"; "Hours over allotment" | servicing, burn |
| Needs attention, flag | A client's reason to look at it, in words, such as "No time logged in 45 days". | Column "Needs attention" | alert, risk, warning |
| Signal | A reason to talk with a person about workload or logging, in words. Not a score. | Column "Signals to discuss" | score, rating, performance |
| Logging delay | The days from an entry's date to when it was written; imported entries are left out. | Column "Logging delay"; "median 6 days" | lateness, compliance |
| My projects | The projects the person is on. A filter on the Projects screen. | Switch "My projects" | assigned, mine |
| This month | Hours logged in the current month; for a retainer, against its allotment ("12.5 / 20"). | Column "This month" | MTD, usage |
| Last entry | The date of the latest entry on or before today, written relative ("3 days ago") with the exact date in a tooltip. | Column "Last entry" | last activity, last touched |
| Command menu | The search and actions panel opened with Cmd or Ctrl plus K. | Button "Search and commands"; groups "Actions", "Recent", "Create" | command palette, spotlight, quick switcher |
| Open to the whole workspace | A project anyone in the workspace can log time to. Shown as a globe icon in lists. | Tooltip "Open to the whole workspace" | public, shared |
| Website | A web address people visit. | "website" | the short form of website |

## Rules for interface strings

- American English.
- Headings are literal noun phrases that name the section's contents ("Closed months", "Rates for Casey Moreno").
- Buttons say what they do. An icon-only button uses those words as its accessible name and its tooltip.
- Errors say what happened and what to do ("The entry must end by midnight. Choose an earlier start or a shorter duration.").
- No em dashes, no "Please", no "Successfully", no "ship", no short form of "website", no absolutes unless literally true, no marketing language.

## Assistant terms

| Term | Means | Use | Do not use |
|---|---|---|---|
| Assistant | The panel that logs time and answers questions, opened from the top bar. | "Open assistant", "Close assistant", "Assistant spend this month" | chatbot, AI, copilot |
| Log, Ask, Manage | The three agents behind the assistant: Log changes the person's own entries and timer; Ask answers questions and does not write; Manage creates and changes clients, projects, terms, people and contracts. | The small label above each answer | bot names, "AI agent" |
| Proposal | The exact changes Log will make, shown with Confirm and Cancel. Nothing is written before Confirm. | Titles "Add entry", "Change entry", "Delete entry", "Add time off", "Copy a week"; buttons "Confirm", "Cancel"; results "Entry added", "Entry deleted"; Manage titles "New client and project", "Make client inactive", "Invite person", results "Client and project created", "Client is inactive" | suggestion, draft, action |
| Conversation | The messages in the panel, kept in the browser tab only. | "New conversation" | chat, thread, session |
| Spend | What the assistant's model calls cost the workspace. Never "cost", which is a person's cost rate. | "Monthly limit", "Assistant spend this month" | cost, usage fee, credits |
