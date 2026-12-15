import {
  formatSupportSchedule,
  getMinimumAssessmentDeadline,
  getMinimumSupportDateTime,
  isFutureSupportDateTime,
} from "@/lib/utils/support-schedule";

describe("support scheduling in Eastern time", () => {
  it("rejects an earlier time on the same date and permits the next minute", () => {
    const now = new Date("2026-09-12T16:00:20.000Z"); // 12:00:20 PM EDT

    expect(getMinimumSupportDateTime(now)).toBe("2026-09-12T12:01");
    expect(isFutureSupportDateTime("2026-09-12T10:00", now)).toBe(false);
    expect(isFutureSupportDateTime("2026-09-12T12:00", now)).toBe(false);
    expect(isFutureSupportDateTime("2026-09-12T12:01", now)).toBe(true);
    expect(isFutureSupportDateTime("2026-09-13T09:00", now)).toBe(true);
  });

  it("rolls over to the next Eastern day", () => {
    const now = new Date("2026-09-13T03:59:30.000Z"); // 11:59:30 PM EDT

    expect(getMinimumSupportDateTime(now)).toBe("2026-09-13T00:00");
    expect(isFutureSupportDateTime("2026-09-12T23:59", now)).toBe(false);
    expect(isFutureSupportDateTime("2026-09-13T00:00", now)).toBe(true);
  });

  it("rejects malformed dates and keeps the deadline after the received time", () => {
    const now = new Date("2026-09-12T16:00:20.000Z");

    expect(isFutureSupportDateTime("2026-09-31T13:00", now)).toBe(false);
    expect(isFutureSupportDateTime("2026-09-12T25:00", now)).toBe(false);
    expect(getMinimumAssessmentDeadline("2026-09-12T14:00", now)).toBe("2026-09-12T14:01");
    expect(getMinimumAssessmentDeadline("2026-09-12T10:00", now)).toBe("2026-09-12T12:01");
  });
});

describe("Technical Support display time zone", () => {
  it("uses the selected zone across midnight and keeps the entered time in emails", () => {
    const now = new Date("2026-09-12T18:29:20Z");
    const zone = "Asia/Kolkata";
    expect(getMinimumSupportDateTime(now, zone)).toBe("2026-09-13T00:00");
    expect(isFutureSupportDateTime("2026-09-12T23:59", now, zone)).toBe(false);
    expect(isFutureSupportDateTime("2026-09-12T23:59", now, "America/Los_Angeles")).toBe(true);
    expect(formatSupportSchedule("2026-09-13T09:15", zone)).toMatch(/Sep 13, 2026 at 9:15 AM (GMT\+5:30|IST)/);
  });

  it("skips nonexistent times and labels summer and winter correctly", () => {
    const now = new Date("2026-03-01T00:00:00Z");
    const zone = "America/New_York";
    expect(isFutureSupportDateTime("2026-03-08T02:15", now, zone)).toBe(false);
    expect(getMinimumAssessmentDeadline("2026-03-08T01:59", now, zone)).toBe("2026-03-08T03:00");
    expect(formatSupportSchedule("2026-07-12T14:30", zone)).toContain("2:30 PM EDT");
    expect(formatSupportSchedule("2026-12-12T14:30", zone)).toContain("2:30 PM EST");
    expect(formatSupportSchedule("2026-11-01T01:30", zone)).toContain("1:30 AM EDT");
  });
});
