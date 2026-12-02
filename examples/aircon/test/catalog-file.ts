import { readFileSync } from "node:fs";

export const writtenText = readFileSync(new URL("../catalog/aircon.acidcat.json", import.meta.url), "utf-8");
