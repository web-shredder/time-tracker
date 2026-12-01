// The one-line status the panel shows while an agent reads data, such as "Reading November retainers".

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

function monthName(ym: unknown): string {
  if (typeof ym !== "string") return "";
  const m = /^(\d{4})-(\d{2})/.exec(ym);
  return m ? MONTHS[Number(m[2]) - 1] ?? "" : "";
}

function day(d: unknown): string {
  if (typeof d !== "string") return "";
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
  return m ? `${MONTHS[Number(m[2]) - 1]?.slice(0, 3)} ${Number(m[3])}` : d;
}

function range(input: Record<string, unknown>): string {
  const from = day(input.from);
  const to = day(input.to);
  return from && to ? ` for ${from} to ${to}` : "";
}

export function toolStatus(tool: string, input: unknown): string {
  const i = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  switch (tool) {
    case "list_projects":
      return "Reading your projects";
    case "find_entries":
      return `Reading your entries${range(i)}`;
    case "list_workspace":
      return typeof i.kind === "string" ? `Reading the list of ${i.kind}` : "Reading the workspace";
    case "time_summary":
      return `Reading time${range(i)}`;
    case "time_entries":
      return `Reading entries${range(i)}`;
    case "retainers_report":
      return `Reading ${monthName(i.month)} retainers`.replace("  ", " ");
    case "capacity_report":
      return `Reading capacity${range(i)}`;
    case "efficiency_report":
      return `Reading efficiency for ${monthName(i.fromMonth)} to ${monthName(i.toMonth)}`;
    case "missing_time":
      return "Reading the week's missing time";
    case "start_timer":
      return "Starting the timer";
    case "stop_timer":
      return "Stopping the timer";
    default:
      return "Preparing the changes";
  }
}
