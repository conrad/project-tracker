import { expect, test } from "vitest";
import { relativeDate } from "./dates.ts";

const now = new Date(2026, 11, 19, 9, 0);

test.each([
  [new Date(2026, 11, 19, 0, 1), "today"],
  [new Date(2026, 11, 19, 9, 5), "today"],
  [new Date(2026, 11, 18, 23, 59), "yesterday"],
  [new Date(2026, 11, 1, 12), "18 days ago"],
  [new Date(2026, 10, 20, 12), "29 days ago"],
  [new Date(2026, 10, 19, 12), "4 weeks ago"],
  [new Date(2026, 9, 27, 12), "7 weeks ago"],
  [new Date(2026, 8, 20, 12), "3 months ago"],
  [new Date(2026, 6, 19, 12), "5 months ago"],
  [new Date(2025, 11, 19, 12), "1 year ago"],
  [new Date(2024, 7, 16, 12), "2 years ago"],
])("%s is %s", (date, expected) => {
  expect(relativeDate(date.toISOString(), now)).toBe(expected);
});
