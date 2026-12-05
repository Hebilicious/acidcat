import { openDialogOnInput } from "joki-ui/early";
import { isSearchShortcut } from "vaporpress/behaviors";
import { preloadSearchIndex } from "vaporpress/search";

openDialogOnInput({
  control: ".search-button",
  dialog: ".search",
  shortcut: isSearchShortcut,
  opened: (dialog) => {
    dialog.querySelector("input")?.focus();
    preloadSearchIndex();
  },
});
