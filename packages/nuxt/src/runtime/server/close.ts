import { closeAcidCatServer } from "#acid-cat/server";

interface CloseableNitroApp {
  readonly hooks: {
    hook(name: "close", listener: () => Promise<void> | void): void;
  };
}

export default function acidCatClosePlugin(nitroApp: CloseableNitroApp): void {
  nitroApp.hooks.hook("close", () => closeAcidCatServer());
}
