import { selectTabsOnInput } from "joki-ui/early";

/** Gives every tab group of every page its behavior, with one listener on the document. */
export const listenToTabGroups = (): void => selectTabsOnInput({ list: '.tabs [role="tablist"]' });
