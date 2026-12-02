type Data = Record<string, unknown>;
const isObject = (value: unknown): value is Data => typeof value === "object" && value !== null && !Array.isArray(value);

/** Transform embedded block data without changing unrelated ProseMirror nodes or attributes. */
export function mapRichTextBlocks(node: unknown, visit: (type: string, data: Data, id?: string) => Data): unknown {
  if (!isObject(node)) return node;
  const attrs = node.attrs;
  if (node.type === "xenonBlock" && isObject(attrs) && typeof attrs.blockType === "string" && isObject(attrs.data)) {
    const data = visit(attrs.blockType, attrs.data, typeof attrs.id === "string" ? attrs.id : undefined);
    return data === attrs.data ? node : { ...node, attrs: { ...attrs, data } };
  }
  const original = node.content;
  if (!Array.isArray(original)) return node;
  const content = original.map(child => mapRichTextBlocks(child, visit));
  return content.some((child, i) => child !== original[i]) ? { ...node, content } : node;
}
