import { App, Cli } from "@acid-cat/core-effect";

import { statusChanged, statusGet } from "./aircon.ts";
import { FailureOffline } from "./acidcatgen/catalog.ts";
import type { Status } from "./acidcatgen/catalog.ts";

const statusText = ({ power, mode, fan, targetCelsius, roomCelsius }: Status, ui: Cli.Ui) =>
  `${ui.bold(power ? "on" : "off")} · ${mode} · fan ${fan} · target ${targetCelsius}°C · room ${roomCelsius}°C`;

export const output: Cli.Output = {
  default: "auto",
  flags: [
    { names: ["--output", "-o"], values: { human: "human", json: "json" } },
    { names: ["--json"], form: "json" },
  ],
  formats: [
    App.format(statusGet, statusText),
    App.formatFailure(FailureOffline, ({ since }, ui) => `${ui.error("offline")}${since === undefined ? "" : ` since ${since}`}`),
    App.format(statusChanged, statusText),
  ],
};
