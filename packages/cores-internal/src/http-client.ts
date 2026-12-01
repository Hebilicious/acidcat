import { callFailure } from "@acid-cat/spec-ts";

/** The largest answer, in bytes, that the HTTP client of a core reads. */
export const MAXIMUM_ANSWER = 64 * 1024 * 1024;

export const notAnAnswer = callFailure("internal", "The server gave an answer that the HTTP surface does not give.");

export const broken = callFailure("internal", "The connection to the server broke.");
