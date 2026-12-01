import { describe, expect, it } from "vitest";
import {
  addMonthsClamped,
  contractEnd,
  contractStatus,
  daysUntil,
  deadlineText,
  nextDecisionDate,
  noticeDeadline,
  renewalGroup,
  renewalStart,
  type ContractDates,
} from "./contracts";

const c = (over: Partial<ContractDates> = {}): ContractDates => ({
  startsOn: "2026-04-01",
  endsOn: "2027-03-31",
  renewal: "manual",
  noticeDays: 30,
  ...over,
});

describe("dates", () => {
  it("adds months and clamps to the month end", () => {
    expect(addMonthsClamped("2026-01-31", 1)).toBe("2026-02-28");
    expect(addMonthsClamped("2028-01-31", 1)).toBe("2028-02-29");
    expect(addMonthsClamped("2028-02-29", 12)).toBe("2029-02-28");
    expect(addMonthsClamped("2026-11-15", 3)).toBe("2027-02-15");
  });

  it("ends a contract the day before the same date a term later", () => {
    expect(contractEnd("2026-04-01", 12)).toBe("2027-03-31");
    expect(contractEnd("2027-03-01", 12)).toBe("2028-02-29");
    expect(contractEnd("2026-01-31", 1)).toBe("2026-02-27");
    expect(contractEnd("2026-12-01", 1)).toBe("2026-12-31");
  });

  it("starts a renewal the day after the end date", () => {
    expect(renewalStart("2027-02-28")).toBe("2027-03-01");
    expect(renewalStart("2028-02-28")).toBe("2028-02-29");
    expect(renewalStart("2026-12-31")).toBe("2027-01-01");
  });

  it("puts the notice deadline notice_days before the end", () => {
    expect(noticeDeadline(c())).toBe("2027-03-01");
    expect(noticeDeadline(c({ endsOn: "2028-03-30", noticeDays: 30 }))).toBe("2028-02-29");
    expect(noticeDeadline(c({ endsOn: "2027-03-31", noticeDays: 0 }))).toBe("2027-03-31");
    expect(noticeDeadline(c({ endsOn: null }))).toBeNull();
  });

  it("counts days between dates across a leap day", () => {
    expect(daysUntil("2028-02-28", "2028-03-01")).toBe(2);
    expect(daysUntil("2027-02-28", "2027-03-01")).toBe(1);
    expect(daysUntil("2026-12-01", "2026-11-30")).toBe(-1);
  });
});

describe("contractStatus", () => {
  // Deadline 2027-03-01, end 2027-03-31.
  it("is active more than 30 days before the notice deadline", () => {
    expect(contractStatus(c(), "2027-01-29")).toBe("active");
  });
  it("is notice_due_soon from 30 days before the deadline through the deadline day", () => {
    expect(contractStatus(c(), "2027-01-30")).toBe("notice_due_soon");
    expect(contractStatus(c(), "2027-03-01")).toBe("notice_due_soon");
  });
  it("is notice_overdue for manual after the deadline through the end date", () => {
    expect(contractStatus(c(), "2027-03-02")).toBe("notice_overdue");
    expect(contractStatus(c(), "2027-03-31")).toBe("notice_overdue");
  });
  it("is expired the day after the end date", () => {
    expect(contractStatus(c(), "2027-04-01")).toBe("expired");
    expect(contractStatus(c({ renewal: "none" }), "2027-04-01")).toBe("expired");
  });
  it("is ending_soon for none within 30 days of the end, and notice_overdue before that", () => {
    const none = c({ renewal: "none", noticeDays: 60 }); // deadline 2027-01-30
    expect(contractStatus(none, "2027-02-15")).toBe("notice_overdue");
    expect(contractStatus(none, "2027-02-28")).toBe("notice_overdue");
    expect(contractStatus(none, "2027-03-01")).toBe("ending_soon");
    expect(contractStatus(none, "2027-03-31")).toBe("ending_soon");
  });
  it("is auto_renews for auto after the deadline, including after the end date", () => {
    const auto = c({ renewal: "auto", renewalTermMonths: 12 });
    expect(contractStatus(auto, "2027-03-01")).toBe("notice_due_soon");
    expect(contractStatus(auto, "2027-03-02")).toBe("auto_renews");
    expect(contractStatus(auto, "2027-04-01")).toBe("auto_renews");
  });
  it("is active with no end date", () => {
    expect(contractStatus(c({ endsOn: null }), "2030-01-01")).toBe("active");
  });
  it("is active before a leap-day deadline window opens", () => {
    const leap = c({ endsOn: "2028-03-30", noticeDays: 30 }); // deadline 2028-02-29
    expect(contractStatus(leap, "2028-01-29")).toBe("active");
    expect(contractStatus(leap, "2028-01-30")).toBe("notice_due_soon");
    expect(contractStatus(leap, "2028-03-01")).toBe("notice_overdue");
  });
});

describe("decision date and group", () => {
  it("is the deadline until it passes, then the end date", () => {
    expect(nextDecisionDate(c(), "2027-02-01")).toBe("2027-03-01");
    expect(nextDecisionDate(c(), "2027-03-02")).toBe("2027-03-31");
    expect(nextDecisionDate(c({ endsOn: null }), "2027-03-02")).toBeNull();
  });
  it("groups by status and days to the decision", () => {
    expect(renewalGroup(c(), "2027-03-02")).toBe("overdue");
    expect(renewalGroup(c(), "2027-04-02")).toBe("overdue");
    expect(renewalGroup(c(), "2027-02-01")).toBe("next_30");
    expect(renewalGroup(c(), "2027-01-30")).toBe("next_30");
    expect(renewalGroup(c(), "2027-01-29")).toBe("next_90");
    expect(renewalGroup(c(), "2026-12-01")).toBe("next_90");
    expect(renewalGroup(c(), "2026-11-30")).toBe("later");
    expect(renewalGroup(c({ endsOn: null }), "2026-11-30")).toBe("no_end");
    expect(renewalGroup(c({ renewal: "auto", renewalTermMonths: 12 }), "2027-03-10")).toBe("next_30");
  });
});

describe("deadlineText", () => {
  it("writes the deadline in words with the days left", () => {
    expect(deadlineText(c(), "2026-11-29")).toBe("Notice due by March 1, 2027, in 92 days");
    expect(deadlineText(c(), "2027-02-28")).toBe("Notice due by March 1, 2027, tomorrow");
    expect(deadlineText(c(), "2027-03-01")).toBe("Notice due today, March 1, 2027");
    expect(deadlineText(c(), "2027-03-04")).toBe("Notice was due March 1, 2027, 3 days ago");
    expect(deadlineText(c({ endsOn: null }), "2027-03-04")).toBe("No end date");
  });
});
