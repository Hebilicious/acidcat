interface Declared {
  readonly id: string;
}

interface Declarations<Capability extends Declared, Event extends Declared> {
  readonly capabilities: readonly Capability[];
  readonly events?: readonly Event[] | undefined;
}

/** The capabilities and the events of `declarations` that the application does not have. */
export function undeclared<Capability extends Declared, Event extends Declared>(
  app: Declarations<Declared, Declared>,
  declarations: Declarations<Capability, Event>,
): { readonly capabilities: readonly Capability[]; readonly events: readonly Event[] } {
  const ids = new Set([...app.capabilities, ...(app.events ?? [])].map(({ id }) => id));
  return {
    capabilities: declarations.capabilities.filter(({ id }) => !ids.has(id)),
    events: (declarations.events ?? []).filter(({ id }) => !ids.has(id)),
  };
}
