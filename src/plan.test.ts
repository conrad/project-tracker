import { expect, test } from "vitest";
import { parsePlan } from "./plan.ts";

const EXAMPLE = `# Plan

## M0: Foundation
- [x] M0-01: Docs, scaffold and CI

## M1: Local explorer
- [x] M1-01: Synthetic session fixtures
- [ ] M1-02: Path tree ([details](plan/m1/m1-02-path-tree.md))
- [ ] M1-03: Conversion view (needs M1-02)
- [ ] M1-04: Choose hosting (blocked: waiting on pricing)
`;

const tasks = (text: string) => parsePlan(text).milestones.flatMap((milestone) => milestone.tasks);

test("reads milestones and tasks from the documented example", () => {
  const plan = parsePlan(EXAMPLE);
  expect(plan.warnings).toEqual([]);
  expect(plan.milestones.map((m) => [m.title, m.tasks.length])).toEqual([
    ["M0: Foundation", 1],
    ["M1: Local explorer", 4],
  ]);
  expect(plan.milestones[0]?.tasks[0]).toEqual({
    id: "M0-01",
    title: "Docs, scaffold and CI",
    done: true,
    needs: [],
    blocked: null,
    detailsPath: null,
    line: 4,
  });
  expect(plan.milestones[1]?.tasks.slice(1)).toMatchObject([
    { id: "M1-02", title: "Path tree", done: false, detailsPath: "plan/m1/m1-02-path-tree.md" },
    { id: "M1-03", title: "Conversion view", needs: ["M1-02"] },
    { id: "M1-04", title: "Choose hosting", blocked: "waiting on pricing" },
  ]);
});

test.each([
  "- [ ] A1: X (needs A2, A3) (blocked: cost (Q3))",
  "- [ ] A1: X (blocked: cost (Q3)) (needs A2, A3)",
  "- [ ] A1: X (blocked: cost (Q3)) ([details](a.md)) (needs A2,A3)",
])("reads annotations in any order: %s", (line) => {
  expect(tasks(line)[0]).toMatchObject({ title: "X", needs: ["A2", "A3"], blocked: "cost (Q3)" });
});

test("keeps other parentheses in the title", () => {
  expect(tasks("- [ ] A1: Harness (`run`, `list`)")[0]).toMatchObject({ title: "Harness (run, list)" });
});

test("reads a link without parentheses around it, and one that is the whole title", () => {
  expect(tasks("- [ ] A1: X [spec](b.md)")[0]).toMatchObject({ title: "X", detailsPath: "b.md" });
  expect(tasks("- [ ] A1: [X](b.md)")[0]).toMatchObject({ title: "X", detailsPath: "b.md" });
});

test("ignores headings without tasks, and deeper headings don't end a milestone", () => {
  const plan = parsePlan("## Notes\ntext\n## M1: A\n- [ ] A1: X\n### Part\ntext\n- [ ] A2: Y\n");
  expect(plan.milestones.map((m) => [m.title, m.tasks.length])).toEqual([["M1: A", 2]]);
});

test("ignores indented checkboxes", () => {
  expect(tasks("- [ ] A1: X\n  - [x] A2: note\n\t- [x] A3: note\n")).toHaveLength(1);
});

test.each(["```", "~~~", "````"])("ignores checkboxes and headings inside a %s fence", (fence) => {
  const plan = parsePlan(
    `## M1: A\n- [ ] A1: X\n${fence}markdown\n## M9: No\n- [x] A9: No\n${fence}\n- [ ] A2: Y\n`,
  );
  expect(plan.milestones.map((m) => m.title)).toEqual(["M1: A"]);
  expect(plan.milestones[0]?.tasks.map((t) => t.id)).toEqual(["A1", "A2"]);
});

test("a shorter or different fence doesn't close a fence", () => {
  expect(tasks("````\n```\n~~~\n- [x] A9: No\n````\n- [ ] A1: X")).toHaveLength(1);
});

test("Windows line endings and a capital X read the same", () => {
  const windows = EXAMPLE.replaceAll("\n", "\r\n").replaceAll("[x]", "[X]");
  expect(parsePlan(windows)).toEqual(parsePlan(EXAMPLE));
});

test("a byte order mark doesn't hide the first line", () => {
  expect(tasks("\uFEFF- [ ] A1: X")).toHaveLength(1);
});

test("accepts short and suffixed IDs", () => {
  expect(tasks("- [ ] 0: A\n* [ ] S: B\n+ [ ] M1-02a: C").map((t) => t.id)).toEqual(["0", "S", "M1-02a"]);
});

test("puts tasks before any heading in a milestone called Tasks", () => {
  expect(parsePlan("- [ ] A1: X\n## M1: A\n- [ ] A2: Y").milestones.map((m) => m.title)).toEqual([
    "Tasks",
    "M1: A",
  ]);
});

test("warns about a task with no ID but still counts it", () => {
  const plan = parsePlan("## M1: A\n- [x] Just do it\n");
  expect(plan.milestones[0]?.tasks[0]).toMatchObject({ id: null, title: "Just do it", done: true });
  expect(plan.warnings).toEqual([{ line: 2, message: "Task has no ID" }]);
});

test("warns about duplicate IDs and unknown needs, in line order", () => {
  expect(parsePlan("- [ ] M1-01: A (needs M9-09)\n- [ ] M1-01: B").warnings).toEqual([
    { line: 1, message: "Unknown ID M9-09 in needs" },
    { line: 2, message: "Duplicate ID M1-01" },
  ]);
});

test.each(["", "# Plan\n\nSome prose.\n"])("warns when there are no tasks", (text) => {
  expect(parsePlan(text)).toEqual({ milestones: [], warnings: [{ line: 1, message: "No tasks found" }] });
});

test("inline code that starts with three backticks doesn't open a fence", () => {
  expect(tasks("- [x] A1: X\n```pnpm test``` first\n- [ ] A2: Y")).toHaveLength(2);
});

test("warns about a fence or comment that is never closed", () => {
  expect(parsePlan("- [ ] A1: X\n```\n- [ ] A2: Y").warnings).toEqual([
    { line: 2, message: "Code block is never closed, so nothing after it is read" },
  ]);
  expect(parsePlan("- [ ] A1: X\n<!-- later\n- [ ] A2: Y").warnings).toEqual([
    { line: 2, message: "Comment is never closed, so nothing after it is read" },
  ]);
});

test("ignores tasks and headings inside comments, and keeps line numbers right", () => {
  const plan = parsePlan("<!-- generated -->\n- [ ] A1: X\n<!--\n## Old\n- [x] A9: No\n-->\n- [ ] A2: Y");
  expect(plan.milestones).toMatchObject([{ title: "Tasks", tasks: [{ id: "A1" }, { id: "A2", line: 7 }] }]);
  expect(plan.warnings).toEqual([]);
});

test("a comment marker inside a fence, or a fence inside a comment, is just text", () => {
  expect(tasks("```\n<!--\n```\n- [ ] A1: X")).toHaveLength(1);
  expect(tasks("<!--\n```\n-->\n- [ ] A1: X")).toHaveLength(1);
});

test("leaves a comment out of a task's title", () => {
  expect(tasks("- [ ] A1: X (needs A2) <!-- note -->\n- [ ] A2: Y")[0]).toMatchObject({
    title: "X",
    needs: ["A2"],
  });
});

test("counts a checkbox indented by one space, as Markdown does", () => {
  expect(tasks("- [x] A1: X\n - [ ] A2: Y")).toHaveLength(2);
});

test("warns when a milestone's only checkboxes are indented", () => {
  expect(parsePlan("## M1: A\n  - [ ] A1: X\n## M2: B\n- [ ] B1: Y\n  - [ ] note").warnings).toEqual([
    { line: 2, message: "Indented checkboxes aren't counted as tasks" },
  ]);
});

test("skips lines too long to be a task, and says so", () => {
  const long = `- [ ] A2: ${"x".repeat(2100)}`;
  const plan = parsePlan(`- [ ] A1: X\n${long}\n${"prose ".repeat(500)}`);
  expect(plan.milestones[0]?.tasks).toHaveLength(1);
  expect(plan.warnings).toEqual([{ line: 2, message: "Line is too long to read" }]);
});

test.each([
  ["brackets", `- [ ] A: ${"[".repeat(60_000)} (x)`],
  ["spaces after a task", `- [ ] A${" ".repeat(60_000)}x`],
  ["spaces in a heading", `## A${" ".repeat(60_000)}x`],
  ["hashes in a heading", `## A ${"# ".repeat(30_000)}x`],
  ["many awkward lines", `- [ ] A: ${"[(".repeat(900)} (x)\n`.repeat(34)],
])("a hostile plan is read quickly: %s", (_, text) => {
  const started = performance.now();
  parsePlan(text);
  expect(performance.now() - started).toBeLessThan(200);
});
