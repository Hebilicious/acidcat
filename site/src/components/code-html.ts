import type { VaporDirective } from "vue";
import { onNear } from "../lib/gpu/support.ts";

export interface CodeHtmlSlot {
  readonly slot: string;
  readonly ssr?: boolean;
}

export type CodeHtmlBinding = string | CodeHtmlSlot;

const resolveBinding = (value: CodeHtmlBinding | undefined): { readonly slot: string; readonly ssr: boolean } =>
  typeof value === "string" ? { slot: value, ssr: true } : { slot: value?.slot ?? "", ssr: value?.ssr ?? true };

let loadedHtml: Promise<Readonly<Record<string, string>>> | undefined;
const loadHtml = (): Promise<Readonly<Record<string, string>>> =>
  (loadedHtml ??= import("../components/home-code.data.ts").then((module) => module.data));

const serverHtml = import.meta.env.SSR ? await loadHtml() : undefined;

const mount: VaporDirective<HTMLElement, CodeHtmlBinding> = (element, value) => {
  if (element.childElementCount > 0) return;
  const lifetime = new AbortController();
  const target = element.closest("[data-catalog-screen], .panels, .console-screen") ?? element;
  onNear(target, lifetime.signal, () => {
    void loadHtml().then((html) => {
      const { slot } = resolveBinding(value?.());
      if (!lifetime.signal.aborted) element.innerHTML = html[slot] ?? "";
    });
  });
  return () => lifetime.abort();
};

export const vCodeHtml = Object.assign(mount, {
  getSSRProps: (binding: { readonly value: CodeHtmlBinding }): { readonly innerHTML?: string } => {
    const { slot, ssr } = resolveBinding(binding.value);
    return ssr ? { innerHTML: serverHtml?.[slot] ?? "" } : {};
  },
});
