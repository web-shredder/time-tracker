"use client";

import { buttonClass } from "@/ui/Button";
import { IconHelp } from "@/ui/icons";
import { Tooltip } from "@/ui/Tooltip";
import { HELP_LINKS, type HelpTopic } from "./_content/links";
import { docsHref } from "./docs-paths";
import styles from "./HelpLink.module.css";

/** The small question-mark button at the top right of a screen a guide is about. Opens the guide in a new tab. */
export function HelpButton({ topic }: { topic: HelpTopic }) {
  const { title } = HELP_LINKS[topic];
  const href = docsHref(HELP_LINKS[topic].href);
  const label = `Help: ${title}`;
  return (
    <Tooltip label={label} side="bottom">
      <a href={href} target="_blank" rel="noopener" className={buttonClass("quiet", "md", true)} aria-label={label}>
        <IconHelp />
      </a>
    </Tooltip>
  );
}

/** One quiet line under an empty state, linking to a guide in a new tab. */
export function HelpTextLink({ topic, children }: { topic: HelpTopic; children?: string }) {
  const { title } = HELP_LINKS[topic];
  const href = docsHref(HELP_LINKS[topic].href);
  return (
    <a href={href} target="_blank" rel="noopener" className={styles.text}>
      {children ?? `Guide: ${title}`}
    </a>
  );
}
