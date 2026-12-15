import { describe, expect, it } from "vitest";
import { RETENTION, describeDuration } from "../../src/lib/retention.ts";

describe("describeDuration", () => {
  it("words the durations the privacy page uses", () => {
    expect(describeDuration(RETENTION.session)).toBe("two hours");
    expect(describeDuration(RETENTION.finishedSubmission)).toBe("a year");
    expect(describeDuration(RETENTION.rejectedPhotos)).toBe("a week");
    expect(describeDuration(RETENTION.submissionEmail)).toBe("120 days");
    expect(describeDuration(RETENTION.submissionCounts)).toBe("two days");
    expect(describeDuration(RETENTION.unconfirmedWatch)).toBe("two days");
    expect(describeDuration(RETENTION.contactReply)).toBe("a week");
  });

  it("handles singular and plural units", () => {
    expect(describeDuration(3_600)).toBe("an hour");
    expect(describeDuration(86_400)).toBe("a day");
    expect(describeDuration(14 * 86_400)).toBe("two weeks");
    expect(describeDuration(30 * 86_400)).toBe("30 days");
    expect(describeDuration(2 * 365 * 86_400)).toBe("two years");
  });
});
