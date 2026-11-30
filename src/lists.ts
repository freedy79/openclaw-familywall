// Parsing of FamilyWall list responses. Field-name fallbacks follow ha-familywall
// (https://github.com/MarcBucher/ha-familywall, MIT), because the API is not stable across lists.

export interface FwList {
  id: string;
  name: string;
  type: string | null;
  rawType: string | null;
}

export interface FwItem {
  id: string;
  text: string;
  completed: boolean;
  quantity: string | null;
  modified: string;
  categoryId: string | null;
  sortIndex: number;
}

export interface FwCategory {
  id: string;
  name: string;
  emoji: string;
  sortIndex: number;
}

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

function str(value: Obj, keys: string[]): string | null {
  for (const key of keys) {
    const v = value[key];
    if (typeof v === "string") return v;
    if (typeof v === "number" && Number.isFinite(v)) return String(v);
  }
  return null;
}

function int(value: unknown, fallback = 0): number {
  const n = typeof value === "number" ? value : typeof value === "string" ? Number.parseInt(value, 10) : NaN;
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
}

function bool(value: unknown): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") return ["true", "1", "yes", "checked", "complete", "completed"].includes(value.toLowerCase());
  return value === 1;
}

export function normalizeListType(raw: string | null): string | null {
  if (!raw) return null;
  const upper = raw.toUpperCase();
  if (upper.startsWith("SHOPPING")) return "shopping";
  if (upper.startsWith("TODO")) return "todo";
  return raw.toLowerCase();
}

export function parseLists(result: unknown): FwList[] {
  let entries: unknown = result;
  if (isObj(result)) {
    entries = ["lists", "taskLists", "tasklists", "results"].map((k) => result[k]).find(Array.isArray) ?? [];
  }
  if (!Array.isArray(entries)) return [];
  const lists: FwList[] = [];
  for (const entry of entries) {
    if (!isObj(entry)) continue;
    const id = str(entry, ["metaId", "taskListId", "listId", "id"]);
    const name = str(entry, ["name", "title"]);
    if (!id || name === null) continue;
    const rawType = str(entry, ["type", "taskListType"]);
    lists.push({ id, name, type: normalizeListType(rawType), rawType });
  }
  return lists;
}

export function parseItems(result: unknown): FwItem[] {
  let values: unknown = [];
  if (Array.isArray(result)) {
    values = result;
  } else if (isObj(result)) {
    const meta = result.list ?? result.taskList ?? result;
    for (const key of ["items", "tasks", "listItems"]) {
      if (Array.isArray(result[key])) {
        values = result[key];
        break;
      }
      if (isObj(meta) && Array.isArray(meta[key])) {
        values = meta[key];
        break;
      }
    }
  }
  if (!Array.isArray(values)) return [];
  const items: FwItem[] = [];
  for (const value of values) {
    if (!isObj(value)) continue;
    const id = str(value, ["metaId", "taskId", "id"]);
    const text = str(value, ["text", "name", "title"]);
    if (!id || text === null) continue;
    const completionKey = ["complete", "completed", "checked", "isChecked"].find((k) => k in value);
    const quantity = value.quantity;
    items.push({
      id,
      text,
      completed: completionKey ? bool(value[completionKey]) : false,
      quantity:
        (typeof quantity === "string" || typeof quantity === "number") && quantity !== "" ? String(quantity) : null,
      modified: str(value, ["modifDate", "lastActionDate", "creationDate"]) ?? "",
      categoryId: str(value, ["taskCategoryId"]) || null,
      sortIndex: int(value.sortingIndex),
    });
  }
  return items;
}

export function parseCategories(result: unknown, listId: string): FwCategory[] {
  if (!Array.isArray(result)) return [];
  const categories: FwCategory[] = [];
  for (const value of result) {
    if (!isObj(value)) continue;
    const hidden = value.hiddenByTaskList;
    if (Array.isArray(hidden) && hidden.includes(listId)) continue;
    const id = str(value, ["metaId", "id"]);
    const name = str(value, ["name"]);
    if (!id || name === null) continue;
    const perList = isObj(value.sortingIndexByTaskList) ? value.sortingIndexByTaskList : {};
    categories.push({
      id,
      name,
      emoji: str(value, ["emoji"]) ?? "",
      sortIndex: int(perList[listId] ?? value.initialSortingIndex),
    });
  }
  return categories.sort((a, b) => a.sortIndex - b.sortIndex);
}

// Open items grouped by category order (uncategorized first), then by drag&drop position (higher = higher up).
export function orderItems(items: FwItem[], categories: FwCategory[]): FwItem[] {
  const rank = new Map(categories.map((c, i) => [c.id, i + 1]));
  const open = items
    .filter((i) => !i.completed)
    .sort((a, b) => (rank.get(a.categoryId ?? "") ?? 0) - (rank.get(b.categoryId ?? "") ?? 0) || b.sortIndex - a.sortIndex);
  const done = items.filter((i) => i.completed).sort((a, b) => b.modified.localeCompare(a.modified));
  return [...open, ...done];
}

// Resolves a list by id, exact name, or type keyword ("shopping"/"einkauf", "todo"/"aufgaben").
export function resolveList(lists: FwList[], ref: string): FwList {
  const needle = ref.trim().toLowerCase();
  const typeAlias: Record<string, string> = {
    shopping: "shopping",
    einkauf: "shopping",
    einkaufsliste: "shopping",
    todo: "todo",
    "to-do": "todo",
    aufgaben: "todo",
  };
  const match =
    lists.find((l) => l.id === ref) ??
    lists.find((l) => l.name.trim().toLowerCase() === needle) ??
    (typeAlias[needle] ? lists.find((l) => l.type === typeAlias[needle]) : undefined);
  if (!match) {
    throw new Error(`Unknown FamilyWall list "${ref}". Available: ${lists.map((l) => l.name).join(", ") || "none"}.`);
  }
  return match;
}

export function resolveCategory(categories: FwCategory[], ref: string): FwCategory {
  const needle = ref.trim().toLowerCase();
  const match = categories.find((c) => c.id === ref) ?? categories.find((c) => c.name.trim().toLowerCase() === needle);
  if (!match) {
    throw new Error(
      `Unknown category "${ref}". Available: ${categories.map((c) => c.name).join(", ") || "none"}.`,
    );
  }
  return match;
}
