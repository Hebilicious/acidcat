import { selectTab, selectTabsOnInput } from "joki-ui/early";
import { preloadSearchIndex } from "vaporpress/search";
import { rememberTabPosition, tabChoiceKey } from "../lib/tab-choice.ts";
import { searchModuleHref } from "./search-module.ts";
import { openSearchOnInput } from "./search-input.ts";

const saveChoice = (syncKey: string, value: string): void => {
  try {
    localStorage.setItem(tabChoiceKey(syncKey), value);
  } catch {
    return;
  }
};

selectTabsOnInput({
  list: '.tabs [role="tablist"]',
  loop: true,
  activation: "automatic",
  chosen: (list, value) => {
    const syncKey = list.closest<HTMLElement>(".tabs")?.dataset["syncKey"];
    if (syncKey === undefined) return;
    const restore = rememberTabPosition(list);
    saveChoice(syncKey, value);
    for (const other of document.querySelectorAll<HTMLElement>(`.tabs[data-sync-key="${CSS.escape(syncKey)}"] > .tablist-wrapper > [role="tablist"]`)) selectTab(other, value);
    restore();
  },
});
openSearchOnInput(() => {
  preloadSearchIndex();
  const href = searchModuleHref();
  if (href === undefined) return;
  const link = document.createElement("link");
  link.rel = "modulepreload";
  link.href = href;
  document.head.append(link);
});
