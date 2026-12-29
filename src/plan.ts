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

/** Longer lines aren't tasks anyone wrote, and are slow to match. */
const MAX_LINE = 2000;

type Open = { line: number; kind: "Code block" | "Comment"; closes: (content: string) => boolean };

/** Whether the line starts a block that Markdown shows as it is, or not at all. */
function opensBlock(content: string, line: number): Open | null {
  // With another backtick after it, three backticks are inline code.
  const fence = /^ {0,3}(`{3,}(?=[^`]*$)|~{3,})/.exec(content)?.[1];
  if (fence) {
    return {
      line,
      kind: "Code block",
      closes: (later) => {
        const marker = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(later)?.[1];
        return marker !== undefined && marker.startsWith(fence);
      },
    };
  }
  if (!/^ {0,3}<!--/.test(content) || content.includes("-->")) return null;
  return { line, kind: "Comment", closes: (later) => later.includes("-->") };
}

/** Reads the `docs/plan.md` format: a `##` heading per milestone and a top-level checkbox per task. */
export function parsePlan(text: string): Plan {
  const milestones: Milestone[] = [];
  const warnings: PlanWarning[] = [];
  let current: Milestone | null = null;
  let open: Open | null = null;
  let indented: number | null = null;

  const endMilestone = () => {
    if (indented !== null && !current?.tasks.length) {
      warnings.push({ line: indented, message: "Indented checkboxes aren't counted as tasks" });
    }
    indented = null;
  };
  const startMilestone = (title: string) => {
    endMilestone();
    current = { title, tasks: [] };
    milestones.push(current);
    return current;
  };

  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  for (const [index, full] of lines.entries()) {
    const line = index + 1;
    if (full.length > MAX_LINE) {
      if (open?.closes(full)) open = null;
      else if (!open && /^(##| ?[-*+] +\[)/.test(full))
        warnings.push({ line, message: "Line is too long to read" });
      continue;
    }
    if (open) {
      if (open.closes(full)) open = null;
      continue;
    }
    open = opensBlock(full, line);
    if (open) continue;

    const content = full.replace(/<!--.*?-->/g, "").trimEnd();
    if (/^##\s/.test(content)) {
      startMilestone(plainText(content.slice(2).trim().replace(/\s#+$/, "")));
      continue;
    }
    const checkbox = /^( *)[-*+] +\[([ xX])\] +(.+)$/.exec(content);
    if (!checkbox) continue;
    // Two spaces or more put it inside the item above.
    if (checkbox[1]!.length > 1) {
      indented ??= line;
      continue;
    }
    (current ?? startMilestone("Tasks")).tasks.push(parseTask(checkbox[3]!, checkbox[2] !== " ", line));
  }
  endMilestone();
  if (open) {
    const message = `${open.kind} is never closed, so nothing after it is read`;
    warnings.push({ line: open.line, message });
  }

  const withTasks = milestones.filter((milestone) => milestone.tasks.length > 0);
  warnings.push(...checkIds(withTasks.flatMap((milestone) => milestone.tasks)));
  if (withTasks.length === 0 && warnings.length === 0) warnings.push({ line: 1, message: "No tasks found" });
  return { milestones: withTasks, warnings: warnings.toSorted((a, b) => a.line - b.line) };
}
