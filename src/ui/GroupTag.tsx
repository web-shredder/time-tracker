import { projectColorStyle } from "./projectColors";
import styles from "./GroupTag.module.css";

/**
 * A group beside a record: a small filled square of the group's color and its name in small
 * plain text. Several sit in one line separated by space, never as outlined pills.
 */
export function GroupTag({ name, color, muted = false }: { name: string; color: number; muted?: boolean }) {
  return (
    <span className={styles.tag} data-muted={muted ? "" : undefined} style={projectColorStyle(color)}>
      <span className={styles.square} aria-hidden="true" />
      <span className={styles.name}>{name}</span>
    </span>
  );
}

/** Groups in one line. Extra groups beyond `max` are counted ("+2") with their names in the title. */
export function GroupTags({ groups, max = 3 }: { groups: { id: string; name: string; color: number }[]; max?: number }) {
  if (groups.length === 0) return null;
  const shown = groups.slice(0, max);
  const rest = groups.slice(max);
  return (
    <span className={styles.list}>
      {shown.map((g) => (
        <GroupTag key={g.id} name={g.name} color={g.color} />
      ))}
      {rest.length > 0 && (
        <span className={styles.more} title={rest.map((g) => g.name).join(", ")}>
          +{rest.length}
        </span>
      )}
    </span>
  );
}

/** The color square alone, for color pickers and legends. */
export function ColorSquare({ color, size = 10 }: { color: number; size?: 10 | 12 | 16 }) {
  return <span className={styles.square} data-size={size} style={projectColorStyle(color)} aria-hidden="true" />;
}
