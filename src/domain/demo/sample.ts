import { addMonths, isWeekday, monthEndOf, monthOf } from "../reports/dates";
import { weekOf } from "../week";
import { addDays } from "../zoned";

// The public demo's sample data (docs/setup/DEMO.md), as a pure plan from a date: an invented
// agency with invented clients, people and a year of work. Every address is at the reserved
// example domain, so none can be a real sign-in, and every name is made up. The same date always
// gives the same plan; the writer (src/server/demo/seed.ts) replaces the dated rows on each run, so
// the demo always ends today.

export const DEMO_SLUG = "demo";
export const DEMO_DOMAIN = "bramblecote.example";
export const DEMO_AGENCY = "Bramblecote Digital";
export const DEMO_TIMEZONE = "America/Chicago";
/** The sign-in the server reads the demo with: linked to the owner, at the example domain. */
export const DEMO_IDENTITY_EMAIL = `demo-visitor@${DEMO_DOMAIN}`;

export type DemoPerson = { key: string; name: string; email: string; role: "owner" | "admin" | "manager" | "member"; weeklyHours: number; billable: number; cost: number };

export const DEMO_PEOPLE: DemoPerson[] = [
  { key: "avery", name: "Avery Lindqvist", email: `avery@${DEMO_DOMAIN}`, role: "owner", weeklyHours: 40, billable: 175, cost: 82 },
  { key: "mateo", name: "Mateo Ferrante", email: `mateo@${DEMO_DOMAIN}`, role: "admin", weeklyHours: 40, billable: 150, cost: 64 },
  { key: "priya", name: "Priya Castellan", email: `priya@${DEMO_DOMAIN}`, role: "manager", weeklyHours: 40, billable: 140, cost: 58 },
  { key: "jonah", name: "Jonah Whitlock", email: `jonah@${DEMO_DOMAIN}`, role: "member", weeklyHours: 40, billable: 120, cost: 46 },
  { key: "selene", name: "Selene Okoro", email: `selene@${DEMO_DOMAIN}`, role: "member", weeklyHours: 32, billable: 115, cost: 44 },
  { key: "theo", name: "Theo Barlowe", email: `theo@${DEMO_DOMAIN}`, role: "member", weeklyHours: 24, billable: 95, cost: 38 },
];

export type DemoClient = { key: string; name: string; domain: string | null; parent?: string };

export const DEMO_CLIENTS: DemoClient[] = [
  { key: "agency", name: DEMO_AGENCY, domain: DEMO_DOMAIN },
  { key: "copperleaf", name: "Copperleaf Outfitters", domain: "copperleaf.example" },
  { key: "marigold", name: "Marigold Bakehouse", domain: "marigold.example" },
  { key: "orbitwell", name: "Orbitwell Clinics", domain: "orbitwell.example" },
  { key: "tidewater", name: "Tidewater Law Group", domain: "tidewater.example" },
  { key: "halden", name: "Halden Holdings", domain: "halden.example" },
  { key: "kestrel", name: "Kestrel Robotics", domain: "kestrel.example", parent: "halden" },
  { key: "juniper", name: "Juniper Home Goods", domain: "juniper.example", parent: "halden" },
  { key: "larkspur", name: "Larkspur Dental", domain: "larkspur.example" },
  { key: "fenwick", name: "Fenwick Cycles", domain: "fenwick.example" },
  { key: "quillon", name: "Quillon Books", domain: "quillon.example" },
  { key: "ashgrove", name: "Ashgrove Realty", domain: "ashgrove.example" },
];

export type ProjectType = "retainer" | "fixed_fee" | "hourly" | "internal" | "time_off";

export type DemoProject = {
  key: string;
  client: string;
  name: string;
  type: ProjectType;
  /** Who logs to it, with a weight for their share of the project's hours. */
  people: Record<string, number>;
  /** Standard task names this project's entries use. */
  tasks: string[];
  /** Months (offset from the current one) when it has work; inclusive. */
  from: number;
  to: number;
  /** Relative size: hours a month at weight 1. */
  monthlyHours: number;
  open?: boolean;
};

export const DEMO_PROJECTS: DemoProject[] = [
  { key: "seo", client: "copperleaf", name: "Search retainer", type: "retainer", people: { priya: 3, jonah: 2, avery: 1 }, tasks: ["Account strategy", "Technical SEO", "On-page optimization", "Reporting and analysis"], from: -13, to: 0, monthlyHours: 52 },
  { key: "social", client: "marigold", name: "Social and content retainer", type: "retainer", people: { selene: 3, theo: 2 }, tasks: ["Content planning", "Content writing", "Client communication"], from: -13, to: 0, monthlyHours: 44 },
  { key: "local", client: "orbitwell", name: "Local search retainer", type: "retainer", people: { jonah: 2, theo: 1 }, tasks: ["Local listings", "Reporting and analysis", "Client meetings"], from: -13, to: 0, monthlyHours: 30 },
  { key: "analytics", client: "tidewater", name: "Analytics retainer", type: "retainer", people: { mateo: 2, priya: 1 }, tasks: ["Analytics setup", "Reporting and analysis", "Client meetings"], from: -13, to: 0, monthlyHours: 22 },
  { key: "content", client: "kestrel", name: "Content retainer", type: "retainer", people: { selene: 2, avery: 1 }, tasks: ["Content writing", "Content planning", "Account strategy"], from: -9, to: 0, monthlyHours: 34 },
  { key: "dental", client: "larkspur", name: "Local search retainer", type: "retainer", people: { jonah: 2, theo: 1 }, tasks: ["Local listings", "On-page optimization", "Reporting and analysis"], from: -13, to: 0, monthlyHours: 26 },
  { key: "cycles", client: "fenwick", name: "Search retainer", type: "retainer", people: { priya: 2, mateo: 1 }, tasks: ["Technical SEO", "Research and audits", "Reporting and analysis"], from: -13, to: 0, monthlyHours: 34 },
  { key: "books", client: "quillon", name: "Content retainer", type: "retainer", people: { selene: 1, theo: 2 }, tasks: ["Content writing", "Content planning", "Client communication"], from: -13, to: 0, monthlyHours: 30 },
  { key: "realty", client: "ashgrove", name: "Website care retainer", type: "retainer", people: { mateo: 2, jonah: 1 }, tasks: ["Website build", "Analytics setup", "Client meetings"], from: -13, to: 0, monthlyHours: 24 },
  { key: "rebuild", client: "orbitwell", name: "Website rebuild", type: "fixed_fee", people: { mateo: 3, jonah: 1, selene: 1 }, tasks: ["Website build", "Project management", "Client meetings"], from: -4, to: 0, monthlyHours: 70 },
  { key: "brand", client: "juniper", name: "Brand guidelines", type: "fixed_fee", people: { selene: 2, avery: 1 }, tasks: ["Content planning", "Client meetings", "Project management"], from: -3, to: 0, monthlyHours: 22 },
  { key: "launch", client: "kestrel", name: "Product launch campaign", type: "hourly", people: { avery: 1, priya: 1, theo: 1 }, tasks: ["Account strategy", "Content writing", "Client communication"], from: -2, to: 0, monthlyHours: 36 },
  { key: "audit", client: "tidewater", name: "Accessibility audit", type: "hourly", people: { mateo: 1, jonah: 1 }, tasks: ["Research and audits", "Technical SEO"], from: -11, to: -7, monthlyHours: 26 },
  { key: "ops", client: "agency", name: "Internal operations", type: "internal", people: { avery: 2, mateo: 1, priya: 1, jonah: 1, selene: 1, theo: 1 }, tasks: ["Internal meetings", "Admin and operations", "Training and learning"], from: -13, to: 0, monthlyHours: 9, open: true },
  { key: "bizdev", client: "agency", name: "Business development", type: "internal", people: { avery: 3, priya: 1 }, tasks: ["Sales and proposals", "Marketing"], from: -13, to: 0, monthlyHours: 14, open: true },
  { key: "off", client: "agency", name: "Time off", type: "time_off", people: {}, tasks: ["Vacation"], from: -13, to: 0, monthlyHours: 0, open: true },
];

/** Retainer terms: monthly hours as a share of what the plan logs, so the Retainers report shows each status. */
export const DEMO_TERMS: Record<string, { feePerHour: number | null; share: number; rollover: number; change?: { from: number; share: number } }> = {
  // Over its hours this month.
  seo: { feePerHour: 150, share: 0.86, rollover: 0, change: { from: -4, share: 0.9 } },
  // Unused hours roll into the next month.
  social: { feePerHour: 120, share: 1.05, rollover: 1 },
  // Under its hours.
  local: { feePerHour: 130, share: 1.35, rollover: 0 },
  // A retainer without a fee.
  analytics: { feePerHour: null, share: 1.0, rollover: 0 },
  content: { feePerHour: 125, share: 1.0, rollover: 0 },
  dental: { feePerHour: 130, share: 0.95, rollover: 0 },
  cycles: { feePerHour: 150, share: 1.1, rollover: 0 },
  // Projected over by the month's end.
  books: { feePerHour: 115, share: 0.92, rollover: 0 },
  realty: { feePerHour: 140, share: 1.6, rollover: 0 },
};

export const DEMO_TEAMS: { name: string; color: number; people: string[]; projects: string[] }[] = [
  { name: "Search", color: 1, people: ["priya", "jonah"], projects: ["seo", "local", "analytics", "dental", "cycles"] },
  { name: "Content", color: 4, people: ["selene", "theo"], projects: ["social", "content", "brand", "books"] },
  { name: "Web", color: 7, people: ["mateo", "jonah"], projects: ["rebuild", "audit", "realty"] },
];

export const DEMO_GROUPS: { name: string; color: number; projects: string[] }[] = [
  { name: "Retainers", color: 1, projects: ["seo", "social", "local", "analytics", "content", "dental", "cycles", "books", "realty"] },
  { name: "Projects", color: 3, projects: ["rebuild", "brand", "launch", "audit"] },
];

const NOTES: Record<string, string[]> = {
  "Account strategy": ["Quarterly priorities", "Roadmap review", "Plan for next month", "Recommendations deck"],
  "Research and audits": ["Audit findings", "Competitor review", "Keyword research", "Template review"],
  "Content planning": ["Editorial calendar", "Topic list", "Brief outlines", "Content calendar review"],
  "Content writing": ["Article draft", "Copy edits", "Landing page copy", "Newsletter draft"],
  "Website build": ["Template build", "Navigation", "Form fixes", "Page components"],
  "On-page optimization": ["Title and meta updates", "Internal links", "Page updates"],
  "Technical SEO": ["Crawl review", "Redirect map", "Speed fixes", "Indexing checks"],
  "Local listings": ["Listing updates", "Review responses", "Location pages"],
  "Analytics setup": ["Tag changes", "Conversion events", "Dashboard setup"],
  "Reporting and analysis": ["Monthly report", "Results summary", "Dashboard checks", "Data review"],
  "Client meetings": ["Weekly call", "Status meeting", "Workshop", "Kickoff"],
  "Client communication": ["Email follow-ups", "Approvals", "Status update"],
  "Project management": ["Schedule update", "Scope review", "Task planning"],
  "Internal meetings": ["Team meeting", "Stand-up", "One-on-one", "Planning session"],
  "Admin and operations": ["Timesheets", "Invoicing prep", "Tool setup"],
  "Training and learning": ["Course", "Reading", "Workshop notes"],
  "Sales and proposals": ["Proposal draft", "Pitch prep", "Discovery call"],
  Marketing: ["Case study", "Newsletter", "Website update"],
  Vacation: ["Day off"],
};

export type DemoEntry = {
  person: string;
  project: string;
  task: string;
  date: string;
  minutes: number;
  note: string;
  /** Minutes after midnight in the workspace zone, for this week's and last week's entries. */
  start: number | null;
  billable: boolean | null;
  /** Days after its date the entry was written (some people log late). */
  lateDays: number;
};

export type DemoUsage = { project: string; task: string; date: string; model: string; input: number; output: number; cached: number; requests: number; agent: string; note: string; person: string | null };

export type DemoPlan = {
  today: string;
  firstMonth: string;
  entries: DemoEntry[];
  usage: DemoUsage[];
  /** Retainer terms per project key: rows from a month onward. */
  terms: Record<string, { from: string; minutes: number; feeCents: number | null; rollover: number }[]>;
  /** Fixed-fee and hourly budgets. */
  budgets: Record<string, { minutes: number | null; feeCents: number | null; starts: string | null; ends: string | null; raisedFrom?: number }>;
  billings: { project: string; month: string; cents: number; note: string }[];
  contracts: { project: string; starts: string; ends: string | null; renewal: "auto" | "manual"; term: number | null; notice: number; owner: string | null; notes: string }[];
  holidays: { date: string; name: string }[];
};

/** A deterministic sequence, so the same date gives the same plan. */
function sequence(seed: number) {
  let x = seed % 2147483647 || 1;
  return () => {
    x = (x * 48271) % 2147483647;
    return (x - 1) / 2147483646;
  };
}

function seedOf(text: string): number {
  let h = 2166136261;
  for (const ch of text) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
  return h;
}

/** Standard US holidays that fall on weekdays in the range, by fixed rules. */
function holidaysBetween(from: string, to: string): { date: string; name: string }[] {
  const out: { date: string; name: string }[] = [];
  const nth = (year: number, month: number, weekday: number, n: number) => {
    const first = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
    const day = 1 + ((weekday - first + 7) % 7) + (n - 1) * 7;
    return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  };
  const last = (year: number, month: number, weekday: number) => {
    const end = new Date(Date.UTC(year, month, 0));
    const day = end.getUTCDate() - ((end.getUTCDay() - weekday + 7) % 7);
    return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  };
  for (let y = Number(from.slice(0, 4)); y <= Number(to.slice(0, 4)); y++) {
    for (const h of [
      { date: `${y}-01-01`, name: "New Year's Day" },
      { date: last(y, 5, 1), name: "Memorial Day" },
      { date: `${y}-07-04`, name: "Independence Day" },
      { date: nth(y, 9, 1, 1), name: "Labor Day" },
      { date: nth(y, 11, 4, 4), name: "Thanksgiving" },
      { date: `${y}-12-25`, name: "Christmas Day" },
    ]) {
      if (h.date >= from && h.date <= to && isWeekday(h.date)) out.push(h);
    }
  }
  return out;
}

/** The demo's data for a given today (YYYY-MM-DD in the workspace zone). */
export function demoPlan(today: string): DemoPlan {
  const current = monthOf(today);
  // Thirteen months back, so a year of trends has the month before it to compare with.
  const firstMonth = addMonths(current, -13);
  const rand = sequence(seedOf(`demo:${today}`));
  const pick = <T,>(list: T[]): T => list[Math.floor(rand() * list.length) % list.length];
  const holidays = holidaysBetween(firstMonth, today);
  const holidaySet = new Set(holidays.map((h) => h.date));
  const thisWeek = weekOf(today, 1);
  const calendarFrom = addDays(thisWeek[0], -7);

  // Days off: each person takes a few single days and one longer break.
  const off = new Map<string, Set<string>>();
  const weekdays: string[] = [];
  for (let d = firstMonth; d < today; d = addDays(d, 1)) if (isWeekday(d) && !holidaySet.has(d)) weekdays.push(d);
  for (const p of DEMO_PEOPLE) {
    const set = new Set<string>();
    const breakStart = Math.floor(rand() * Math.max(1, weekdays.length - 60)) + 20;
    for (let i = 0; i < 4; i++) set.add(weekdays[Math.min(weekdays.length - 1, breakStart + i)]);
    for (let i = 0; i < 5; i++) set.add(pick(weekdays));
    off.set(p.key, set);
  }

  const entries: DemoEntry[] = [];
  const projectsOf = (person: string, month: string) => {
    const offset = monthDiffOf(month, current);
    return DEMO_PROJECTS.filter((p) => p.people[person] && offset >= p.from && offset <= p.to);
  };

  for (const p of DEMO_PEOPLE) {
    const daily = (p.weeklyHours * 60) / 5;
    const myOff = off.get(p.key)!;
    for (let d = firstMonth; d <= today; d = addDays(d, 1)) {
      if (!isWeekday(d)) continue;
      if (holidaySet.has(d)) continue;
      if (myOff.has(d)) {
        entries.push({ person: p.key, project: "off", task: "Vacation", date: d, minutes: daily, note: "Day off", start: null, billable: null, lateDays: 0 });
        continue;
      }
      const month = monthOf(d);
      const offset = monthDiffOf(month, current);
      const projects = projectsOf(p.key, month);
      if (projects.length === 0) continue;
      // Utilization between 78% and 96%; the owner a little lower for sales time.
      const share = 0.78 + rand() * 0.18 - (p.role === "owner" ? 0.05 : 0);
      let left = Math.round((daily * share) / 15) * 15;
      // Today: only the morning so far.
      if (d === today) left = Math.min(left, 180);
      const weights = projects.map((x) => {
        const scale = x.monthlyHours * x.people[p.key];
        // The social retainer grows over the year; business development grows in the last three months.
        const trend = x.key === "social" ? 0.8 + (offset + 13) * 0.03 : x.key === "bizdev" && offset >= -2 ? 1.8 : 1;
        return scale * trend * (0.6 + rand() * 0.8);
      });
      const total = weights.reduce((s, w) => s + w, 0);
      let clock = 9 * 60;
      // Two to four entries a day.
      const count = 2 + Math.floor(rand() * 3);
      const chosen = new Set<number>();
      for (let i = 0; i < count; i++) {
        let r = rand() * total;
        let idx = 0;
        while (idx < weights.length - 1 && r > weights[idx]) r -= weights[idx++];
        chosen.add(idx);
      }
      const list = [...chosen];
      list.forEach((idx, i) => {
        const project = projects[idx];
        const minutes = i === list.length - 1 ? left : Math.min(left, Math.max(15, Math.round(((left / (list.length - i)) * (0.7 + rand() * 0.6)) / 15) * 15));
        if (minutes <= 0) return;
        left -= minutes;
        const task = pick(project.tasks);
        const timed = d >= calendarFrom;
        entries.push({
          person: p.key,
          project: project.key,
          task,
          date: d,
          minutes,
          note: pick(NOTES[task] ?? ["Work"]),
          start: timed ? clock : null,
          // A share of client hours is written off: most on the social retainer.
          billable: project.type !== "internal" && rand() < (project.key === "social" ? 0.14 : 0.04) ? false : null,
          lateDays: p.key === "theo" && offset >= -5 ? 2 + Math.floor(rand() * 5) : 0,
        });
        if (timed) clock += minutes + (rand() < 0.4 ? 15 : 0);
        if (clock === 12 * 60) clock += 30;
      });
    }
  }

  // Monthly minutes logged per project, for the terms, budgets and billings.
  const logged = new Map<string, number>();
  for (const e of entries) {
    const key = `${e.project}|${monthOf(e.date)}`;
    logged.set(key, (logged.get(key) ?? 0) + e.minutes);
  }
  /** Average monthly minutes over the last three complete months with work. */
  const monthlyAverage = (project: string) => {
    let sum = 0;
    let n = 0;
    for (let m = addMonths(current, -3); m < current; m = addMonths(m, 1)) {
      const v = logged.get(`${project}|${m}`) ?? 0;
      if (v > 0) {
        sum += v;
        n++;
      }
    }
    return n ? sum / n : 0;
  };
  const totalOf = (project: string) => [...logged].filter(([k]) => k.startsWith(`${project}|`)).reduce((s, [, v]) => s + v, 0);

  const terms: DemoPlan["terms"] = {};
  for (const [key, t] of Object.entries(DEMO_TERMS)) {
    const project = DEMO_PROJECTS.find((p) => p.key === key)!;
    const avg = monthlyAverage(key);
    const row = (fromOffset: number, share: number) => {
      const minutes = Math.max(60, Math.round((avg * share) / 300) * 300);
      return {
        from: addMonths(current, Math.max(fromOffset, project.from)),
        minutes,
        feeCents: t.feePerHour === null ? null : Math.round((minutes / 60) * t.feePerHour) * 100,
        rollover: t.rollover,
      };
    };
    terms[key] = [row(project.from, t.share)];
    if (t.change) terms[key].push(row(t.change.from, t.change.share));
  }

  const budgets: DemoPlan["budgets"] = {
    // Over its hours budget.
    rebuild: { minutes: Math.round((totalOf("rebuild") * 0.92) / 600) * 600, feeCents: 4_800_000, starts: addMonths(current, -4), ends: monthEndOf(addMonths(current, 1)), raisedFrom: 0.8 },
    // On track, with room left.
    brand: { minutes: Math.round((totalOf("brand") * 1.8) / 600) * 600, feeCents: 1_200_000, starts: addMonths(current, -3), ends: monthEndOf(addMonths(current, 2)) },
    launch: { minutes: Math.round((totalOf("launch") * 1.4) / 600) * 600, feeCents: null, starts: addMonths(current, -2), ends: monthEndOf(addMonths(current, 1)) },
    // Ended months ago.
    audit: { minutes: Math.round((totalOf("audit") * 1.1) / 600) * 600, feeCents: null, starts: addMonths(current, -11), ends: monthEndOf(addMonths(current, -7)) },
  };

  const billings: DemoPlan["billings"] = [];
  for (const [key, rows] of Object.entries(terms)) {
    for (let m = addMonths(current, -6); m < current; m = addMonths(m, 1)) {
      const t = [...rows].filter((r) => r.from <= m).at(-1);
      if (!t || t.feeCents === null) continue;
      const credit = key === "seo" && m === addMonths(current, -2);
      billings.push({ project: key, month: m, cents: credit ? t.feeCents - 50_000 : t.feeCents, note: credit ? "Credit for a late report" : "" });
    }
  }
  for (let m = addMonths(current, -4); m < current; m = addMonths(m, 1)) billings.push({ project: "rebuild", month: m, cents: 1_200_000, note: "Monthly installment" });
  billings.push({ project: "launch", month: addMonths(current, -1), cents: Math.round(((logged.get(`launch|${addMonths(current, -1)}`) ?? 0) / 60) * 160) * 100, note: "" });

  const contracts: DemoPlan["contracts"] = [
    { project: "seo", starts: addDays(today, -340), ends: addDays(today, 24), renewal: "manual", term: null, notice: 30, owner: "priya", notes: "" },
    { project: "social", starts: addDays(today, -320), ends: addDays(today, 45), renewal: "auto", term: 12, notice: 30, owner: "selene", notes: "Renews for 12 months unless either side gives 30 days' notice." },
    { project: "local", starts: addDays(today, -300), ends: addDays(today, 90), renewal: "manual", term: null, notice: 30, owner: "jonah", notes: "" },
    { project: "analytics", starts: addDays(today, -200), ends: null, renewal: "manual", term: null, notice: 30, owner: null, notes: "" },
    { project: "content", starts: addDays(today, -270), ends: addDays(today, 12), renewal: "manual", term: null, notice: 14, owner: "avery", notes: "" },
  ];

  // AI usage: drafts and research on the content and search work, a few days a week.
  const usage: DemoUsage[] = [];
  for (let d = addMonths(current, -5); d <= today; d = addDays(d, 1)) {
    if (!isWeekday(d) || rand() < 0.45) continue;
    const project = pick(["content", "social", "seo", "launch"]);
    const p = DEMO_PROJECTS.find((x) => x.key === project)!;
    if (monthDiffOf(monthOf(d), current) < p.from) continue;
    const large = rand() < 0.35;
    usage.push({
      project,
      task: project === "seo" ? "Research and audits" : "Content writing",
      date: d,
      model: large ? "large-model" : "small-model",
      input: Math.round((large ? 180_000 : 420_000) * (0.5 + rand())),
      output: Math.round((large ? 24_000 : 60_000) * (0.5 + rand())),
      cached: Math.round((large ? 40_000 : 90_000) * rand()),
      requests: 8 + Math.floor(rand() * 40),
      agent: project === "seo" ? "Research agent" : "Drafting agent",
      note: project === "seo" ? "Competitor summaries" : "First drafts",
      person: project === "seo" ? "priya" : "selene",
    });
  }

  return { today, firstMonth, entries, usage, terms, budgets, billings, contracts, holidays };
}

function monthDiffOf(month: string, current: string): number {
  return (Number(month.slice(0, 4)) - Number(current.slice(0, 4))) * 12 + Number(month.slice(5, 7)) - Number(current.slice(5, 7));
}

/** Model prices for the demo's AI usage, per million tokens, in cents. */
export const DEMO_MODEL_PRICES = [
  { model: "large-model", provider: "Example AI", input: 300, output: 1500, cached: 30 },
  { model: "small-model", provider: "Example AI", input: 80, output: 400, cached: 8 },
];
