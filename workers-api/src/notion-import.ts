const MAX_BLOCKS = 500;

type NotionObject = Record<string, unknown>;
export type NotionBlockEntry = { block: NotionObject; depth: number };
type ChildrenPage = { results?: unknown; has_more?: unknown; next_cursor?: unknown };
type FetchChildren = (blockId: string, cursor?: string) => Promise<ChildrenPage>;

export async function walkNotionBlocks(blockId: string, fetchChildren: FetchChildren) {
  const entries: NotionBlockEntry[] = [];
  let truncated = false;

  async function walk(parentId: string, depth: number): Promise<void> {
    if (entries.length >= MAX_BLOCKS) { truncated = true; return; }
    let cursor: string | undefined;
    do {
      const response = await fetchChildren(parentId, cursor);
      const results = Array.isArray(response.results) ? response.results : [];
      for (const candidate of results) {
        if (entries.length >= MAX_BLOCKS) { truncated = true; return; }
        if (!candidate || typeof candidate !== "object") continue;
        const block = candidate as NotionObject;
        entries.push({ block, depth });
        if (entries.length >= MAX_BLOCKS) { truncated = true; return; }
        if (block.has_children === true && typeof block.id === "string") await walk(block.id, depth + 1);
        if (truncated) return;
      }
      cursor = response.has_more === true && typeof response.next_cursor === "string"
        ? response.next_cursor
        : undefined;
    } while (cursor);
  }

  await walk(blockId, 0);
  return { entries, truncated };
}

function object(value: unknown): NotionObject {
  return value && typeof value === "object" ? value as NotionObject : {};
}

function richText(payload: NotionObject): NotionObject[] {
  return Array.isArray(payload.rich_text)
    ? payload.rich_text.filter((item): item is NotionObject => Boolean(item) && typeof item === "object")
    : [];
}

function plain(items: NotionObject[]): string {
  return items.map((item) => typeof item.plain_text === "string" ? item.plain_text : "").join("");
}

function markdown(items: NotionObject[]): string {
  return items.map((item) => {
    const text = typeof item.plain_text === "string" ? item.plain_text : "";
    if (!text) return text;
    const annotations = object(item.annotations);
    if (annotations.code === true) return `\`${text}\``;
    if (annotations.bold === true) return `**${text}**`;
    return text;
  }).join("");
}

export function renderNotionBlocks(entries: NotionBlockEntry[]): string {
  return entries.flatMap(({ block, depth }) => {
    const type = typeof block.type === "string" ? block.type : "";
    const payload = object(block[type]);
    const text = richText(payload);
    const indent = "  ".repeat(depth);
    switch (type) {
      case "paragraph": case "toggle": {
        const line = markdown(text); return [depth > 0 ? `${indent}${line}` : line];
      }
      case "heading_1": return [`# ${plain(text)}`];
      case "heading_2": return [`## ${plain(text)}`];
      case "heading_3": return [`### ${plain(text)}`];
      case "bulleted_list_item": return [`${indent}- ${plain(text)}`];
      case "numbered_list_item": return [`${indent}1. ${plain(text)}`];
      case "quote": return [`${indent}> ${plain(text)}`];
      case "code": return [`\`\`\`${typeof payload.language === "string" ? payload.language : ""}\n${plain(text)}\n\`\`\``];
      case "divider": return ["---"];
      case "to_do": return [`${indent}- [${payload.checked === true ? "x" : " "}] ${plain(text)}`];
      default: return type ? [`[unsupported:${type}]`] : [];
    }
  }).join("\n\n").trim();
}

export function notionPageTitle(page: NotionObject): string {
  const properties = object(page.properties);
  for (const value of Object.values(properties)) {
    const property = object(value);
    if (property.type === "title") {
      const title = Array.isArray(property.title)
        ? plain(property.title.filter((item): item is NotionObject => Boolean(item) && typeof item === "object"))
        : "";
      return title || "Untitled";
    }
  }
  return "Untitled";
}
