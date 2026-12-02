// v-model writes the value of its ref into the field when the component hydrates.
export const fieldValueBeforeHydration = (selector: string): string | undefined =>
  import.meta.env.SSR ? undefined : (document.querySelector<HTMLInputElement>(selector)?.value ?? undefined);
