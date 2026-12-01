import type { ReactNode } from "react";
import { longDate, operatorName, type Operator } from "@/brand/legal";
import styles from "./public.module.css";

// The privacy policy, written from what the code does (see docs/setup/LEGAL-PAGES.md for the
// inventory behind each statement). Change this text when the software changes what it collects,
// where it sends it or how long it keeps it.

export type PolicyProps = {
  op: Operator;
  /** The product name (src/brand/config.ts). */
  product: string;
  /** The company behind the assistant's model, such as "Anthropic". */
  modelProvider: string;
  /** True when notice email is configured on this installation. */
  email: boolean;
};

export const POLICY_SECTIONS = [
  { id: "operator", title: "Who operates this installation" },
  { id: "service", title: "What the service is" },
  { id: "collect", title: "Information we collect" },
  { id: "google", title: "Google user data" },
  { id: "assistant", title: "The assistant" },
  { id: "workspace", title: "Who in a workspace can see what" },
  { id: "providers", title: "Service providers" },
  { id: "storage", title: "Where information is stored" },
  { id: "retention", title: "Keeping and deleting information" },
  { id: "security", title: "Security" },
  { id: "choices", title: "Your choices and requests" },
  { id: "children", title: "Children" },
  { id: "changes", title: "Changes to this policy" },
] as const;

/** The exact Limited Use disclosure from Google's Workspace API user data and developer policy. */
export const LIMITED_USE_SOURCE = "https://developers.google.com/workspace/workspace-api-user-data-developer-policy";
const USER_DATA_POLICY = "https://developers.google.com/terms/api-services-user-data-policy";
const LIMITED_USE = "https://developers.google.com/terms/api-services-user-data-policy#additional_requirements_for_specific_api_scopes";

/** How to reach the operator: the privacy address as a link, or the workspace owner. */
export function Contact({ op }: { op: Operator }): ReactNode {
  if (op.privacyEmail) return <a href={`mailto:${op.privacyEmail}`}>{op.privacyEmail}</a>;
  return <>the operator of this installation, through your workspace owner</>;
}

/** The note shown while the operator's details are not set. */
export function SetupNote({ op }: { op: Operator }) {
  if (op.configured) return null;
  return (
    <aside className={styles.setupNote} role="note">
      <p>
        <strong>For the operator of this installation:</strong> set BRAND_LEGAL_NAME, BRAND_POSTAL_ADDRESS,
        BRAND_PRIVACY_EMAIL and BRAND_POLICY_EFFECTIVE_DATE so this page names you and how to reach you.
      </p>
      <p>
        This text describes what the open source software does. It is not legal advice. Review it with your own counsel
        and change it to match how you run the service before you rely on it.
      </p>
    </aside>
  );
}

export function Toc({ sections }: { sections: readonly { id: string; title: string }[] }) {
  return (
    <nav className={styles.toc} aria-labelledby="toc-title">
      <h2 id="toc-title" className={styles.tocTitle}>
        Contents
      </h2>
      <ol>
        {sections.map((s) => (
          <li key={s.id}>
            <a href={`#${s.id}`}>{s.title}</a>
          </li>
        ))}
      </ol>
    </nav>
  );
}

function H2({ id }: { id: (typeof POLICY_SECTIONS)[number]["id"] }) {
  const s = POLICY_SECTIONS.find((x) => x.id === id)!;
  return <h2 id={s.id}>{s.title}</h2>;
}

export function PrivacyPolicy({ op, product, modelProvider, email }: PolicyProps) {
  const name = operatorName(op);
  const We = op.legalName ? op.legalName : "The operator of this installation";

  return (
    <article className={styles.doc}>
      <h1>Privacy policy</h1>
      <p className={styles.meta}>
        {op.effectiveDate ? <>Effective {longDate(op.effectiveDate)}</> : <>Effective date not set</>}
      </p>
      <SetupNote op={op} />
      <p>
        This policy explains what information {product} collects, how it is used, who receives it and how long it is
        kept. In this policy, &quot;we&quot; and &quot;us&quot; mean {name}, and &quot;you&quot; means a person who uses
        this installation of {product}.
      </p>
      <Toc sections={POLICY_SECTIONS} />

      <H2 id="operator" />
      <p>
        {We} runs this installation of {product} and is responsible for the information described here.
        {op.postalAddress ? <> Our postal address is {op.postalAddress}.</> : null} For questions about this policy or
        your information, contact <Contact op={op} />.
      </p>

      <H2 id="service" />
      <p>
        {product} is a time tracking application for agency teams. People record the time they spend on clients,
        projects and tasks, and the application reports those hours against retainers, fees and contracts. Each team
        works in a workspace. A person joins a workspace when its owner or an admin adds their email address, or when the
        owner has linked an email domain to the workspace and the person signs in with an address at that domain. A
        person who belongs to no workspace can create one after signing in.
      </p>

      <H2 id="collect" />
      <h3>Account information from Google sign-in</h3>
      <p>
        You sign in with your Google account. Google sends us your name, email address, profile photo address and your
        Google account identifier. We use them to sign you in, to find the workspaces you were invited to, and to show
        your name and photo to the people in your workspaces. Your photo is loaded from Google&apos;s servers each time
        it is shown; we do not store a copy.
      </p>

      <h3>Workspace information</h3>
      <p>
        The people in a workspace enter its records: clients, client groups, projects, tasks, teams, time entries and
        their notes, timers, capacity, billable rates, cost rates, retainer hours and fees, billed amounts, contract
        dates and notice terms, holidays and settings. A workspace owner or admin can also import these records from
        Harvest with a Harvest access token, which the import uses once and does not store. We use workspace information
        only to provide the service to that workspace. The application keeps a log of certain changes, such as reopening
        a closed month, with the person who made them.
      </p>

      <h3>Client websites and logos</h3>
      <p>
        When someone saves a client&apos;s website domain, our server requests that website&apos;s icon from the website
        itself and stores a copy as the client&apos;s logo. People can upload a logo instead. Logo images are stored at
        addresses that are hard to guess but can be opened without signing in by anyone who has the address.
      </p>

      <h3>Notices and email</h3>
      <p>
        The application creates notices about contract deadlines, endings and renewals and shows them in the app.
        {email ? (
          <>
            {" "}
            It also emails them to the people who receive notices in that workspace. Each email contains the recipient&apos;s
            name and email address, the client and project names, the dates and a link. We keep a delivery record for
            each email: whether it was sent, the email provider&apos;s message identifier and any error.
          </>
        ) : (
          <> This installation does not send notice emails.</>
        )}
      </p>

      <h3>Assistant usage records</h3>
      <p>
        When you use the assistant, we record which workspace and person made the request, the model used, the number of
        tokens and the cost, to enforce the workspace&apos;s monthly spending limit. These records do not contain your
        messages.
      </p>

      <h3>Cookies and storage in your browser</h3>
      <p>
        We use cookies only to keep you signed in: the session cookies set by our authentication provider, and a short
        lived cookie during Google sign-in. The application also stores a few settings in your browser: your table
        column choices, the commands you used recently, whether you have seen the timer window note, and the
        assistant conversation in the current tab (described below). The application loads no analytics, advertising or
        other third-party scripts, and sets no tracking cookies.
      </p>

      <h3>Logs</h3>
      <p>
        Our hosting and database providers record technical information about requests, such as IP address, browser,
        time and the page requested, and our server records error messages. We use these logs to run, secure and fix the
        service.
      </p>

      <H2 id="google" />
      <h3>Google sign-in</h3>
      <p>
        Sign-in uses Google&apos;s basic profile information described above: name, email address, profile photo address
        and account identifier. We do not use it for any purpose other than signing you in and identifying you to your
        workspace.
      </p>

      <h3>Google Calendar, if you connect it</h3>
      <p>
        Connecting Google Calendar is optional, and only you can connect your own calendar. If you connect it:
      </p>
      <ul>
        <li>
          We request read-only access to your list of calendars and to your events. The application cannot create,
          change or delete events.
        </li>
        <li>
          For the calendars you choose, we read each event&apos;s title, start and end time, whether it is all day,
          marked free or repeating, your response to it, the organizer&apos;s email address, and the number of attendees
          and their email domains (not their addresses). We also keep the email address of the Google account you
          connected.
        </li>
        <li>
          We store a copy of the events we read, and the access tokens Google issues, linked to your account. The tokens
          are encrypted before they are stored.
        </li>
        <li>
          Your events are visible only to you. Workspace owners, admins and managers cannot see them, and no one else in
          your workspace can see them.
        </li>
        <li>
          We use your events only to suggest time entries to you, such as showing a meeting on your week and offering to
          log it to the project you used for that meeting before. When you turn a suggestion into a time entry, the entry,
          its note (the event title, unless you change it) and a link to the event&apos;s identifier and times become
          workspace information like any other time entry.
        </li>
        <li>
          We do not use your calendar data for advertising, we do not sell it, and we do not transfer it to anyone except
          as needed to provide this feature to you, for security, to comply with law, or as part of a merger,
          acquisition or sale of assets with your prior consent.
        </li>
        <li>We do not use your calendar data to develop, improve or train AI or machine learning models.</li>
        <li>
          No person reads your calendar data unless you agree to it for a specific purpose, it is needed for security
          (such as investigating abuse or a bug), or it is needed to comply with law.
        </li>
        <li>
          You can disconnect Google Calendar at any time in the application. When you do, we ask Google to revoke our
          access, and we delete the stored tokens and the copy of your events. Time entries you already created stay in the workspace, and the projects and tasks you
          chose for meeting names stay in your account, visible only to you, until you remove them or ask us to delete
          them. You can also remove our access
          from your Google account at{" "}
          <a href="https://myaccount.google.com/permissions">myaccount.google.com/permissions</a>.
        </li>
      </ul>

      <h3>Limited Use</h3>
      <blockquote className={styles.quote}>
        <p>
          The use of information received from Google Workspace scopes will adhere to the{" "}
          <a href={USER_DATA_POLICY}>Google User Data Policy</a>, including the <a href={LIMITED_USE}>Limited Use requirements</a>.
        </p>
      </blockquote>
      <p>
        Our use and transfer of information received from Google APIs, including sign-in and Google Calendar, adheres to
        the <a href={USER_DATA_POLICY}>Google API Services User Data Policy</a>, including the Limited Use requirements.
      </p>

      <H2 id="assistant" />
      <p>
        The assistant answers questions about your workspace and can log or change time entries when you ask. Using it is
        optional. When you send a message, our server sends the conversation, the name of the screen you are on, and the
        workspace records the assistant reads to answer you to {modelProvider}, the company whose AI model writes the
        answers, through Vercel&apos;s AI Gateway. The assistant reads only records you are allowed to see. If the
        assistant in this installation can read Google Calendar, it sends calendar events to {modelProvider} only when
        you ask it about your calendar.
      </p>
      <p>
        The conversation is kept in your browser tab, not on our servers. It is removed when you close the tab or sign
        out. {modelProvider} and Vercel process the messages to return an answer, under their terms with us. We keep the
        usage records described above.
      </p>

      <H2 id="workspace" />
      <p>
        A workspace belongs to its owner, who decides who can use it and what is recorded in it. Each person has one of
        four roles in a workspace:
      </p>
      <ul>
        <li>
          <strong>Owner</strong>: sees every time entry in the workspace, every rate including cost rates, and every
          billing amount. Only owners see cost rates and costs.
        </li>
        <li>
          <strong>Admin</strong>: sees every time entry, billable rates, retainer fees and billed amounts, but not cost
          rates.
        </li>
        <li>
          <strong>Manager</strong>: sees their own time entries, the time entries and billed amounts of projects they
          manage, and billable rates and retainer fees, but not cost rates.
        </li>
        <li>
          <strong>Member</strong>: sees their own time entries.
        </li>
      </ul>
      <p>
        Everyone in a workspace can see the names, email addresses, roles and photos of the other people in it, and the
        workspace&apos;s clients, projects and tasks. No one in a workspace can see another person&apos;s Google Calendar.
      </p>

      <H2 id="providers" />
      <p>
        We use these service providers to run the service. Each receives only the information it needs for its role.
      </p>
      <table className={styles.table}>
        <thead>
          <tr>
            <th scope="col">Provider</th>
            <th scope="col">What it does and what it receives</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <th scope="row">Supabase</th>
            <td>Database, sign-in and file storage. Stores your account, workspace information, logos and usage records.</td>
          </tr>
          <tr>
            <th scope="row">Vercel</th>
            <td>Hosting and the AI Gateway. Handles every request to the application and passes assistant messages to the model provider.</td>
          </tr>
          <tr>
            <th scope="row">{modelProvider}</th>
            <td>The AI model behind the assistant. Receives assistant conversations and the records the assistant reads.</td>
          </tr>
          {email ? (
            <tr>
              <th scope="row">Resend</th>
              <td>Email delivery. Receives the recipient&apos;s name and email address and the notice content.</td>
            </tr>
          ) : null}
          <tr>
            <th scope="row">Google</th>
            <td>Sign-in, and Google Calendar if you connect it. Serves your profile photo.</td>
          </tr>
        </tbody>
      </table>
      <p>
        We also share information when the law requires it, to protect the service and its users from abuse or fraud, or
        as part of a merger, acquisition or sale of assets. We do not sell personal information, and we do not share it
        for advertising.
      </p>

      <H2 id="storage" />
      <p>
        {op.dataLocation ? (
          <>Our database and file storage are hosted in {op.dataLocation}. </>
        ) : (
          <>Our database and file storage are hosted in the region the operator chose for this installation. </>
        )}
        Our hosting and AI providers may process requests in other countries.
      </p>

      <H2 id="retention" />
      <ul>
        <li>
          <strong>Workspace information</strong> is kept while the workspace exists. An owner can delete the workspace in
          Settings. The deletion is scheduled: the workspace becomes read-only for everyone at once, any owner can cancel
          during a grace period of 7 days, and then every record of the workspace is deleted, with its logo files and the
          Google Calendar connections of its people (the access is revoked at Google first). An owner can also delete it
          at once after scheduling. Owners and admins can download all of the workspace&apos;s records as CSV files first.
        </li>
        <li>
          <strong>People removed from a workspace</strong>: an owner or admin can remove a person, and a person can leave a
          workspace. Their name, email address, photo and login link are removed from the workspace, and their rates,
          preferences, timer, Google Calendar connection and copy of their events, remembered calendar assignments and
          notice read states are deleted. Their time entries stay, shown as &quot;Removed person&quot;, because they are the
          workspace&apos;s business record of hours worked for its clients; each entry keeps the billable and cost rate stored on
          it. An owner can choose to delete the person&apos;s time entries as well, except entries in a closed month. Archiving a
          person, which is different, keeps their details. When the workspace lets people join automatically by email
          domain, we keep a one-way hash of a removed person&apos;s email address so that signing in again does not add them
          back.
        </li>
        <li>
          <strong>Your sign-in account</strong> is kept until you delete it from the account menu (Delete account). The
          deletion is scheduled with the same grace period of 7 days: you are signed out everywhere, and signing in again
          before the date lets you cancel, or delete it at once. On that date we delete your sign-in account and revoke your
          Google Calendar access; a workspace where you are the only person is deleted with it; in every other workspace you
          are removed as described above, with your time entries kept. If you are the only owner of a workspace that other
          people use, you first make someone else an owner or delete the workspace.
        </li>
        <li>
          <strong>Deletion log</strong>: for each deletion of a workspace, a person or an account, we keep one record with
          its kind, its dates, counts (such as the number of entries and hours) and a one-way hash of the workspace&apos;s web
          address. It contains no names, email addresses or entries. We keep it to show that a deletion happened.
        </li>
        <li>
          <strong>Time entries and other records</strong> can be deleted in the application by the people allowed to
          change them. Logos that are replaced are deleted from storage when no record uses them.
        </li>
        <li>
          <strong>Assistant conversations</strong> are removed from your browser when you close the tab or sign out.
          Assistant usage records and email delivery records are kept with the workspace.
        </li>
        <li>
          <strong>Google Calendar data</strong>: the copy of your events and the access tokens are deleted when you
          disconnect Google Calendar.
        </li>
        <li>
          <strong>Logs</strong> are kept by our providers for their standard retention periods.
        </li>
      </ul>

      <H2 id="security" />
      <ul>
        <li>All traffic to the application uses encrypted connections (HTTPS).</li>
        <li>
          Database rules limit what a signed-in person can read and change to the workspaces they belong to and to what
          their role allows, as described above.
        </li>
        <li>Google Calendar access tokens are encrypted before they are stored.</li>
        <li>Keys that allow full database access are used only on our servers and are never sent to browsers.</li>
        <li>
          When our server fetches a client&apos;s website icon, it connects only to public internet addresses over HTTPS.
        </li>
      </ul>
      <p>No method of storing or sending information is completely secure, and we cannot guarantee its security.</p>

      <H2 id="choices" />
      <ul>
        <li>You can change or delete your own time entries in the application, where your role allows it.</li>
        <li>You can leave a workspace, and delete your account, from the account menu.</li>
        <li>You can choose not to connect Google Calendar, and disconnect it at any time.</li>
        <li>You can choose not to use the assistant.</li>
        <li>You can clear the settings stored in your browser with your browser&apos;s controls.</li>
        <li>
          You can ask us for a copy of your information, or to correct or delete it, by contacting <Contact op={op} />.
          Depending on where you live, the law may give you further rights over your information; we will handle
          requests as the law that applies to you requires. Because a workspace&apos;s owner decides what is recorded in
          it, we may ask the owner to confirm a request about workspace records.
        </li>
      </ul>

      <H2 id="children" />
      <p>
        {product} is a work tool for businesses. It is not directed to children, and we do not knowingly collect
        information from children under 13. If you believe a child has given us information, contact <Contact op={op} />{" "}
        and we will delete it.
      </p>

      <H2 id="changes" />
      <p>
        We will post any change to this policy on this page with a new effective date. If a change affects how we use
        Google user data, we will tell you in the application and ask for your consent before we use the data in the new
        way.
      </p>
      <p className={styles.meta}>
        {op.effectiveDate ? <>Effective {longDate(op.effectiveDate)}.</> : null} Contact: <Contact op={op} />
        {op.postalAddress ? <>, {op.postalAddress}</> : null}.
      </p>
    </article>
  );
}
