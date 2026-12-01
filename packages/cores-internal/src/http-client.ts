import { callFailure } from "@acid-cat/spec-ts";

export const MAXIMUM_ANSWER_BYTES = 64 * 1024 * 1024;

export const notAnAnswer = callFailure("internal", "The server gave an answer that the HTTP surface does not give.");

export const broken = callFailure("internal", "The connection to the server broke.");
