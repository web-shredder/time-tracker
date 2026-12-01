import { longDate, operatorName, type Operator } from "@/brand/legal";
import { Contact, SetupNote, Toc } from "./PrivacyPolicy";
import styles from "./public.module.css";

// The terms of use. Short on purpose. The warranty, liability and governing law clauses are
// placeholders for the operator's counsel to review (docs/setup/LEGAL-PAGES.md).

export type TermsProps = { op: Operator; product: string };

export const TERMS_SECTIONS = [
  { id: "provider", title: "Who provides the service" },
  { id: "access", title: "Accounts and workspaces" },
  { id: "use", title: "Acceptable use" },
  { id: "data", title: "Workspace data" },
  { id: "features", title: "Optional features" },
  { id: "warranty", title: "No warranty" },
  { id: "liability", title: "Limitation of liability" },
  { id: "ending", title: "Suspending or ending access" },
  { id: "changes", title: "Changes to these terms" },
  { id: "law", title: "Governing law" },
  { id: "contact", title: "Contact" },
] as const;

function H2({ id }: { id: (typeof TERMS_SECTIONS)[number]["id"] }) {
  const s = TERMS_SECTIONS.find((x) => x.id === id)!;
  return <h2 id={s.id}>{s.title}</h2>;
}

export function TermsOfUse({ op, product }: TermsProps) {
  const name = operatorName(op);
  const We = op.legalName ?? "The operator of this installation";

  return (
    <article className={styles.doc}>
      <h1>Terms of use</h1>
      <p className={styles.meta}>
        {op.effectiveDate ? <>Effective {longDate(op.effectiveDate)}</> : <>Effective date not set</>}
      </p>
      <SetupNote op={op} />
      <p>
        These terms apply to your use of this installation of {product}. By signing in, you agree to them. In these
        terms, &quot;we&quot; and &quot;us&quot; mean {name}.
      </p>
      <Toc sections={TERMS_SECTIONS} />

      <H2 id="provider" />
      <p>
        {We} provides this installation of {product} to the workspaces that use it. The{" "}
        <a href="/privacy">privacy policy</a> explains how we handle information.
      </p>

      <H2 id="access" />
      <p>
        You sign in with a Google account. You use a workspace because its owner or an admin added you, because the
        owner linked your email domain to it, or because you created it. The owner of a workspace is responsible for who
        it lets in and for the roles it gives them. Keep your Google account secure; actions taken while you are signed
        in are treated as yours.
      </p>

      <H2 id="use" />
      <p>You agree not to:</p>
      <ul>
        <li>use the service for anything unlawful, or to record information you have no right to record;</li>
        <li>try to read or change information in a workspace you do not belong to, or beyond what your role allows;</li>
        <li>disrupt, overload or probe the service, or get around its limits, including the assistant&apos;s spending limit;</li>
        <li>use the service to send spam or malicious content, including in client website domains or uploaded logos.</li>
      </ul>

      <H2 id="data" />
      <p>
        A workspace&apos;s owner controls the information in it. The people in a workspace are responsible for the
        accuracy of what they record. You give us permission to store, process and send that information only as needed
        to provide the service to the workspace, as the privacy policy describes.
      </p>

      <H2 id="features" />
      <p>
        Google Calendar and the assistant are optional. The assistant uses an AI model and can be wrong: check its answers
        and the time entries it proposes before you rely on them. A workspace&apos;s owner or admin sets the
        assistant&apos;s monthly spending limit.
      </p>
      {op.sourceUrl ? (
        <p>
          The software that runs this service is open source, at <a href={op.sourceUrl}>{op.sourceUrl}</a>. Its license
          covers the software; these terms cover this installation.
        </p>
      ) : null}

      <H2 id="warranty" />
      <p>
        The service is provided &quot;as is&quot; and &quot;as available&quot;. To the extent the law allows, we make no
        warranties of any kind, express or implied, including fitness for a particular purpose, and we do not promise
        that the service will be uninterrupted or free of errors.
      </p>

      <H2 id="liability" />
      <p>
        To the extent the law allows, {name} is not liable for indirect, incidental, special or consequential losses, or
        for lost profits, revenue or data, arising from the use of the service.
      </p>

      <H2 id="ending" />
      <p>
        We may suspend or end access for anyone who breaks these terms or puts the service or other users at risk. A
        workspace owner can delete the workspace in Settings, and anyone can delete their own account from the account
        menu; each deletion happens after a grace period of 7 days unless it is canceled or carried out at once.
      </p>

      <H2 id="changes" />
      <p>We will post any change to these terms on this page with a new effective date.</p>

      <H2 id="law" />
      <p>
        {op.governingLaw ? (
          <>These terms are governed by the laws of {op.governingLaw}, without regard to its conflict of laws rules.</>
        ) : (
          <>These terms are governed by the laws of the place where the operator of this installation is established.</>
        )}
      </p>

      <H2 id="contact" />
      <p>
        Questions about these terms: <Contact op={op} />
        {op.postalAddress ? <>, {op.postalAddress}</> : null}.
      </p>
    </article>
  );
}
