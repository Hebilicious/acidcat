export function createNativeWebMcpClient() {
  const calls = new Map<string, AbortController>();
  const asObject = (value: unknown): object => (typeof value === "object" && value !== null ? value : {});
  const member = (target: object, key: string): unknown => Reflect.get(target, key);
  const modelContext = () => {
    const context = member(document, "modelContext");
    if (typeof context !== "object" || context === null) {
      throw new Error("document.modelContext is not available. Launch Chromium with --enable-features=WebMCP.");
    }
    return context;
  };
  const getTools = async (): Promise<unknown[]> => {
    const context = modelContext();
    const read = member(context, "getTools");
    if (typeof read !== "function") throw new Error("document.modelContext.getTools is not a function.");
    const listed: unknown = await Reflect.apply(read, context, []);
    return Array.isArray(listed) ? Array.from<unknown>(listed) : [];
  };
  return {
    async tools() {
      return (await getTools()).map((tool) => {
        const entry = asObject(tool);
        const outputSchema = "outputSchema" in entry ? member(entry, "outputSchema") : undefined;
        const annotations = "annotations" in entry ? member(entry, "annotations") : undefined;
        return {
          name: member(entry, "name"),
          description: member(entry, "description"),
          inputSchema: member(entry, "inputSchema"),
          ...(outputSchema === undefined ? {} : { outputSchema }),
          ...(typeof annotations === "object" && annotations !== null ? { annotations } : {}),
        };
      });
    },
    async call(name: string, input: unknown, id?: string) {
      const context = modelContext();
      const executeTool = member(context, "executeTool");
      if (typeof executeTool !== "function") throw new Error("document.modelContext.executeTool is not a function.");
      const found = (await getTools()).find((tool) => member(asObject(tool), "name") === name);
      if (found === undefined) return { missing: true };
      const controller = new AbortController();
      if (id !== undefined) calls.set(id, controller);
      try {
        const raw: unknown = await Reflect.apply(executeTool, context, [found, input, { signal: controller.signal }]);
        const resolved: unknown = typeof raw === "string" ? JSON.parse(raw) : raw;
        return { resolved };
      } catch (error) {
        const hasMembers = typeof error === "object" && error !== null;
        const errorName = hasMembers && "name" in error ? error.name : undefined;
        const message = hasMembers && "message" in error ? error.message : undefined;
        return { rejected: { name: String(errorName), message: String(message) } };
      } finally {
        if (id !== undefined) calls.delete(id);
      }
    },
    cancel(id: string) {
      calls.get(id)?.abort();
    },
  };
}
