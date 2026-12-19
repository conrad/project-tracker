export type PlanTask = {
  id: string | null;
  /** Without the ID, link or annotations. */
  title: string;
  done: boolean;
  needs: string[];
  blocked: string | null;
  /** As written in the link. */
  detailsPath: string | null;
  /** 1-based. */
  line: number;
};
export type Milestone = { title: string; tasks: PlanTask[] };
export type PlanWarning = { line: number; message: string };
export type Plan = { milestones: Milestone[]; warnings: PlanWarning[] };

const plainText = (markdown: string) =>
  markdown
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replaceAll("`", "")
    .trim();

/** Splits `text (group)` at the parentheses that close at the end of the text. */
function splitLastGroup(text: string): { before: string; group: string } | null {
  if (!text.endsWith(")")) return null;
  let depth = 0;
  for (let at = text.length - 1; at >= 0; at--) {
    if (text[at] === ")") depth++;
    else if (text[at] === "(" && --depth === 0) {
      return { before: text.slice(0, at), group: text.slice(at + 1, -1) };
    }
  }
  return null;
}

function parseTask(text: string, done: boolean, line: number): PlanTask {
  const [, id = null, body = text] = /^([A-Za-z0-9][\w.-]*): +(.*)$/.exec(text) ?? [];
  const task: PlanTask = { id, title: "", done, needs: [], blocked: null, detailsPath: null, line };
  let rest = body.trim();
  for (;;) {
    const split = splitLastGroup(rest);
    if (!split) break;
    const { before, group } = split;
    const needs = /^needs:? +(.+)$/i.exec(group);
    const blocked = /^blocked: *(.+)$/i.exec(group);
    const wrappedLink = /^\[[^\]]*\]\((.+)\)$/.exec(group);
    const linkText = /\[([^\]]*)\]$/.exec(before);
    if (needs) {
      task.needs = needs[1]!
        .split(",")
        .map((needed) => needed.trim())
        .filter(Boolean);
    } else if (blocked) {
      task.blocked = blocked[1]!.trim();
    } else if (wrappedLink) {
      task.detailsPath = wrappedLink[1]!;
    } else if (linkText) {
      task.detailsPath = group;
      const title = before.slice(0, linkText.index).trim();
      // A link that is the whole title keeps its text.
      rest = title || linkText[1]!;
      if (!title) break;
      continue;
    } else break;
    rest = before.trim();
  }
  task.title = plainText(rest);
  return task;
}

function checkIds(tasks: PlanTask[]): PlanWarning[] {
  const ids = new Set(tasks.map((task) => task.id));
  const seen = new Set<string>();
  const warnings: PlanWarning[] = [];
  for (const { id, needs, line } of tasks) {
    if (id === null) warnings.push({ line, message: "Task has no ID" });
    else if (seen.has(id)) warnings.push({ line, message: `Duplicate ID ${id}` });
    else seen.add(id);
    for (const needed of needs) {
      if (!ids.has(needed)) warnings.push({ line, message: `Unknown ID ${needed} in needs` });
    }
  }
  return warnings;
}

/** Reads the `docs/plan.md` format: a `##` heading per milestone and a top-level checkbox per task. */
export function parsePlan(text: string): Plan {
  const milestones: Milestone[] = [];
  let current: Milestone | null = null;
  let fence: string | null = null;

  text
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .forEach((content, index) => {
      const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(content);
      if (fence !== null) {
        const closes = marker && marker[1]!.startsWith(fence) && marker[2]!.trim() === "";
        if (closes) fence = null;
        return;
      }
      if (marker) {
        fence = marker[1]!;
        return;
      }
      const heading = /^##\s+(.+?)(?:\s+#+)?\s*$/.exec(content);
      if (heading) {
        current = { title: plainText(heading[1]!), tasks: [] };
        milestones.push(current);
        return;
      }
      const checkbox = /^[-*+] +\[([ xX])\] +(.*\S)\s*$/.exec(content);
      if (!checkbox) return;
      if (!current) {
        current = { title: "Tasks", tasks: [] };
        milestones.push(current);
      }
      current.tasks.push(parseTask(checkbox[2]!, checkbox[1] !== " ", index + 1));
    });

  const withTasks = milestones.filter((milestone) => milestone.tasks.length > 0);
  if (withTasks.length === 0) return { milestones: [], warnings: [{ line: 1, message: "No tasks found" }] };
  return { milestones: withTasks, warnings: checkIds(withTasks.flatMap((milestone) => milestone.tasks)) };
}
