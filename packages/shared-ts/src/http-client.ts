import { callFailure } from "@acid-cat/spec-ts";
import type { CallFailure } from "@acid-cat/spec-ts";

export const MAXIMUM_ANSWER_BYTES = 64 * 1024 * 1024;

export const notAnAnswer = callFailure("internal", "The server gave an answer that the HTTP surface does not give.");

export const broken = callFailure("internal", "The connection to the server broke.");

export const OBSERVE_RETRY_BASE_MS = 250;

export const OBSERVE_RETRY_MAX_MS = 5_000;

export const isRetryableObserveFailure = (failure: CallFailure): boolean =>
  failure.kind === "unavailable" || (failure.kind === "internal" && failure.message === broken.message);

const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

export function invalidHeaderMessage(name: string): string {
  return `The header ${HEADER_NAME.test(name) ? name : "with that name"} is not valid.`;
}

export function appendHeaderEntries(target: Headers, entries: Readonly<Record<string, string>>): string | undefined {
  for (const [name, value] of Object.entries(entries)) {
    try {
      target.append(name, value);
    } catch {
      return invalidHeaderMessage(name);
    }
  }
  return undefined;
}

export function serverBase(url: string): string {
  if (!URL.canParse(url)) throw new Error("The URL of the server is not a URL.");
  const parsed = new URL(url);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("The URL of the server is not an http or https URL.");
  if (parsed.search !== "" || parsed.hash !== "") throw new Error("The URL of the server must not have a query or a fragment.");
  if (parsed.username !== "" || parsed.password !== "") throw new Error("The URL of the server must not have a user name or a password. Give them in a header.");
  return `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, "");
}
