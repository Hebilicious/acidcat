export function withId(items: unknown, id: string): unknown {
  return Array.isArray(items) ? items.find((item: unknown) => typeof item === "object" && item !== null && "id" in item && item.id === id) : undefined;
}
