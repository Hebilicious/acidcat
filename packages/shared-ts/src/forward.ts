interface Declared {
  readonly id: string;
}

interface Declarations<Capability extends Declared, Event extends Declared> {
  readonly capabilities: readonly Capability[];
  readonly events?: readonly Event[] | undefined;
}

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

const origins = new WeakMap<object, object>();

export function derivedFrom<T extends object>(source: object, derived: T): T {
  origins.set(derived, source);
  return derived;
}

export function isServedFrom(served: object | undefined, declaration: object): boolean {
  let current = served;
  while (current !== undefined) {
    if (current === declaration) return true;
    current = origins.get(current);
  }
  return false;
}
