import { openDialogOnInput } from "joki-ui/early";
import { isSearchShortcut } from "framework/behaviors";
import { preloadSearchIndex } from "framework/search";

openDialogOnInput({
  control: ".search-button",
  dialog: ".search",
  shortcut: isSearchShortcut,
  opened: (dialog) => {
    dialog.querySelector("input")?.focus();
    preloadSearchIndex();
  },
});
