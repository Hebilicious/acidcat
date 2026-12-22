import {
  PUBLIC_ACCESS,
  ALIAS_MESSAGES,
  ATTACHMENT_DEFAULT_MEDIA_TYPE,
  ATTACHMENT_DEFAULT_NAME,
  ATTACHMENT_FORMAT,
  ATTACHMENT_HANDLE_MAX_LENGTH,
  ATTACHMENT_HANDLE_MIN_LENGTH,
  FILTER_HELP,
  FILTER_MESSAGES,
  GENERIC_MESSAGES,
  CALL_FAILURE_KINDS,
  CLI_EXIT_CODES,
  CLI_RESERVED_FLAGS,
  CLI_RESUME_FLAGS,
  CLI_RESUME_FLAG_DESCRIPTIONS,
  CLI_START_MESSAGES,
  HTTP_CAPABILITY_STATE_SUFFIX,
  HTTP_CAPNP_MEDIA_TYPE,
  HTTP_STATUS,
  HTTP_WS_CLOSE_REASON_MAX_BYTES,
  HTTP_WS_PING,
  HTTP_WS_PONG,
  HTTP_WS_PROTECTED_HEADER_PREFIX,
  HTTP_WS_PROTECTED_HEADERS,
  HTTP_WS_REFUSAL_CODE_OFFSET,
  HTTP_WS_SUBPROTOCOL,
  MCP_ATTACHMENT_SCHEME,
  MCP_EVENT_ERRORS,
  MCP_EVENTS_EXTENSION,
  MCP_HEARTBEAT_MAX_MS,
  MCP_HEARTBEAT_MIN_MS,
  MCP_NAMED_METHODS,
  MCP_PROTOCOL_VERSION,
  MCP_PROTOCOL_VERSION_KEY,
  MCP_REJECTIONS as REJECTIONS,
  MCP_RESOURCE_NOT_FOUND,
  MCP_SKILL_BINARY_MEDIA_TYPE,
  MCP_SKILL_FILE,
  MCP_SKILL_MARKDOWN_MEDIA_TYPE,
  MCP_SKILL_MESSAGES,
  MCP_SKILL_NAME_MAX_LENGTH,
  MCP_SKILL_NAME_PATTERN,
  MCP_SKILL_NOT_FOUND,
  MCP_SKILL_SCHEME,
  MCP_SKILL_TEXT_MEDIA_TYPE,
  MCP_URI_NAMED_METHODS,
  MCP_SERVER_CARD_CACHE_CONTROL,
  MCP_SERVER_CARD_CORS_HEADERS,
  MCP_SERVER_CARD_DESCRIPTION_MAX_LENGTH,
  MCP_SERVER_CARD_MEDIA_TYPE,
  MCP_SERVER_CARD_NAME_MAX_LENGTH,
  MCP_SERVER_CARD_NAME_MIN_LENGTH,
  MCP_SERVER_CARD_NAME_PART_MAX_LENGTH,
  MCP_SERVER_CARD_PATH,
  MCP_SERVER_CARD_SCHEMA,
  MCP_SERVER_CARD_VERSION_MAX_LENGTH,
  MCP_SUBSCRIPTION_ID,
  MCP_TOOL_NAME_MAX_LENGTH,
  MCP_TOOL_NAME_PATTERN,
  MCP_TOOL_NAME_TOO_LONG,
  SSE_MEDIA_TYPE,
} from "./facts.generated.ts";

export {
  ATTACHMENT_DEFAULT_MEDIA_TYPE,
  ATTACHMENT_DEFAULT_NAME,
  ATTACHMENT_FAILURE_TAG,
  ATTACHMENT_FORMAT,
  ATTACHMENT_HANDLE_MAX_LENGTH,
  ATTACHMENT_HANDLE_MIN_LENGTH,
  ATTACHMENT_MAX_BYTES_DEFAULT,
  ATTACHMENT_NAME_HEADER,
  ATTACHMENT_SHA256_HEADER,
  CALL_FAILURE_KINDS,
  CAPNP_ATTACHMENT_CHUNK_BYTES_DEFAULT,
  CAPNP_AUTH_TIMEOUT_MS_DEFAULT,
  CAPNP_EVENT_BUFFER_LIMIT_DEFAULT,
  CAPNP_MAX_BATCH_SIZE,
  CAPNP_MAX_MESSAGE_BYTES_DEFAULT,
  CAPNP_MAX_TIMESTAMP_MS,
  CAPNP_MIN_TIMESTAMP_MS,
  CAPNP_NESTING_LIMIT_DEFAULT,
  CAPNP_TLS_ALPN,
  CAPNP_TRAVERSAL_LIMIT_WORDS_DEFAULT,
  CAPNP_WS_CLOSE_CODES,
  CAPNP_WS_SUBPROTOCOL,
  TLS_HANDSHAKE_TIMEOUT_MS_DEFAULT,
  CAPNP_ZSTD_STREAM_WINDOW_BYTES,
  CAPNP_ZSTD_HEADER_BYTES,
  CAPNP_ZSTD_DELTA_FLAG,
  CAPNP_ZSTD_DELTA_MIN_BYTES,
  CAPNP_ZSTD_DELTA_HASH,
  CAPNP_ZSTD_DELTA_BITS,
  CLI_EXIT_CODES,
  CLI_RESERVED_FLAGS,
  CLI_RESUME_FLAGS,
  CLI_RESUME_FLAG_DESCRIPTIONS,
  CLI_START_MESSAGES,
  CLI_WATCH_EXIT_CODES,
  CORS_CREDENTIAL_HEADERS,
  CORS_EXPOSE_HEADERS,
  HTTP_ATTACHMENTS_CORS_ALLOW_METHODS,
  HTTP_ATTACHMENTS_CORS_DEFAULT_ALLOW_HEADERS,
  HTTP_CAPNP_MEDIA_TYPE,
  HTTP_CORS_ALLOW_METHODS,
  HTTP_CORS_DEFAULT_ALLOW_HEADERS,
  HTTP_CAPABILITIES_STREAM_PATH,
  HTTP_CAPABILITY_STATE_SUFFIX,
  HTTP_CAPABILITY_UPDATE_TYPES,
  HTTP_STATUS,
  HTTP_VERDICT_HEADER,
  HTTP_WS_CLOSE_CODES,
  HTTP_WS_CLOSE_REASON_MAX_BYTES,
  HTTP_WS_INIT_TIMEOUT_MS,
  HTTP_WS_PING,
  HTTP_WS_PONG,
  HTTP_WS_PROTECTED_HEADER_PREFIX,
  HTTP_WS_PROTECTED_HEADERS,
  HTTP_WS_REFUSAL_CODE_OFFSET,
  HTTP_WS_SUBPROTOCOL,
  INTERRUPT_GRACE_MS,
  KEEPALIVE_MS,
  MCP_ATTACHMENT_MAX_READ_BYTES,
  MCP_ATTACHMENT_SCHEME,
  MCP_CORS_ALLOW_METHODS,
  MCP_CORS_DEFAULT_ALLOW_HEADERS,
  MCP_EVENT_ERRORS,
  MCP_EVENTS_EXTENSION,
  MCP_HEADER_MISMATCH,
  MCP_HEARTBEAT_MAX_MS,
  MCP_HEARTBEAT_MIN_MS,
  MCP_MISSING_URI,
  MCP_OAUTH_PATH,
  MCP_PROTOCOL_VERSION,
  MCP_PROTOCOL_VERSION_KEY,
  MCP_SERVER_CARD_CACHE_CONTROL,
  MCP_SERVER_CARD_MEDIA_TYPE,
  MCP_SERVER_CARD_PATH,
  MCP_SERVER_CARD_SCHEMA,
  MCP_SKILL_FILE,
  MCP_SKILL_MAX_BYTES,
  MCP_SKILL_MAX_FILES,
  MCP_SKILL_MESSAGES,
  MCP_SKILL_SCHEME,
  MCP_SKILLS_EXTENSION,
  MCP_SUBSCRIPTION_ID,
  MCP_TOOL_NAME_MAX_LENGTH,
  MCP_TOOL_NAME_PATTERN,
  MCP_TOOL_NAME_TOO_LONG,
  MCP_UNKNOWN_TOOL,
  PUBLIC_ACCESS,
  MISSING_CAPABILITY_MESSAGE,
  SSE_MEDIA_TYPE,
} from "./facts.generated.ts";

export type CallFailureKind = (typeof CALL_FAILURE_KINDS)[number];

export interface CallFailure {
  readonly kind: CallFailureKind;
  readonly message: string;
  readonly retryAfterSeconds?: number | undefined;
}

export interface CallFailureOptions {
  readonly retryAfterSeconds?: number | undefined;
}

export const supportsRetryAfter = (kind: CallFailureKind): boolean => kind === "rate-limited" || kind === "unavailable";

export const normalizeRetryAfterSeconds = (kind: CallFailureKind, seconds: unknown): number | undefined =>
  supportsRetryAfter(kind) && typeof seconds === "number" && Number.isSafeInteger(seconds) && seconds >= 0 ? seconds : undefined;

export function parseRetryAfterHeader(value: string | null | undefined): number | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return undefined;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : undefined;
}

export type Result<Value, Failure> =
  | { readonly ok: true; readonly value: Value; readonly verdict?: "negative" }
  | { readonly ok: false; readonly error: Failure };

export type Outcome<Value, Failure> = Result<Value, Failure> | CallFailure;

export function ok<Value>(value: Value, options: { readonly verdict: "negative" }): Result<Value, never>;
export function ok<Value>(value: Value): Result<Value, never>;
export function ok<Value>(value: Value, options?: { readonly verdict: "negative" }): Result<Value, never> {
  return options?.verdict === "negative" ? { ok: true, value, verdict: "negative" } : { ok: true, value };
}

export const fail = <const Failure extends { readonly _tag: string }>(failure: Failure): Result<never, Failure> => ({ ok: false, error: failure });

export function callFailure(kind: CallFailureKind, message: string, options?: CallFailureOptions): CallFailure {
  const retryAfter = options?.retryAfterSeconds;
  if (retryAfter !== undefined) {
    if (typeof retryAfter !== "number" || !Number.isSafeInteger(retryAfter) || retryAfter < 0) {
      throw new RangeError("retryAfterSeconds must be a non-negative integer.");
    }
    if (supportsRetryAfter(kind)) return { kind, message, retryAfterSeconds: retryAfter };
  }
  return { kind, message };
}

export function normalizeCallFailure(failure: CallFailure): CallFailure {
  const retryAfter = normalizeRetryAfterSeconds(failure.kind, failure.retryAfterSeconds);
  return retryAfter === undefined ? { kind: failure.kind, message: failure.message } : { kind: failure.kind, message: failure.message, retryAfterSeconds: retryAfter };
}

export function callFailureJson(failure: CallFailure): JsonObject {
  const retryAfter = normalizeRetryAfterSeconds(failure.kind, failure.retryAfterSeconds);
  return retryAfter === undefined ? { kind: failure.kind, message: failure.message } : { kind: failure.kind, message: failure.message, retryAfterSeconds: retryAfter };
}

export function parseCallFailure(value: unknown, retryAfterHeader?: string | null): CallFailure | undefined {
  if (!isJsonObject(value) || !isCallFailureKindValue(value["kind"]) || typeof value["message"] !== "string") return undefined;
  const kind = value["kind"];
  const rawRetry = value["retryAfterSeconds"];
  let retryAfter: number | undefined;
  if (rawRetry !== undefined) {
    if (typeof rawRetry !== "number" || !Number.isSafeInteger(rawRetry) || rawRetry < 0) return undefined;
    retryAfter = supportsRetryAfter(kind) ? rawRetry : undefined;
  } else if (supportsRetryAfter(kind)) {
    retryAfter = parseRetryAfterHeader(retryAfterHeader);
  }
  return retryAfter === undefined ? { kind, message: value["message"] } : { kind, message: value["message"], retryAfterSeconds: retryAfter };
}

export const isCallFailure = (outcome: Outcome<unknown, unknown>): outcome is CallFailure => !("ok" in outcome);

/** The JavaScript error for a call failure (spec/surfaces/typescript.md#handles). */
export class CallFailureError extends Error {
  readonly kind: CallFailureKind;
  readonly retryAfterSeconds?: number | undefined;

  constructor(failure: CallFailure) {
    super(failure.message);
    this.kind = failure.kind;
    const retryAfter = normalizeRetryAfterSeconds(failure.kind, failure.retryAfterSeconds);
    if (retryAfter !== undefined) this.retryAfterSeconds = retryAfter;
    this.name = failure.kind === "cancelled" ? "AbortError" : failure.kind === "invalid-input" ? "TypeError" : "Error";
  }
}

/** The kinds of call failure that a subscription can fail with before its first occurrence, in order of precedence. */
export const SUBSCRIBE_FAILURE_KINDS = CALL_FAILURE_KINDS;

export interface Occurrence<Payload = unknown> {
  readonly eventId: string;
  readonly name: string;
  readonly timestamp: string;
  readonly data: Payload;
  readonly cursor?: string;
  readonly truncated?: true;
}

/** What a provider gives for one occurrence. The surface adds `name`, and makes `eventId` and `timestamp` if they are absent. */
export interface Emitted<Payload = unknown> {
  readonly data: Payload;
  readonly eventId?: string;
  readonly timestamp?: string;
  readonly cursor?: string;
  readonly truncated?: true;
}

export interface Resume {
  readonly cursor?: string;
  readonly maxAgeMs?: number;
}

/**
 * The occurrence for an emitted value. `makeId` gives an `eventId` that is unique in the subscription, and `now` gives
 * the time, when the provider gives none.
 */
export function occurrenceOf<Payload>(name: string, emitted: Emitted<Payload>, makeId: () => string, now: () => Date): Occurrence<Payload> {
  return {
    eventId: emitted.eventId ?? makeId(),
    name,
    timestamp: emitted.timestamp ?? now().toISOString(),
    data: emitted.data,
    ...(emitted.cursor === undefined ? {} : { cursor: emitted.cursor }),
    ...(emitted.truncated === true ? { truncated: true } : {}),
  };
}

/** Tell if a value is an occurrence in its JSON form. `data` can be any JSON object. */
export function isOccurrence(value: unknown): value is Occurrence {
  return (
    isJsonObject(value) &&
    typeof value.eventId === "string" &&
    value.eventId.length > 0 &&
    typeof value.name === "string" &&
    isId(value.name) &&
    typeof value.timestamp === "string" &&
    !Number.isNaN(Date.parse(value.timestamp)) &&
    isJsonObject(value.data) &&
    (value.cursor === undefined || typeof value.cursor === "string") &&
    (value.truncated === undefined || value.truncated === true) &&
    Object.keys(value).every((key) => OCCURRENCE_MEMBERS.has(key))
  );
}

const OCCURRENCE_MEMBERS = new Set(["eventId", "name", "timestamp", "data", "cursor", "truncated"]);

export type Availability = { readonly available: true } | { readonly available: false; readonly reason: string };

export const AVAILABLE: Availability = { available: true };

export const unavailable = (reason: string): Availability => ({ available: false, reason });

export const sameAvailability = (left: Availability, right: Availability): boolean =>
  left.available === right.available && (left.available || (!right.available && left.reason === right.reason));

export const ID_PATTERN = /^[a-z][a-z0-9]*(-[a-z0-9]+)*(\.[a-z][a-z0-9]*(-[a-z0-9]+)*)+$/;

export const isId = (id: string): boolean => id.length <= 128 && ID_PATTERN.test(id);

export const commandPath = (id: string): readonly string[] => id.split(".");

export const cliExitCode = (outcome: Outcome<unknown, unknown>): number =>
  isCallFailure(outcome) ? CLI_EXIT_CODES[outcome.kind] : outcome.ok && outcome.verdict !== "negative" ? CLI_EXIT_CODES.value : CLI_EXIT_CODES.failure;

export type CliOutputKind = { readonly kind: "none" } | { readonly kind: "document"; readonly mediaType: string } | { readonly kind: "other" };

/** What the output schema of a capability gives the command line (spec/surfaces/cli.md#documents). */
export function cliOutputKind(output: JsonObject | undefined, types: JsonObject): CliOutputKind {
  if (output === undefined) return { kind: "none" };
  const name = referenceName(output);
  const referred = name === undefined ? undefined : ownMember(types, name);
  const schemas = isJsonObject(referred) ? [output, referred] : [output];
  const declared = schemas.flatMap((schema) => (schema.type === undefined ? [] : [schema.type]));
  const mediaType = schemas.map((schema) => schema.contentMediaType).find((each) => each !== undefined);
  const isString = declared.length > 0 && declared.every((type) => type === "string");
  return typeof mediaType === "string" && isString ? { kind: "document", mediaType } : { kind: "other" };
}

/** What the command line writes for the outcome of a call (spec/surfaces/cli.md#outcomes). */
export type CliWritten = "nothing" | "form" | "document";

export const cliWritten = (outcome: Outcome<unknown, unknown>, output: CliOutputKind): CliWritten =>
  isCallFailure(outcome) || !outcome.ok ? "form" : output.kind === "none" ? "nothing" : output.kind === "document" ? "document" : "form";

/** What the value `-` of the flag of a property reads from standard input (spec/surfaces/cli.md#standard-input). */
export type CliStandardInput = "none" | "document" | "json";

export function cliStandardInput(property: JsonObject, definitions: JsonObject): CliStandardInput {
  const type = cliResolve(property, definitions);
  const takesNoText = isStringEnum(type.enum) || type.type === "boolean" || type.type === "integer" || type.type === "number";
  if (takesNoText || cliRepeatedItems(type, definitions) !== undefined) return "none";
  if (type.type !== "string") return "json";
  return cliOutputKind(property, definitions).kind === "document" ? "document" : "none";
}

/** How the command line sets `limit` on each call of a page output (spec/surfaces/cli.md#pages). */
export type CliPages = { readonly limit: "none" | "any" } | { readonly limit: "up-to"; readonly maximum: number };

/** The pages of a capability, or `undefined` when its output is not a page output (spec/surfaces/cli.md#pages). */
export function cliPages(input: JsonObject | undefined, output: JsonObject | undefined, types: JsonObject): CliPages | undefined {
  if (input === undefined || output === undefined) return undefined;
  const properties = objectOrEmpty(cliResolve(input, types).properties);
  const page = objectOrEmpty(cliResolve(output, types).properties);
  const resolved = (schemas: JsonObject, name: string): JsonObject | undefined => {
    const property = ownMember(schemas, name);
    return isJsonObject(property) ? cliResolve(property, types) : undefined;
  };
  if (resolved(properties, "cursor")?.type !== "string" || resolved(page, "items")?.type !== "array" || ownMember(page, "nextCursor") === undefined) return undefined;
  const limit = resolved(properties, "limit");
  if (limit?.type !== "integer") return { limit: "none" };
  const maximum = limit.maximum;
  return typeof maximum === "number" && Number.isInteger(maximum) && maximum >= 1 ? { limit: "up-to", maximum } : { limit: "any" };
}

function cliPageInput(pages: CliPages, input: unknown, gathered: number): unknown {
  if (!isJsonObject(input) || pages.limit === "none") return input;
  const wanted = input.limit;
  if (wanted === undefined) return pages.limit === "up-to" ? { ...input, limit: pages.maximum } : input;
  if (typeof wanted !== "number") return input;
  const remaining = wanted - gathered;
  return { ...input, limit: pages.limit === "up-to" ? Math.min(remaining, pages.maximum) : remaining };
}

/** The input of the first call of a page output: `input` with the `limit` of one page. */
export const cliFirstPage = (pages: CliPages, input: unknown): unknown => cliPageInput(pages, input, 0);

/** After a page: the value to write, or the input of the next call with the items of the pages so far. */
export type CliPageStep = { readonly last: unknown } | { readonly next: unknown; readonly gathered: readonly unknown[] };

export function cliAfterPage(pages: CliPages, input: unknown, gathered: readonly unknown[], page: unknown): CliPageStep {
  if (!isJsonObject(page)) return { last: page };
  const items = [...gathered, ...arrayOrEmpty(page.items)];
  const wanted = isJsonObject(input) ? input.limit : undefined;
  const reached = pages.limit !== "none" && typeof wanted === "number" && items.length >= wanted;
  if (typeof page.nextCursor !== "string" || reached) return { last: { ...page, items } };
  return { next: { ...objectOrEmpty(cliPageInput(pages, input, items.length)), cursor: page.nextCursor }, gathered: items };
}

/** One filter of the input property `where` (spec/extensions/filters.md). */
export interface Filter {
  readonly field: string;
  readonly op: "=" | "!=";
  readonly values: readonly unknown[];
}

type FilterScalar =
  | { readonly kind: "enum"; readonly values: readonly string[] }
  | { readonly kind: "string" | "integer" | "number" | "boolean" };

function scalarFilterKind(schema: JsonObject, definitions: JsonObject): FilterScalar | undefined {
  const resolved = cliResolve(schema, definitions);
  if (isStringEnum(resolved.enum)) return { kind: "enum", values: resolved.enum };
  if (resolved.type === "string" || resolved.type === "integer" || resolved.type === "number" || resolved.type === "boolean") {
    return { kind: resolved.type };
  }
  return undefined;
}

const isNullSchema = (schema: JsonObject, definitions: JsonObject): boolean => cliResolve(schema, definitions).type === "null";

function filterableScalarKind(schema: JsonObject, definitions: JsonObject): FilterScalar | undefined {
  const base = scalarFilterKind(schema, definitions);
  if (base !== undefined) return base;
  const resolved = cliResolve(schema, definitions);
  if (
    Array.isArray(resolved.enum)
    && resolved.enum.length > 0
    && resolved.enum.every((value: unknown) => typeof value === "string" || value === null)
  ) {
    const strings = resolved.enum.filter((value): value is string => typeof value === "string");
    if (strings.length > 0) return { kind: "enum", values: strings };
  }
  if (Array.isArray(resolved.type) && resolved.type.length === 2 && resolved.type.includes("null")) {
    const other: unknown = resolved.type.find((entry) => entry !== "null");
    if (other === "string" || other === "integer" || other === "number" || other === "boolean") return { kind: other };
  }
  const hasAnyOf = Object.hasOwn(resolved, "anyOf");
  const hasOneOf = Object.hasOwn(resolved, "oneOf");
  const union = hasAnyOf !== hasOneOf ? (hasAnyOf ? resolved.anyOf : resolved.oneOf) : undefined;
  if (Array.isArray(union) && union.length === 2 && isJsonObject(union[0]) && isJsonObject(union[1])) {
    if (isNullSchema(union[0], definitions)) return scalarFilterKind(union[1], definitions);
    if (isNullSchema(union[1], definitions)) return scalarFilterKind(union[0], definitions);
  }
  return undefined;
}

/** Whether an item matches each filter of `where` (spec/extensions/filters.md). With no `where`, each item matches. */
export function whereMatches(where: readonly Filter[] | undefined, item: object): boolean {
  return (where ?? []).every(({ field, op, values }) => {
    const value: unknown = Object.hasOwn(item, field) ? Reflect.get(item, field) : undefined;
    const matched = Array.isArray(value)
      ? value.some((element) => values.some((each) => jsonEqual(each, element)))
      : values.some((each) => jsonEqual(each, value));
    return matched === (op === "=");
  });
}

function jsonEqual(left: unknown, right: unknown): boolean {
  if (Array.isArray(left) && Array.isArray(right)) return left.length === right.length && left.every((each, index) => jsonEqual(each, right[index]));
  if (isJsonObject(left) && isJsonObject(right)) {
    const keys = Object.keys(left);
    return keys.length === Object.keys(right).length && keys.every((key) => Object.hasOwn(right, key) && jsonEqual(left[key], right[key]));
  }
  return left === right;
}

/** A field that a filter flag reads, with its field schema (spec/surfaces/cli.md#filters). */
export interface CliFilterField {
  readonly field: string;
  readonly schema: JsonObject;
  readonly definitions?: JsonObject;
}

/**
 * The filter fields of a property, or `undefined` when the property does not give a filter flag
 * (spec/surfaces/cli.md#filters). `definitions` holds the types that a `$ref` refers to.
 */
export function cliFilterFields(name: string, property: JsonObject, definitions: JsonObject): readonly CliFilterField[] | undefined {
  if (name !== "where") return undefined;
  const array = cliResolve(property, definitions);
  const items = isJsonObject(array.items) ? cliResolve(array.items, definitions) : {};
  const union = items.anyOf ?? items.oneOf;
  if (array.type !== "array" || !Array.isArray(union)) return undefined;
  const fields: CliFilterField[] = [];
  for (const member of union) {
    const properties = objectOrEmpty(cliResolve(objectOrEmpty(member), definitions).properties);
    const field = cliResolve(objectOrEmpty(properties.field), definitions);
    const values = cliResolve(objectOrEmpty(properties.values), definitions);
    const named = typeof field.const === "string" ? field.const : Array.isArray(field.enum) && field.enum.length === 1 && typeof field.enum[0] === "string" ? field.enum[0] : undefined;
    if (named === undefined || values.type !== "array" || !isJsonObject(values.items)) return undefined;
    const schema = cliResolve(values.items, definitions);
    if (filterableScalarKind(schema, definitions) !== undefined) {
      fields.push(Object.keys(definitions).length > 0 ? { field: named, schema, definitions } : { field: named, schema });
    }
  }
  return fields;
}

/** The filter fields of the property `where` of an input schema from `cliInputSchema`, or `undefined` with no filter flag. */
export function cliInputFilterFields(input: JsonObject | undefined): readonly CliFilterField[] | undefined {
  const where = ownMember(objectOrEmpty(input?.properties), "where");
  return isJsonObject(where) ? cliFilterFields("where", where, objectOrEmpty(input?.$defs)) : undefined;
}

const FILTER_OPERATOR = /[!<=>~]+/u;

/**
 * The filters that the values of a filter flag give (spec/surfaces/cli.md#filters), or the error of the first value that
 * is not valid. `values` are the values of the flag, in the order of the flags.
 */
export function cliFilters(values: readonly string[], fields: readonly CliFilterField[]): { readonly filters: readonly unknown[] } | { readonly error: string } {
  const array = cliJsonArray(values);
  if (array !== undefined) return { filters: array };
  const filters: Filter[] = [];
  for (const text of values) {
    const read = cliFilter(text, fields);
    if ("error" in read) return read;
    filters.push(read.filter);
  }
  return { filters };
}

function cliFilter(text: string, fields: readonly CliFilterField[]): { readonly filter: Filter } | { readonly error: string } {
  const operator = FILTER_OPERATOR.exec(text);
  if (operator === null) return { error: filled(FILTER_MESSAGES.noOperator, { filter: text }) };
  const op = operator[0];
  const field = text.slice(0, operator.index);
  const list = text.slice(operator.index + op.length);
  if (op !== "=" && op !== "!=") return { error: filled(FILTER_MESSAGES.otherOperator, { filter: text, operator: op, field }) };
  const known = fields.find((each) => each.field === field);
  if (known === undefined) return { error: filled(FILTER_MESSAGES.unknownField, { filter: text, field, fields: fields.map((each) => each.field).join(", ") }) };
  if (list === "") return { error: filled(FILTER_MESSAGES.noValue, { filter: text, field }) };
  const definitions = known.definitions ?? {};
  const values = list.split(",").map((value) => ({ text: value, value: filterValue(value, known.schema, definitions) }));
  const refused = values.find((each) => !filterFieldAccepts(known.schema, each.value, definitions));
  if (refused !== undefined) {
    return { error: filled(FILTER_MESSAGES.refusedValue, { filter: text, field, value: refused.text, schema: canonicalJson(known.schema) }) };
  }
  return { filter: { field, op, values: values.map((each) => each.value) } };
}

function filterValue(text: string, schema: JsonObject, definitions: JsonObject): unknown {
  const scalar = filterableScalarKind(schema, definitions);
  if (scalar?.kind === "boolean" && (text === "true" || text === "false")) return text === "true";
  const number = Number(text);
  const numeric = (scalar?.kind === "integer" || scalar?.kind === "number") && text.trim() !== "" && Number.isFinite(number);
  return numeric ? number : text;
}

const hasType = (value: unknown, type: unknown): boolean =>
  type === "integer" ? Number.isInteger(value) : type === "null" ? value === null : type === "array" ? Array.isArray(value) : type === "object" ? isJsonObject(value) : typeof value === type;

function matchesPattern(pattern: unknown, text: string): boolean {
  if (typeof pattern !== "string") return true;
  try {
    return new RegExp(pattern, "u").test(text);
  } catch {
    return true;
  }
}

function decimalPlaces(number: number): number | undefined {
  const text = String(number);
  if (text.includes("e")) return undefined;
  return text.split(".")[1]?.length ?? 0;
}

/** Binary floating point gives 0.3 / 0.1 = 2.9999999999999996, so a decimal step is compared on scaled integers. */
function isMultipleOf(value: number, step: number): boolean {
  if (Number.isInteger(value / step)) return true;
  const places = Math.max(decimalPlaces(value) ?? Infinity, decimalPlaces(step) ?? Infinity);
  if (places > 15) return true;
  const scale = 10 ** places;
  return Math.round(value * scale) % Math.round(step * scale) === 0;
}

function filterFieldAccepts(schema: JsonObject, value: unknown, definitions: JsonObject): boolean {
  const resolved = cliResolve(schema, definitions);
  const types: readonly unknown[] = Array.isArray(resolved.type) ? resolved.type : resolved.type === undefined ? [] : [resolved.type];
  if (types.length > 0 && !types.some((type) => hasType(value, type))) return false;
  if (Array.isArray(resolved.enum) && !resolved.enum.some((each) => jsonEqual(each, value))) return false;
  if (Object.hasOwn(resolved, "const") && !jsonEqual(resolved.const, value)) return false;
  const below = (bound: unknown, inclusive: boolean) => typeof bound !== "number" || typeof value !== "number" || (inclusive ? value <= bound : value < bound);
  const above = (bound: unknown, inclusive: boolean) => typeof bound !== "number" || typeof value !== "number" || (inclusive ? value >= bound : value > bound);
  if (!below(resolved.maximum, true) || !below(resolved.exclusiveMaximum, false) || !above(resolved.minimum, true) || !above(resolved.exclusiveMinimum, false)) return false;
  if (typeof resolved.multipleOf === "number" && typeof value === "number" && !isMultipleOf(value, resolved.multipleOf)) return false;
  if (typeof value === "string") {
    const length = Array.from(value).length;
    const longEnough = typeof resolved.minLength !== "number" || length >= resolved.minLength;
    const shortEnough = typeof resolved.maxLength !== "number" || length <= resolved.maxLength;
    if (!longEnough || !shortEnough || !matchesPattern(resolved.pattern, value)) return false;
  }
  if (Array.isArray(resolved.anyOf) && !resolved.anyOf.some((branch) => isJsonObject(branch) && filterFieldAccepts(branch, value, definitions))) return false;
  if (Array.isArray(resolved.oneOf) && resolved.oneOf.filter((branch) => isJsonObject(branch) && filterFieldAccepts(branch, value, definitions)).length !== 1) return false;
  return true;
}

/** The filter list of a command (spec/surfaces/cli.md#filters). */
export function cliFilterList(fields: readonly CliFilterField[]): string {
  const value = ({ schema, definitions = {} }: CliFilterField): string => {
    const scalar = filterableScalarKind(schema, definitions);
    if (scalar === undefined) return flagValue(schema);
    if (scalar.kind === "enum") return scalar.values.join("|");
    return scalar.kind === "boolean" ? "true|false" : scalar.kind;
  };
  return [FILTER_HELP.header, ...fields.map((each) => filled(FILTER_HELP.line, { field: each.field, value: value(each) }))].join("\n");
}

export type CliFlagCase = "exact" | "kebab" | "any";

export const isCliFlagCase = (value: unknown): value is CliFlagCase => value === "exact" || value === "kebab" || value === "any";

export function cliFlagCase(catalog: CatalogDocument, target: string): CliFlagCase {
  const declared = ownMember(catalog.targets, target);
  const settings = declared === undefined || !isJsonObject(declared.options) ? undefined : ownMember(declared.options, "cli");
  const raw = isJsonObject(settings) ? ownMember(settings, "flagCase") : undefined;
  return isCliFlagCase(raw) ? raw : "exact";
}

function kebabToCamel(kebab: string): string {
  let out = "";
  let upperNext = false;
  for (let i = 0; i < kebab.length; i += 1) {
    const ch = kebab[i] ?? "";
    if (ch === "-") {
      upperNext = true;
    } else if (upperNext) {
      const code = ch.charCodeAt(0);
      out += code >= 97 && code <= 122 ? String.fromCharCode(code - 32) : ch;
      upperNext = false;
    } else {
      out += ch;
    }
  }
  return out;
}

/**
 * Derive the canonical CLI flag name (without `--`) from a top-level input property name (spec/surfaces/cli.md#commands).
 * Under `"exact"` (default), returns the property name verbatim. Under `"kebab"` or `"any"`, replaces `_` with `-`,
 * inserts `-` between `[a-z0-9][A-Z]` and `[A-Z][A-Z][a-z]`, and lowercases ASCII uppercase letters.
 */
export function cliFlagName(property: string, flagCase: CliFlagCase = "exact"): string {
  if (flagCase === "exact") return property;
  let out = "";
  for (let i = 0; i < property.length; i += 1) {
    const code = property.charCodeAt(i);
    if (code === 95) {
      out += "-";
      continue;
    }
    const isUpper = code >= 65 && code <= 90;
    if (isUpper && i > 0) {
      const prev = property.charCodeAt(i - 1);
      const prevLowerOrDigit = (prev >= 97 && prev <= 122) || (prev >= 48 && prev <= 57);
      const prevUpper = prev >= 65 && prev <= 90;
      const next = i + 1 < property.length ? property.charCodeAt(i + 1) : 0;
      const nextLower = next >= 97 && next <= 122;
      if (prevLowerOrDigit || (prevUpper && nextLower)) out += "-";
    }
    out += isUpper ? String.fromCharCode(code + 32) : property[i];
  }
  return out;
}

/** All accepted CLI flag spellings (without `--`) for a property under `flagCase`, canonical first. */
export function cliFlagSpellings(property: string, flagCase: CliFlagCase = "exact"): readonly string[] {
  if (flagCase === "exact") return [property];
  const canonical = cliFlagName(property, flagCase);
  if (flagCase === "kebab") return [canonical];
  const spellings: string[] = [canonical];
  for (const candidate of [kebabToCamel(canonical), canonical.replaceAll("-", "_"), property]) {
    if (!spellings.includes(candidate)) spellings.push(candidate);
  }
  return spellings;
}

/** Whether a derived CLI flag name (without `--`) is valid (`^[a-z][a-z0-9]*(-[a-z0-9]+)*$`). */
export const isCliFlagName = (name: string): boolean => CLI_WORD_ONLY.test(name);

export interface CliFlagSet {
  readonly primary?: string;
}

export type CliFlagSets = Readonly<Record<string, CliFlagSet>>;

export interface CliFlagSetChild {
  readonly property: string;
  readonly flagName: string;
  readonly required: boolean;
  readonly declared: JsonObject;
  readonly resolved: JsonObject;
}

export interface ResolvedCliFlagSet {
  readonly property: string;
  readonly label: string;
  readonly required: boolean;
  readonly children: readonly CliFlagSetChild[];
}

const FLAG_SET_MEMBERS = new Set(["primary"]);
const VIEW_RESERVED_FLAGS = new Set(["view", "json"]);
const nonEmpty = (value: unknown): string | undefined => (typeof value === "string" && value.length > 0 ? value : undefined);
const isExactFlagName = (name: string): boolean => name.length > 0 && !name.startsWith("-") && !/\s/u.test(name);
const isValidCliFlagSegment = (name: string, flagCase: CliFlagCase): boolean => (flagCase === "exact" ? isExactFlagName(name) : isCliFlagName(name));

function rawTargetFlagSets(catalog: CatalogDocument, target: string): unknown {
  const declared = ownMember(catalog.targets, target);
  const cli = declared !== undefined && isJsonObject(declared.options) ? ownMember(declared.options, "cli") : undefined;
  return isJsonObject(cli) ? ownMember(cli, "flagSets") : undefined;
}

/** The declared `options.cli.flagSets` for a capability in `target`, or `undefined` when none are declared. */
export function cliFlagSetsOf(catalog: CatalogDocument, target: string | undefined, id: string): CliFlagSets | undefined {
  if (!Object.hasOwn(catalog.capabilities, id)) return undefined;
  const targets = Object.keys(catalog.targets);
  const resolvedTarget = target ?? (targets.length === 1 ? targets[0] : undefined);
  if (resolvedTarget === undefined) return undefined;
  const all = rawTargetFlagSets(catalog, resolvedTarget);
  const entry = isJsonObject(all) ? ownMember(all, id) : undefined;
  if (!isJsonObject(entry)) return undefined;
  const pairs = Object.entries(entry).flatMap(([prop, def]): readonly (readonly [string, CliFlagSet])[] =>
    isJsonObject(def) ? [[prop, typeof def.primary === "string" ? { primary: def.primary } : {}]] : [],
  );
  return pairs.length > 0 ? Object.fromEntries(pairs) : undefined;
}

/** The flag sets of a capability alias, excluding any flag-set property fixed by `alias.input`. */
export function cliAliasFlagSets(catalog: CatalogDocument, target: string | undefined, alias: Pick<CliAlias, "kind" | "id" | "input">): CliFlagSets | undefined {
  if (alias.kind !== "capability") return undefined;
  const sets = cliFlagSetsOf(catalog, target, alias.id);
  if (sets === undefined || alias.input === undefined) return sets;
  const fixed = alias.input;
  const remaining = Object.entries(sets).filter(([prop]) => !Object.hasOwn(fixed, prop));
  return remaining.length > 0 ? Object.fromEntries(remaining) : undefined;
}

/** Resolve valid flag-set declarations against a bundled input schema (`cliInputSchema` or `cliAliasInput`). */
export function resolveCliFlagSets(
  input: JsonObject | undefined,
  flagSets: CliFlagSets | undefined,
  flagCase: CliFlagCase = "exact",
): readonly ResolvedCliFlagSet[] {
  if (input === undefined || flagSets === undefined || !isJsonObject(input.properties)) return [];
  const properties = input.properties;
  const definitions = objectOrEmpty(input.$defs);
  const topRequired = new Set(stringsOf(input.required));
  const resolved: ResolvedCliFlagSet[] = [];
  const sortedProps = Object.keys(flagSets)
    .filter((prop) => Object.hasOwn(properties, prop))
    .sort((left, right) => byCodePoint(cliFlagName(left, flagCase), cliFlagName(right, flagCase)) || byCodePoint(left, right));
  for (const prop of sortedProps) {
    const def = ownMember(flagSets, prop);
    if (def === undefined) continue;
    const declaredProp = objectOrEmpty(ownMember(properties, prop));
    const resolvedProp = cliResolve(declaredProp, definitions);
    if (resolvedProp.type !== "object" || !isJsonObject(resolvedProp.properties)) continue;
    const childProps = resolvedProp.properties;
    const childRequired = new Set(stringsOf(resolvedProp.required));
    const prefix = cliFlagName(prop, flagCase);
    const primary = typeof def.primary === "string" && Object.hasOwn(childProps, def.primary) ? def.primary : undefined;
    const children: CliFlagSetChild[] = Object.keys(childProps)
      .map((childProp) => {
        const declared = objectOrEmpty(ownMember(childProps, childProp));
        return {
          property: childProp,
          flagName: childProp === primary ? prefix : `${prefix}-${cliFlagName(childProp, flagCase)}`,
          required: childRequired.has(childProp),
          declared,
          resolved: cliResolve(declared, definitions),
        };
      })
      .sort((a, b) => Number(b.required) - Number(a.required) || byCodePoint(a.flagName, b.flagName) || byCodePoint(a.property, b.property));
    resolved.push({
      property: prop,
      label: nonEmpty(declaredProp.title) ?? nonEmpty(resolvedProp.title) ?? prefix,
      required: topRequired.has(prop),
      children,
    });
  }
  return resolved;
}

/** All accepted CLI flag spellings (without `--`) for an input schema with optional flag sets. */
export function cliInputFlagNames(input: JsonObject | undefined, flagCase: CliFlagCase = "exact", flagSets?: CliFlagSets): readonly string[] {
  if (input === undefined || !isJsonObject(input.properties)) return [];
  const resolvedSets = resolveCliFlagSets(input, flagSets, flagCase);
  const flagSetProps = new Set(resolvedSets.map((fs) => fs.property));
  return [
    ...Object.keys(input.properties).filter((prop) => !flagSetProps.has(prop)).flatMap((prop) => cliFlagSpellings(prop, flagCase)),
    ...resolvedSets.flatMap((fs) => fs.children.flatMap((child) => cliFlagSpellings(child.flagName, flagCase))),
  ];
}

/**
 * Rewrite accepted flag spellings to canonical kebab-case under `flagCase: "any"` and reject two spellings of the same
 * non-repeated flag on one invocation.
 */
export function cliNormalizeFlagArgs(
  args: readonly string[],
  schema: JsonObject | undefined,
  flagCase: CliFlagCase,
  options?: { readonly event?: boolean | undefined; readonly flagSets?: CliFlagSets | undefined },
): { readonly args: readonly string[] } | { readonly error: string } {
  if (flagCase !== "any" || schema === undefined || !isJsonObject(schema.properties)) return { args };
  const properties = schema.properties;
  const definitions = objectOrEmpty(schema.$defs);
  const resolvedSets = resolveCliFlagSets(schema, options?.flagSets, flagCase);
  const flagSetProps = new Set(resolvedSets.map((fs) => fs.property));
  const bySpelling = new Map<string, { readonly canonical: string; readonly takesValue: boolean; readonly repeated: boolean }>();
  const valueFlags = new Set<string>(options?.event === true ? CLI_RESUME_FLAGS.map((name) => `--${name}`) : []);
  const register = (canonical: string, spellings: readonly string[], takesValue: boolean, repeated: boolean): void => {
    for (const spelling of spellings) {
      bySpelling.set(spelling, { canonical, takesValue, repeated });
      if (takesValue) valueFlags.add(`--${spelling}`);
    }
  };
  for (const property of Object.keys(properties)) {
    if (flagSetProps.has(property)) continue;
    const declared = objectOrEmpty(properties[property]);
    const resolved = cliResolve(declared, definitions);
    const takesValue = resolved.type !== "boolean";
    const repeated = cliRepeatedItems(resolved, definitions) !== undefined || cliFilterFields(property, declared, definitions) !== undefined;
    register(cliFlagName(property, flagCase), cliFlagSpellings(property, flagCase), takesValue, repeated);
  }
  for (const fs of resolvedSets) {
    for (const child of fs.children) {
      const takesValue = child.resolved.type !== "boolean";
      const repeated = cliRepeatedItems(child.resolved, definitions) !== undefined;
      register(child.flagName, cliFlagSpellings(child.flagName, flagCase), takesValue, repeated);
    }
  }
  const seen = new Map<string, string>();
  const out: string[] = [];
  let consumeNext = false;
  for (const arg of args) {
    if (consumeNext) {
      out.push(arg);
      consumeNext = false;
      continue;
    }
    if (!arg.startsWith("--") || arg === "--") {
      out.push(arg);
      continue;
    }
    const [given = "", inline] = arg.slice(2).split(/=(.*)/s, 2);
    const entry = bySpelling.get(given);
    if (entry === undefined) {
      out.push(arg);
      if (inline === undefined && valueFlags.has(arg)) consumeNext = true;
      continue;
    }
    if (!entry.repeated) {
      const first = seen.get(entry.canonical);
      if (first !== undefined && first !== given) {
        return { error: filled(CLI_START_MESSAGES.duplicateFlagSpelling, { flag: entry.canonical, first, second: given }) };
      }
      seen.set(entry.canonical, given);
    }
    out.push(inline === undefined ? `--${entry.canonical}` : `--${entry.canonical}=${inline}`);
    if (inline === undefined && entry.takesValue) consumeNext = true;
  }
  return { args: out };
}

/**
 * Validate required child flags for all flag sets before reading standard input or opening attachment files
 * (spec/surfaces/cli.md#flag-sets). Returns the error message naming `--<missing-flag>`, or `undefined` when valid.
 */
export function cliCheckFlagSets(
  flagSets: readonly ResolvedCliFlagSet[],
  providedByFlagSet: ReadonlyMap<string, ReadonlySet<string>>,
): string | undefined {
  for (const fs of flagSets) {
    const provided = providedByFlagSet.get(fs.property);
    if (!fs.required && (provided === undefined || provided.size === 0)) continue;
    for (const child of fs.children) {
      if (child.required && !provided?.has(child.property)) {
        return fs.required
          ? `The flag --${child.flagName} is required.`
          : `The flag --${child.flagName} is required when setting ${fs.label}.`;
      }
    }
  }
  return undefined;
}

/** Reconstruct nested flag-set objects from parsed child values (spec/surfaces/cli.md#flag-sets). */
export function cliReconstructFlagSets(
  flagSets: readonly ResolvedCliFlagSet[],
  valuesByFlagSet: ReadonlyMap<string, ReadonlyMap<string, unknown>>,
): ReadonlyMap<string, JsonObject> {
  const result = new Map<string, JsonObject>();
  for (const fs of flagSets) {
    const childValues = valuesByFlagSet.get(fs.property);
    if (childValues !== undefined && childValues.size > 0) result.set(fs.property, Object.fromEntries(childValues));
    else if (fs.required) result.set(fs.property, {});
  }
  return result;
}

/**
 * Validate CLI flag names and `options.cli.flagSets` for every capability and event in a target with the `cli`
 * surface according to `options.cli.flagCase` (default `"exact"`).
 */
export function cliFlagErrors(catalog: CatalogDocument, target: string): readonly string[] {
  const declared = ownMember(catalog.targets, target);
  if (declared === undefined || !declared.surfaces.includes("cli")) return [];
  const settings = isJsonObject(declared.options) ? ownMember(declared.options, "cli") : undefined;
  const rawFlagCase = isJsonObject(settings) ? ownMember(settings, "flagCase") : undefined;
  if (rawFlagCase !== undefined && !isCliFlagCase(rawFlagCase)) {
    return [filled(CLI_START_MESSAGES.badFlagCase, { where: `target ${target}` })];
  }
  const flagCase: CliFlagCase = rawFlagCase ?? "exact";
  const projected = targetCatalog(catalog, target);
  const types = projected.$defs ?? {};
  const errors: string[] = [];
  const where = `target ${target}`;

  const rawFlagSets = rawTargetFlagSets(catalog, target);
  const validFlagSetsById = new Map<string, Record<string, CliFlagSet>>();
  if (rawFlagSets !== undefined) {
    if (!isJsonObject(rawFlagSets)) {
      errors.push(`${where}: options.cli.flagSets must be an object`);
    } else {
      for (const id of Object.keys(rawFlagSets).sort(byCodePoint)) {
        const entry = rawFlagSets[id];
        const capability = ownMember(projected.capabilities, id);
        if (capability === undefined) {
          errors.push(`${where}: options.cli.flagSets refers to ${id}, which is not a capability in the catalog of the target`);
          continue;
        }
        if (!isJsonObject(entry) || Object.keys(entry).length === 0) {
          errors.push(`${where}: options.cli.flagSets.${id} must be a non-empty object`);
          continue;
        }
        const schema = capability.input === undefined ? undefined : cliInputSchema(capability.input, types);
        const properties = isJsonObject(schema?.properties) ? schema.properties : undefined;
        const definitions = objectOrEmpty(schema?.$defs);
        const entrySets: Record<string, CliFlagSet> = {};
        for (const prop of Object.keys(entry).sort(byCodePoint)) {
          const def = entry[prop];
          const at = `${where}: flag set ${id}.${prop}`;
          if (!isJsonObject(def)) {
            errors.push(`${at} must be an object`);
            continue;
          }
          const unknown = Object.keys(def).filter((key) => !FLAG_SET_MEMBERS.has(key) && !key.startsWith("x-"));
          if (unknown.length > 0) {
            errors.push(`${at} has unknown member ${unknown.join(", ")}`);
            continue;
          }
          if (Object.hasOwn(def, "primary") && nonEmpty(def.primary) === undefined) {
            errors.push(`${at}: primary must be a non-empty string`);
            continue;
          }
          if (properties === undefined || !Object.hasOwn(properties, prop)) {
            errors.push(`${at} is not a top-level input property of ${id} in target ${target}`);
            continue;
          }
          const prefix = cliFlagName(prop, flagCase);
          if (!isValidCliFlagSegment(prefix, flagCase)) {
            errors.push(filled(CLI_START_MESSAGES.badFlagName, { id, property: prop, flag: prefix }));
            continue;
          }
          const resolvedProp = cliResolve(objectOrEmpty(ownMember(properties, prop)), definitions);
          const childProps = isJsonObject(resolvedProp.properties) ? resolvedProp.properties : undefined;
          if (resolvedProp.type !== "object" || childProps === undefined || Object.keys(childProps).length === 0) {
            errors.push(`${at} must have type "object" and a non-empty properties object`);
            continue;
          }
          const primary = nonEmpty(def.primary);
          if (primary !== undefined) {
            if (!Object.hasOwn(childProps, primary)) {
              errors.push(`${at}: primary ${primary} is not a property of ${prop}`);
              continue;
            }
            if (!stringsOf(resolvedProp.required).includes(primary)) {
              errors.push(`${at}: primary ${primary} must be in required`);
              continue;
            }
            if (cliResolve(objectOrEmpty(ownMember(childProps, primary)), definitions).type === "boolean") {
              errors.push(`${at}: primary ${primary} must not be a boolean`);
              continue;
            }
          }
          let childError = false;
          for (const child of Object.keys(childProps).sort(byCodePoint)) {
            const childDeclared = objectOrEmpty(ownMember(childProps, child));
            if (cliFilterFields(child, childDeclared, definitions) !== undefined) {
              errors.push(`${at}: child property ${child} must not be a filter flag`);
              childError = true;
            }
            if (isAttachmentSchema(childDeclared, definitions) || isAttachmentArraySchema(childDeclared, definitions)) {
              errors.push(`${at}: child property ${child} must not be an attachment input`);
              childError = true;
            }
          }
          if (!childError) entrySets[prop] = primary === undefined ? {} : { primary };
        }
        if (Object.keys(entrySets).length > 0) validFlagSetsById.set(id, entrySets);
      }
    }
  }

  const checkEntry = (id: string, input: JsonObject | undefined, isEvent: boolean, hasViews: boolean): void => {
    if (input === undefined) return;
    const schema = cliInputSchema(input, types);
    const properties = objectOrEmpty(schema.properties);
    const definitions = objectOrEmpty(schema.$defs);
    const entryFlagSets = isEvent ? undefined : validFlagSetsById.get(id);
    const seen = new Map<string, string>();
    const seenSpelling = new Map<string, string>();
    const recordFlag = (flag: string, spellings: readonly string[], qualified: string): void => {
      const previous = seen.get(flag);
      if (previous !== undefined) {
        errors.push(filled(CLI_START_MESSAGES.duplicateFlagName, { id, first: previous, second: qualified, flag }));
      } else {
        seen.set(flag, qualified);
      }
      if (flagCase === "any") {
        for (const spelling of spellings) {
          const other = seenSpelling.get(spelling);
          if (other !== undefined && other !== previous) {
            errors.push(filled(CLI_START_MESSAGES.duplicateFlagName, { id, first: other, second: qualified, flag: spelling }));
          } else if (other === undefined) {
            seenSpelling.set(spelling, qualified);
          }
        }
      }
    };
    for (const property of Object.keys(properties).sort(byCodePoint)) {
      const def = entryFlagSets === undefined ? undefined : ownMember(entryFlagSets, property);
      if (def !== undefined) {
        const prefix = cliFlagName(property, flagCase);
        const childProps = objectOrEmpty(cliResolve(objectOrEmpty(ownMember(properties, property)), definitions).properties);
        for (const child of Object.keys(childProps).sort(byCodePoint)) {
          const qualified = `${property}.${child}`;
          const childSlug = cliFlagName(child, flagCase);
          if (def.primary !== child && !isValidCliFlagSegment(childSlug, flagCase)) {
            errors.push(filled(CLI_START_MESSAGES.badFlagName, { id, property: qualified, flag: childSlug }));
            continue;
          }
          const flag = def.primary === child ? prefix : `${prefix}-${childSlug}`;
          const spellings = cliFlagSpellings(flag, flagCase);
          recordFlag(flag, spellings, qualified);
          if (spellings.some((spelling) => isOneOf(CLI_RESERVED_FLAGS, `--${spelling}`))) {
            errors.push(`${where}: flag set ${id}.${qualified} gives the CLI flag --${flag}, which is a reserved flag`);
          }
          if (hasViews && spellings.some((spelling) => VIEW_RESERVED_FLAGS.has(spelling))) {
            errors.push(`${where}: flag set ${id}.${qualified} gives the CLI flag --${flag}, which collides with output view flags`);
          }
        }
        continue;
      }
      if (flagCase === "exact") {
        recordFlag(property, [property], property);
        if (isEvent && isOneOf(CLI_RESUME_FLAGS, property)) {
          errors.push(filled(CLI_START_MESSAGES.resumeProperty, { id, flag: property }));
        }
        continue;
      }
      const flag = cliFlagName(property, flagCase);
      if (!isCliFlagName(flag)) {
        errors.push(filled(CLI_START_MESSAGES.badFlagName, { id, property, flag }));
        continue;
      }
      const spellings = cliFlagSpellings(property, flagCase);
      recordFlag(flag, spellings, property);
      if (spellings.some((spelling) => isOneOf(CLI_RESERVED_FLAGS, `--${spelling}`))) {
        errors.push(`target ${target}: the input property ${property} of ${id} gives the CLI flag --${flag}, which is a reserved flag`);
      }
      if (isEvent && spellings.some((spelling) => isOneOf(CLI_RESUME_FLAGS, spelling))) {
        errors.push(filled(CLI_START_MESSAGES.resumeProperty, { id, flag: property }));
      }
    }
  };
  for (const id of Object.keys(projected.capabilities).sort(byCodePoint)) {
    const cap = ownMember(projected.capabilities, id);
    checkEntry(id, cap?.input, false, cap?.views !== undefined);
  }
  const events = projected.events ?? {};
  for (const id of Object.keys(events).sort(byCodePoint)) {
    checkEntry(id, ownMember(events, id)?.input, true, false);
  }
  return errors;
}

interface CliFlagEntry {
  readonly token: string;
  readonly required: boolean;
  readonly description?: string;
  readonly hasDefault: boolean;
  readonly defaultValue?: unknown;
}

function cliFlagDescription(declared: JsonObject, resolved: JsonObject): string | undefined {
  return nonEmpty(declared.description) ?? nonEmpty(resolved.description);
}

function buildCliFlagEntry(
  name: string,
  flagName: string,
  declared: JsonObject,
  definitions: JsonObject,
  isRequired: boolean,
  allowFilter: boolean,
): CliFlagEntry {
  const property = cliResolve(declared, definitions);
  const items = cliRepeatedItems(property, definitions);
  const value = cliStandardInput(declared, definitions) === "document" ? "document" : isAttachmentSchema(declared, definitions) ? "file" : flagValue(property);
  const itemValue = items !== undefined && isAttachmentSchema(items, definitions) ? "file" : items !== undefined ? flagValue(items) : "";
  const flag =
    allowFilter && cliFilterFields(name, declared, definitions) !== undefined
      ? `--${flagName} <filter>...`
      : items !== undefined
        ? `--${flagName} <${itemValue}>...`
        : property.type === "boolean"
          ? `--${flagName}`
          : `--${flagName} <${value}>`;
  const description = cliFlagDescription(declared, property);
  const hasOwnDefault = Object.hasOwn(declared, "default");
  const hasResolvedDefault = !hasOwnDefault && Object.hasOwn(property, "default");
  const hasDefault = hasOwnDefault || hasResolvedDefault;
  const defaultValue = hasOwnDefault ? declared.default : hasResolvedDefault ? property.default : undefined;
  return {
    token: isRequired ? flag : `[${flag}]`,
    required: isRequired,
    ...(description === undefined ? {} : { description }),
    hasDefault,
    ...(hasDefault ? { defaultValue } : {}),
  };
}

function cliFlagEntries(
  input: JsonObject | undefined,
  options?: { readonly event?: boolean | undefined; readonly flagCase?: CliFlagCase | undefined; readonly flagSets?: CliFlagSets | undefined },
): readonly CliFlagEntry[] {
  const flagCase = options?.flagCase ?? "exact";
  const sortable: { readonly flagName: string; readonly sortKey: string; readonly entry: CliFlagEntry }[] = [];
  if (input !== undefined && isJsonObject(input.properties)) {
    const properties = input.properties;
    const definitions = objectOrEmpty(input.$defs);
    const required = new Set(stringsOf(input.required));
    const resolvedSets = resolveCliFlagSets(input, options?.flagSets, flagCase);
    const flagSetProps = new Set(resolvedSets.map((fs) => fs.property));
    for (const name of Object.keys(properties)) {
      if (flagSetProps.has(name)) continue;
      const flagName = cliFlagName(name, flagCase);
      const declared = objectOrEmpty(properties[name]);
      sortable.push({
        flagName,
        sortKey: name,
        entry: buildCliFlagEntry(name, flagName, declared, definitions, required.has(name), true),
      });
    }
    for (const fs of resolvedSets) {
      for (const child of fs.children) {
        sortable.push({
          flagName: child.flagName,
          sortKey: `${fs.property}.${child.property}`,
          entry: buildCliFlagEntry(child.property, child.flagName, child.declared, definitions, fs.required && child.required, false),
        });
      }
    }
  }
  sortable.sort(
    (left, right) =>
      Number(right.entry.required) - Number(left.entry.required)
      || byCodePoint(left.flagName, right.flagName)
      || byCodePoint(left.sortKey, right.sortKey),
  );
  const entries = sortable.map(({ entry }) => entry);
  if (options?.event === true) {
    entries.push(
      { token: "[--cursor <string>]", required: false, description: CLI_RESUME_FLAG_DESCRIPTIONS.cursor, hasDefault: false },
      { token: "[--max-age-ms <integer>]", required: false, description: CLI_RESUME_FLAG_DESCRIPTIONS["max-age-ms"], hasDefault: false },
    );
  }
  return entries;
}

/**
 * The flags of a command, as `usage` writes them (spec/surfaces/cli.md#commands): required flags first, each group in
 * code point order of their canonical CLI flag names. `input` is from `cliInputSchema`.
 */
export function cliFlags(input: JsonObject, flagCase: CliFlagCase = "exact", flagSets?: CliFlagSets): string[] {
  return cliFlagEntries(input, { flagCase, flagSets }).map((entry) => entry.token);
}

/** A property schema, or the type in `definitions` that its `$ref` refers to. */
export function cliResolve(property: JsonObject, definitions: JsonObject): JsonObject {
  const target = referenceName(property);
  return target === undefined ? property : objectOrEmpty(ownMember(definitions, target) ?? property);
}

/**
 * The schema of the items of a repeated flag (spec/surfaces/cli.md#commands), or `undefined` when the property does
 * not give a repeated flag. A property gives a repeated flag when its type is `array`, and its `items` schema, or the
 * type that it refers to, is an `enum` of strings, `integer`, `number` or `string`. `property` is already resolved.
 */
export function cliRepeatedItems(property: JsonObject, definitions: JsonObject): JsonObject | undefined {
  if (property.type !== "array" || !isJsonObject(property.items)) return undefined;
  const items = cliResolve(property.items, definitions);
  return isStringEnum(items.enum) || items.type === "integer" || items.type === "number" || items.type === "string" ? items : undefined;
}

/**
 * The array that a repeated flag gives as JSON text (spec/surfaces/cli.md#commands), or `undefined` when its values
 * give one item each. `values` are the values of the flag, in the order of the flags. They give an array as JSON text
 * when the flag occurs exactly once and its value is JSON text of an array.
 */
export function cliJsonArray(values: readonly string[]): readonly unknown[] | undefined {
  const [value] = values;
  if (values.length !== 1 || value === undefined) return undefined;
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

const isStringEnum = (value: unknown): value is readonly string[] =>
  Array.isArray(value) && value.length > 0 && value.every((item) => typeof item === "string");

function flagValue(property: JsonObject): string {
  if (isStringEnum(property.enum)) return property.enum.join("|");
  if (property.type === "integer" || property.type === "number" || property.type === "string") return property.type;
  return "json";
}

/**
 * The `usage` of a capability in `listCatalog` (spec/surfaces/cli.md#commands). `input` is from `cliInputSchema`, or
 * `undefined` when the capability has no input. `jsonCommand` is the command that takes an input with no properties,
 * from `cliInvocation`.
 */
export function cliUsage(
  program: string,
  id: string,
  input: JsonObject | undefined,
  flagCase: CliFlagCase = "exact",
  flagSets?: CliFlagSets,
  jsonCommand = `callCapability ${id}`,
): string {
  if (input !== undefined && input.properties === undefined) return `${program} ${jsonCommand} '<json>'`;
  return [program, ...commandPath(id), ...(input === undefined ? [] : cliFlags(input, flagCase, flagSets))].join(" ");
}

/**
 * The `usage` of an event in `listCatalog` (spec/surfaces/cli.md#events). `input` is from `cliInputSchema`, or `undefined`
 * when the event has no input.
 */
export function cliEventUsage(program: string, id: string, input: JsonObject | undefined, flagCase: CliFlagCase = "exact", watchEventName = "watchEvent"): string {
  const resume = "[--cursor <string>] [--max-age-ms <integer>]";
  if (input !== undefined && input.properties === undefined) return `${program} ${watchEventName} ${id} '<json>' ${resume}`;
  return [program, watchEventName, id, ...(input === undefined ? [] : cliFlags(input, flagCase)), resume].join(" ");
}

/**
 * The concise synopsis of a capability for `--help` (spec/surfaces/cli.md#commands). `input` is from `cliInputSchema`,
 * or `undefined` when the capability has no input. `jsonCommand` is as in `cliUsage`.
 */
export function cliSynopsis(
  program: string,
  id: string,
  input: JsonObject | undefined,
  flagCase: CliFlagCase = "exact",
  flagSets?: CliFlagSets,
  jsonCommand = `callCapability ${id}`,
): string {
  if (input !== undefined && input.properties === undefined) return `${program} ${jsonCommand} '<json>'`;
  const entries = cliFlagEntries(input, { flagCase, flagSets });
  const required = entries.filter((entry) => entry.required).map((entry) => entry.token);
  const hasOptional = entries.some((entry) => !entry.required);
  return [program, ...commandPath(id), ...required, ...(hasOptional ? ["[flags]"] : [])].join(" ");
}

/**
 * The concise synopsis of an event for `--help` (spec/surfaces/cli.md#events). `input` is from `cliInputSchema`, or
 * `undefined` when the event has no input.
 */
export function cliEventSynopsis(program: string, id: string, input: JsonObject | undefined, flagCase: CliFlagCase = "exact", watchEventName = "watchEvent"): string {
  const resume = "[--cursor <string>] [--max-age-ms <integer>]";
  if (input !== undefined && input.properties === undefined) return `${program} ${watchEventName} ${id} '<json>' ${resume}`;
  const entries = cliFlagEntries(input, { event: true, flagCase });
  const required = entries.filter((entry) => entry.required).map((entry) => entry.token);
  return [program, watchEventName, id, ...required, "[flags]"].join(" ");
}

function formatHelpSection(header: string, entries: readonly CliFlagEntry[]): string {
  const lines: string[] = [header];
  for (const entry of entries) {
    lines.push(`  ${entry.token}`);
    if (entry.description !== undefined && entry.hasDefault) {
      lines.push(`      ${entry.description} (default: ${canonicalJson(entry.defaultValue)})`);
    } else if (entry.description !== undefined) {
      lines.push(`      ${entry.description}`);
    } else if (entry.hasDefault) {
      lines.push(`      Default: ${canonicalJson(entry.defaultValue)}`);
    }
  }
  return lines.join("\n");
}

/**
 * The help of a capability, an alias or an event (spec/surfaces/cli.md#commands): synopsis, description, `Arguments:`
 * when an alias has positional arguments, `Flags:` when at least one top-level flag exists, one section per flag set,
 * and the filter list when its flags have a filter flag. `input` is the schema of its flags, from `cliInputSchema` or
 * `cliAliasInput`.
 */
export function cliHelp(
  synopsis: string,
  description: string,
  input?: JsonObject,
  options?: {
    readonly event?: boolean | undefined;
    readonly positional?: readonly string[] | undefined;
    readonly flagCase?: CliFlagCase | undefined;
    readonly flagSets?: CliFlagSets | undefined;
  },
): string {
  const positional = options?.positional ?? [];
  const flagCase = options?.flagCase ?? "exact";
  const flagSchema = input !== undefined && input.properties !== undefined ? withoutProperties(input, positional) : undefined;
  const resolvedSets = resolveCliFlagSets(flagSchema, options?.flagSets, flagCase);
  const flagSetProps = resolvedSets.map((fs) => fs.property);
  const topOnlySchema = flagSchema === undefined ? undefined : withoutProperties(flagSchema, flagSetProps);
  const argEntries = cliPositionalEntries(input, positional, flagCase);
  const entries = cliFlagEntries(topOnlySchema, { event: options?.event === true, flagCase });
  const sections: string[] = [`Usage: ${synopsis}`, description];
  if (argEntries.length > 0) sections.push(formatHelpSection("Arguments:", argEntries));
  if (entries.length > 0) sections.push(formatHelpSection("Flags:", entries));
  const definitions = objectOrEmpty(flagSchema?.$defs);
  for (const fs of resolvedSets) {
    const reqChildren = fs.children.filter((child) => child.required);
    const heading =
      !fs.required && reqChildren.length > 0
        ? `${fs.label} (requires ${reqChildren.map((child) => `--${child.flagName}`).join(", ")} when set):`
        : `${fs.label}:`;
    const childEntries = fs.children.map((child) =>
      buildCliFlagEntry(child.property, child.flagName, child.declared, definitions, fs.required && child.required, false),
    );
    sections.push(formatHelpSection(heading, childEntries));
  }
  const filters = cliInputFilterFields(topOnlySchema);
  if (filters !== undefined) sections.push(cliFilterList(filters));
  return sections.join("\n\n");
}

/**
 * The command list of a shared prefix (spec/surfaces/cli.md#commands): the usage of each capability under the prefix,
 * in the order of `capabilities`, the capabilities of `listCatalog`. It is `undefined` when `prefix` is not a shared prefix.
 */
export function cliCommandList(prefix: readonly string[], capabilities: readonly { readonly id: string; readonly usage: string }[]): string | undefined {
  const under = capabilities.filter(({ id }) => {
    const path = commandPath(id);
    return path.length > prefix.length && prefix.every((word, index) => path[index] === word);
  });
  if (prefix.length === 0 || under.length === 0) return undefined;
  return ["Commands:", ...under.map(({ usage }) => `  ${usage}`)].join("\n");
}

const CLI_WORD = "[a-z][a-z0-9]*(-[a-z0-9]+)*";

/** The name of an alias: one word, two words with one space between them, or `--` and one word. */
export const CLI_ALIAS_NAME = new RegExp(`^(--${CLI_WORD}|${CLI_WORD}( ${CLI_WORD})?)$`);

const CLI_WORD_ONLY = new RegExp(`^${CLI_WORD}$`);

/**
 * The alias that the first arguments name, with the arguments after its name (spec/surfaces/cli.md#aliases), or the
 * words of an unknown command. `paths` are the paths of the commands of the capabilities. The arguments that start with
 * the path of a command name no alias. A word after an alias is an unknown command when the alias is a shared prefix,
 * or when it is a one-word alias without positional arguments whose group has two-word aliases.
 */
export function cliAliasOfArgs<Alias extends { readonly name: string; readonly arguments?: readonly string[] }>(
  aliases: readonly Alias[],
  paths: readonly (readonly string[])[],
  args: readonly string[],
): { readonly alias: Alias; readonly rest: readonly string[] } | { readonly unknownCommand: readonly string[] } | undefined {
  const startsWith = (words: readonly string[]) => words.length <= args.length && words.every((word, index) => args[index] === word);
  if (paths.some(startsWith)) return undefined;
  const [first, second] = args;
  const twoWords = second === undefined ? undefined : aliases.find(({ name }) => name === `${first} ${second}`);
  const named = twoWords ?? aliases.find(({ name }) => name === first);
  if (named === undefined) return undefined;
  const words = named.name.split(" ");
  const next = args[words.length];
  const under = paths.filter((path) => path.length > words.length && words.every((word, index) => path[index] === word));
  if (under.some((path) => path[words.length] === next)) return undefined;
  const prefix = under.length > 0;
  const group = twoWords === undefined && !named.arguments?.length && aliases.some(({ name }) => name.startsWith(`${first} `));
  if ((prefix || group) && next !== undefined && CLI_WORD_ONLY.test(next)) return { unknownCommand: [...words, next] };
  return { alias: named, rest: args.slice(words.length) };
}

export interface CliAlias {
  readonly name: string;
  readonly kind: "capability" | "event";
  readonly id: string;
  readonly input?: JsonObject;
  /** The names of the properties that the alias takes as positional arguments, in order. Absent when there are none. */
  readonly arguments?: readonly string[];
}

/** The setting `options.cli.generic` of a target (spec/surfaces/cli.md#generic-commands). */
export type CliGenericSetting =
  | false
  | {
      readonly callCapability?: string | false | undefined;
      readonly listCatalog?: string | false | undefined;
      readonly watchEvent?: string | false | undefined;
      /** `false` leaves the generic commands out of the help of the program. The commands still work. */
      readonly help?: boolean | undefined;
    };

/** The name of each generic command of a target, or `undefined` when the target removes it. */
export interface CliGeneric {
  readonly callCapability: string | undefined;
  readonly listCatalog: string | undefined;
  readonly watchEvent: string | undefined;
  readonly help: boolean;
}

export interface CliAliases {
  /** The aliases, in code point order of their names. An alias that breaks a rule is not here. */
  readonly aliases: readonly CliAlias[];
  readonly default: CliAlias | undefined;
  readonly generic: CliGeneric;
  readonly errors: readonly string[];
}

/**
 * The aliases of a target in `options.cli.aliases`, its default alias in `options.cli.default`
 * (spec/surfaces/cli.md#aliases), and its generic commands in `options.cli.generic`
 * (spec/surfaces/cli.md#generic-commands). `catalog` is a catalog or the catalog of the target.
 */
export function cliAliases(catalog: CatalogDocument, target: string): CliAliases {
  const read = readAliases(catalog, target);
  const { generic, errors } = readGeneric(catalog, target, read.aliases);
  return { ...read, generic, errors: [...read.errors, ...errors] };
}

const GENERIC_COMMANDS = ["callCapability", "listCatalog", "watchEvent"] as const;

const DEFAULT_GENERIC: CliGeneric = { callCapability: "callCapability", listCatalog: "listCatalog", watchEvent: "watchEvent", help: true };

const GENERIC_NAME = /^[A-Za-z_][A-Za-z0-9_-]*$/;

function readGeneric(catalog: CatalogDocument, target: string, aliases: readonly CliAlias[]): { readonly generic: CliGeneric; readonly errors: readonly string[] } {
  const options = ownMember(catalog.targets, target)?.options;
  const settings = isJsonObject(options) ? ownMember(options, "cli") : undefined;
  const declared = isJsonObject(settings) ? ownMember(settings, "generic") : undefined;
  if (declared === undefined) return { generic: DEFAULT_GENERIC, errors: [] };
  const where = `target ${target}`;
  const errors: string[] = [];
  const problem = (template: string, parts: { readonly [part: string]: string } = {}) => errors.push(filled(template, { where, ...parts }));
  const members = declared === false ? Object.fromEntries(GENERIC_COMMANDS.map((command) => [command, false])) : declared;
  if (!isJsonObject(members)) {
    problem(GENERIC_MESSAGES.notObject);
    return { generic: DEFAULT_GENERIC, errors };
  }
  const known: ReadonlySet<string> = new Set([...GENERIC_COMMANDS, "help"]);
  const unknown = Object.keys(members).filter((key) => !known.has(key) && !key.startsWith("x-"));
  if (unknown.length > 0) problem(GENERIC_MESSAGES.unknownMember, { members: unknown.join(", ") });
  if (members.help !== undefined && typeof members.help !== "boolean") problem(GENERIC_MESSAGES.badHelp);

  const projected = targetCatalog(catalog, target);
  const taken = new Set([
    ...Object.keys(projected.capabilities).map((id) => commandPath(id)[0]),
    ...aliases.map(({ name }) => name.split(" ")[0]),
  ]);
  const used = new Set<string>();
  const nameOf = (command: (typeof GENERIC_COMMANDS)[number]): string | undefined => {
    const value = members[command];
    if (value === false) return undefined;
    if (value !== undefined && typeof value !== "string") {
      problem(GENERIC_MESSAGES.badValue, { command });
      return command;
    }
    const name = value ?? command;
    if (!GENERIC_NAME.test(name)) problem(GENERIC_MESSAGES.badName, { name, command });
    else if (taken.has(name)) problem(GENERIC_MESSAGES.nameTaken, { name, command });
    else if (used.has(name)) problem(GENERIC_MESSAGES.nameTwice, { name });
    used.add(name);
    return name;
  };
  const generic: CliGeneric = {
    callCapability: nameOf("callCapability"),
    listCatalog: nameOf("listCatalog"),
    watchEvent: nameOf("watchEvent"),
    help: members.help !== false,
  };

  const needsAlias = (template: string, kind: CliAlias["kind"], ids: readonly string[]) => {
    for (const id of [...ids].sort(byCodePoint)) {
      if (!aliases.some((alias) => alias.kind === kind && alias.id === id)) problem(template, { id });
    }
  };
  if (generic.callCapability === undefined) {
    const jsonOnly = Object.entries(projected.capabilities).filter(
      ([, { input }]) => input !== undefined && !isJsonObject(resolveType(input, projected.$defs ?? {}).properties),
    );
    needsAlias(GENERIC_MESSAGES.capabilityUnreachable, "capability", jsonOnly.map(([id]) => id));
  }
  if (generic.watchEvent === undefined) needsAlias(GENERIC_MESSAGES.eventUnreachable, "event", Object.keys(projected.events ?? {}));
  return { generic, errors };
}

/**
 * The words that call a capability or follow an event with no command of its own: the name of its generic command and
 * its id, or its first alias when the target removes the generic command (spec/surfaces/cli.md#generic-commands).
 */
export function cliInvocation({ generic, aliases }: CliAliases, kind: CliAlias["kind"], id: string): string {
  const name = kind === "event" ? generic.watchEvent : generic.callCapability;
  if (name !== undefined) return `${name} ${id}`;
  return aliases.find((alias) => alias.kind === kind && alias.id === id)?.name ?? id;
}

function readAliases(catalog: CatalogDocument, target: string): Omit<CliAliases, "generic"> {
  const none: Omit<CliAliases, "generic"> = { aliases: [], default: undefined, errors: [] };
  const declared = ownMember(catalog.targets, target);
  const settings = declared === undefined || !isJsonObject(declared.options) ? undefined : ownMember(declared.options, "cli");
  if (declared === undefined || settings === undefined) return none;
  const where = `target ${target}`;
  if (!isJsonObject(settings)) return { ...none, errors: [filled(ALIAS_MESSAGES.settingsNotObject, { where })] };
  const errors: string[] = [];
  if (!declared.surfaces.includes("cli")) errors.push(filled(ALIAS_MESSAGES.noCliSurface, { where }));
  const declaredAliases = ownMember(settings, "aliases");
  const members = declaredAliases === undefined ? {} : declaredAliases;
  if (!isJsonObject(members)) return { ...none, errors: [...errors, filled(ALIAS_MESSAGES.aliasesNotObject, { where })] };

  const projected = targetCatalog(catalog, target);
  const types = projected.$defs ?? {};
  const capabilities = new Map(Object.entries(projected.capabilities).map(([id, capability]) => [id, capability.input]));
  const events = new Map(Object.entries(projected.events ?? {}).map(([id, event]) => [id, event.input]));
  const paths = new Set([...capabilities.keys()].map((id) => commandPath(id).join(" ")));
  const aliases: CliAlias[] = [];
  for (const name of Object.keys(members).sort(byCodePoint)) {
    const problem = (template: string, parts: { readonly [part: string]: string } = {}) => errors.push(filled(template, { where, name, ...parts }));
    const value = members[name];
    if (!CLI_ALIAS_NAME.test(name)) {
      problem(ALIAS_MESSAGES.badName);
      continue;
    }
    if (isOneOf(CLI_RESERVED_FLAGS, name)) {
      problem(ALIAS_MESSAGES.reservedName);
      continue;
    }
    if (paths.has(name)) {
      problem(ALIAS_MESSAGES.commandPath);
      continue;
    }
    if (!isJsonObject(value) || typeof (value.capability ?? value.event) !== "string" || (value.capability !== undefined && value.event !== undefined)) {
      problem(ALIAS_MESSAGES.badTarget);
      continue;
    }
    const unknown = Object.keys(value).filter((key) => !ALIAS_MEMBERS.has(key) && !key.startsWith("x-"));
    if (unknown.length > 0) {
      problem(ALIAS_MESSAGES.unknownMember, { members: unknown.join(", ") });
      continue;
    }
    const kind = typeof value.event === "string" ? "event" : "capability";
    const id = typeof value.event === "string" ? value.event : typeof value.capability === "string" ? value.capability : "";
    const entries = kind === "event" ? events : capabilities;
    if (!entries.has(id)) {
      problem(ALIAS_MESSAGES.notInTarget, { id, kind: kind === "event" ? "an event" : "a capability" });
      continue;
    }
    const input = entries.get(id);
    const schema = input === undefined ? undefined : resolveType(input, types);
    const properties = isJsonObject(schema?.properties) ? schema.properties : undefined;
    const fixed = value.input;
    if (fixed !== undefined && !isJsonObject(fixed)) {
      problem(ALIAS_MESSAGES.inputNotObject);
      continue;
    }
    if (fixed !== undefined && properties === undefined) {
      problem(ALIAS_MESSAGES.noProperties, { id });
      continue;
    }
    const extra = fixed === undefined ? [] : Object.keys(fixed).filter((key) => properties !== undefined && !Object.hasOwn(properties, key));
    if (extra.length > 0) {
      problem(ALIAS_MESSAGES.notAProperty, { members: extra.join(", "), id });
      continue;
    }
    const positional = value.arguments;
    const idFlagSets = kind === "capability" ? cliFlagSetsOf(catalog, target, id) : undefined;
    const found = argumentsProblem(
      name,
      id,
      positional,
      [...paths],
      properties === undefined ? undefined : { properties, required: stringsOf(schema?.required), fixed, types, flagSets: idFlagSets },
    );
    if (found !== undefined) {
      if (found.literal !== undefined) errors.push(`${where}: the alias ${name} ${found.literal}`);
      else problem(found.template, found.parts);
      continue;
    }
    aliases.push({
      name,
      kind,
      id,
      ...(fixed === undefined ? {} : { input: fixed }),
      ...(isStrings(positional) && positional.length > 0 ? { arguments: positional } : {}),
    });
  }

  const named = settings.default;
  if (named === undefined) return { aliases, default: undefined, errors };
  const fallback = typeof named === "string" ? aliases.find((alias) => alias.name === named) : undefined;
  if (typeof named !== "string" || named.startsWith("--") || (fallback === undefined && !Object.hasOwn(members, named))) {
    errors.push(filled(ALIAS_MESSAGES.badDefault, { where }));
    return { aliases, default: undefined, errors };
  }
  const flagCase = cliFlagCase(catalog, target);
  if (fallback === undefined) return { aliases, default: undefined, errors };
  if ((fallback.arguments ?? []).length > 0) errors.push(filled(ALIAS_MESSAGES.defaultArguments, { where, name: fallback.name }));
  const flags = cliAliasFlagNames(projected, fallback, flagCase, target);
  for (const reserved of CLI_RESERVED_FLAGS) {
    if (flags.includes(reserved.slice(2))) errors.push(filled(ALIAS_MESSAGES.defaultHasReservedFlag, { where, name: fallback.name, flag: reserved }));
  }
  for (const alias of aliases) {
    if (alias.name.startsWith("--") && flags.includes(alias.name.slice(2))) {
      errors.push(filled(ALIAS_MESSAGES.flagOfDefault, { where, name: alias.name, default: fallback.name }));
    }
  }
  return { aliases, default: fallback, errors };
}

/**
 * The input schema of an alias (spec/surfaces/cli.md#aliases): the input schema of its capability or its event, from
 * `cliInputSchema`, without the properties of the fixed input. The flags of the alias come from it. `catalog` is a
 * catalog or the catalog of the target that has the alias.
 */
export function cliAliasInput(catalog: CatalogDocument, alias: CliAlias): JsonObject | undefined {
  const entry = alias.kind === "event" ? ownMember(catalog.events ?? {}, alias.id) : ownMember(catalog.capabilities, alias.id);
  return entry?.input === undefined ? undefined : cliAliasSchema(cliInputSchema(entry.input, catalog.$defs ?? {}), alias.input);
}

/** All accepted CLI flag spellings of an alias, without `--`: its input properties (with flag sets expanded), and the cursor flags of an event. */
export function cliAliasFlagNames(catalog: CatalogDocument, alias: CliAlias, flagCase: CliFlagCase = "exact", target?: string): readonly string[] {
  const input = cliAliasInput(catalog, alias);
  const flagSets = cliAliasFlagSets(catalog, target, alias);
  return [...cliInputFlagNames(input, flagCase, flagSets), ...(alias.kind === "event" ? CLI_RESUME_FLAGS : [])];
}

/**
 * An input schema from `cliInputSchema`, without the properties of the fixed input of an alias
 * (spec/surfaces/cli.md#aliases).
 */
export function cliAliasSchema(input: JsonObject, fixed: JsonObject | undefined): JsonObject {
  return fixed === undefined ? input : withoutProperties(input, Object.keys(fixed));
}

function withoutProperties(input: JsonObject, names: readonly string[]): JsonObject {
  if (names.length === 0 || !isJsonObject(input.properties)) return input;
  const properties = Object.fromEntries(Object.entries(input.properties).filter(([name]) => !names.includes(name)));
  const required = stringsOf(input.required).filter((name) => !names.includes(name));
  const { required: _, ...rest } = input;
  return { ...rest, properties, ...(required.length > 0 ? { required } : {}) };
}

/**
 * The `usage` of an alias in `listCatalog` (spec/surfaces/cli.md#aliases). `input` is the input schema of the alias, from
 * `cliAliasInput`, or `undefined` when it has no input. The positional arguments come after the name, then the flags of
 * the other properties. The usage of an alias of an event ends with the cursor flags.
 */
export function cliAliasUsage(
  program: string,
  alias: Pick<CliAlias, "name" | "kind" | "arguments">,
  input: JsonObject | undefined,
  flagCase: CliFlagCase = "exact",
  flagSets?: CliFlagSets,
): string {
  const positional = alias.arguments ?? [];
  const flags =
    input === undefined ? [] : input.properties === undefined ? ["'<json>'"] : [...cliPositionalUsage(input, positional, flagCase), ...cliFlags(withoutProperties(input, positional), flagCase, flagSets)];
  const resume = alias.kind === "event" ? ["[--cursor <string>] [--max-age-ms <integer>]"] : [];
  return [program, alias.name, ...flags, ...resume].join(" ");
}

/**
 * The concise synopsis of an alias for `--help` and root help (spec/surfaces/cli.md#aliases).
 */
export function cliAliasSynopsis(
  program: string,
  alias: Pick<CliAlias, "name" | "kind" | "arguments">,
  input: JsonObject | undefined,
  flagCase: CliFlagCase = "exact",
  flagSets?: CliFlagSets,
): string {
  if (input !== undefined && input.properties === undefined) {
    const resume = alias.kind === "event" ? ["[--cursor <string>] [--max-age-ms <integer>]"] : [];
    return [program, alias.name, "'<json>'", ...resume].join(" ");
  }
  const positional = alias.arguments ?? [];
  const flagSchema = input === undefined ? undefined : withoutProperties(input, positional);
  const entries = cliFlagEntries(flagSchema, { event: alias.kind === "event", flagCase, flagSets });
  const required = entries.filter((entry) => entry.required).map((entry) => entry.token);
  const hasOptional = entries.some((entry) => !entry.required);
  return [
    program,
    alias.name,
    ...(input === undefined ? [] : cliPositionalUsage(input, positional, flagCase)),
    ...required,
    ...(hasOptional ? ["[flags]"] : []),
  ].join(" ");
}

function cliPositionalEntries(input: JsonObject | undefined, names: readonly string[], flagCase: CliFlagCase): readonly CliFlagEntry[] {
  if (input === undefined || input.properties === undefined || names.length === 0) return [];
  const required = stringsOf(input.required);
  return positionalProperties(input, names).map(({ name, declared, property, items }) => {
    const values = (items ?? property).enum;
    const part = `<${isStringEnum(values) ? values.join("|") : cliFlagName(name, flagCase)}>${items === undefined ? "" : "..."}`;
    const isRequired = required.includes(name);
    const description = cliFlagDescription(declared, property);
    const hasOwnDefault = Object.hasOwn(declared, "default");
    const hasResolvedDefault = !hasOwnDefault && Object.hasOwn(property, "default");
    const hasDefault = hasOwnDefault || hasResolvedDefault;
    const defaultValue = hasOwnDefault ? declared.default : hasResolvedDefault ? property.default : undefined;
    return {
      token: isRequired ? part : `[${part}]`,
      required: isRequired,
      ...(description === undefined ? {} : { description }),
      hasDefault,
      ...(hasDefault ? { defaultValue } : {}),
    };
  });
}

function cliPositionalUsage(input: JsonObject, names: readonly string[], flagCase: CliFlagCase): string[] {
  return cliPositionalEntries(input, names, flagCase).map((entry) => entry.token);
}

function positionalProperties(input: JsonObject | undefined, names: readonly string[]) {
  const properties = objectOrEmpty(input?.properties);
  const definitions = objectOrEmpty(input?.$defs);
  return names.map((name) => {
    const declared = objectOrEmpty(properties[name]);
    const property = cliResolve(declared, definitions);
    return { name, declared, property, items: cliRepeatedItems(property, definitions) };
  });
}

/** A positional argument of an alias (spec/surfaces/cli.md#aliases). Only the last one can be repeated. */
export interface CliPosition {
  readonly name: string;
  readonly repeated: boolean;
}

/** The positional arguments of an alias. `input` is the input schema of the alias, from `cliAliasInput`. */
export function cliPositions(alias: Pick<CliAlias, "arguments">, input: JsonObject | undefined, flagCase: CliFlagCase = "exact"): readonly CliPosition[] {
  return positionalProperties(input, alias.arguments ?? []).map(({ name, items }) => ({ name: cliFlagName(name, flagCase), repeated: items !== undefined }));
}

/**
 * The flags that take a value of the command of a capability or an event, or of an alias, with `--`: all accepted
 * spellings of each property of `input` (or flag-set child property) that is not a boolean, and the cursor flags of an
 * event. `input` is the input schema from `cliInputSchema`, or from `cliAliasInput` for an alias.
 */
export function cliValueFlags(
  command: Pick<CliAlias, "kind">,
  input: JsonObject | undefined,
  flagCase: CliFlagCase = "exact",
  flagSets?: CliFlagSets,
): readonly string[] {
  const properties = objectOrEmpty(input?.properties);
  const definitions = objectOrEmpty(input?.$defs);
  const resolvedSets = resolveCliFlagSets(input, flagSets, flagCase);
  const flagSetProps = new Set(resolvedSets.map((fs) => fs.property));
  const flags: string[] = [];
  for (const name of Object.keys(properties)) {
    if (flagSetProps.has(name)) continue;
    if (cliResolve(objectOrEmpty(properties[name]), definitions).type !== "boolean") {
      flags.push(...cliFlagSpellings(name, flagCase));
    }
  }
  for (const fs of resolvedSets) {
    for (const child of fs.children) {
      if (child.resolved.type !== "boolean") flags.push(...cliFlagSpellings(child.flagName, flagCase));
    }
  }
  return [...flags, ...(command.kind === "event" ? CLI_RESUME_FLAGS : [])].map((name) => `--${name}`);
}

/**
 * The arguments after the name of an alias or the id of an event, with each positional value, and each flag in
 * `valueFlags` with its value, in the flag form `--name=value` (spec/surfaces/cli.md#positional-arguments). A flag in
 * `valueFlags` with no `=` takes the next argument as its value, also when that argument starts with `-`. Each other
 * argument that starts with `-` is a flag, except `-` itself. The positional values fill, in order, the positions whose properties are not
 * given as flags. A repeated last position takes each remaining value. A positional value with no position stays as it
 * is, so the reading of the flags finds the first argument that is not valid, in order. The result is the last argument
 * if it is a flag with no value, or else the arguments.
 */
export function cliReadArguments(
  args: readonly string[],
  positions: readonly CliPosition[],
  valueFlags: readonly string[],
): { readonly args: readonly string[] } | { readonly missingValue: string } {
  const roles: ("flag" | "value of a flag" | "positional")[] = [];
  const takesValue = (index: number) => {
    const arg = args[index];
    return roles[index] === "flag" && arg !== undefined && !arg.includes("=") && valueFlags.includes(arg);
  };
  for (const [index, arg] of args.entries()) roles.push(takesValue(index - 1) ? "value of a flag" : arg !== "-" && arg.startsWith("-") ? "flag" : "positional");
  const last = args.at(-1);
  if (last !== undefined && takesValue(args.length - 1)) return { missingValue: last };
  const given = args.filter((arg, index) => roles[index] === "flag" && arg.startsWith("--")).map((arg) => arg.slice(2).split("=", 1)[0]);
  const open = positions.filter(({ name }) => !given.includes(name));
  const read: string[] = [];
  let next = 0;
  for (const [index, arg] of args.entries()) {
    const position = open[next];
    if (roles[index] === "value of a flag") read.push(`${read.pop() ?? ""}=${arg}`);
    else if (roles[index] === "flag" || position === undefined) read.push(arg);
    else {
      read.push(`--${position.name}=${arg}`);
      if (!position.repeated) next += 1;
    }
  }
  return { args: read };
}

const ALIAS_MEMBERS = new Set(["capability", "event", "input", "arguments"]);

const isStrings = (value: unknown): value is readonly string[] => Array.isArray(value) && value.every((item) => typeof item === "string");

interface InputProperties {
  readonly properties: JsonObject;
  readonly required: readonly string[];
  readonly fixed: JsonObject | undefined;
  readonly types: { readonly [name: string]: JsonObject };
  readonly flagSets: CliFlagSets | undefined;
}

function argumentsProblem(
  name: string,
  id: string,
  positional: unknown,
  paths: readonly string[],
  input: InputProperties | undefined,
): { readonly template: string; readonly parts?: { readonly [part: string]: string }; readonly literal?: string } | undefined {
  if (positional === undefined) return undefined;
  if (!isStrings(positional)) return { template: ALIAS_MESSAGES.argumentsNotList };
  if (positional.length === 0) return undefined;
  if (name.startsWith("--")) return { template: ALIAS_MESSAGES.flagAliasArguments };
  if (paths.some((path) => path.startsWith(`${name} `))) return { template: ALIAS_MESSAGES.prefixDefaultArguments };
  if (input === undefined) return { template: ALIAS_MESSAGES.argumentsNoProperties, parts: { id } };
  for (const [index, argument] of positional.entries()) {
    const parts = { argument };
    const declared = ownMember(input.properties, argument);
    if (declared === undefined) return { template: ALIAS_MESSAGES.argumentNotAProperty, parts: { argument, id } };
    if (input.fixed !== undefined && Object.hasOwn(input.fixed, argument)) return { template: ALIAS_MESSAGES.argumentFixed, parts };
    if (input.flagSets !== undefined && Object.hasOwn(input.flagSets, argument)) {
      return { template: "", literal: `has the argument ${argument}, which is a flag set property` };
    }
    if (positional.slice(0, index).includes(argument)) return { template: ALIAS_MESSAGES.argumentTwice, parts };
    const property = cliResolve(objectOrEmpty(declared), input.types);
    const repeated = cliRepeatedItems(property, input.types) !== undefined;
    if (!repeated && !isStringEnum(property.enum) && property.type !== "integer" && property.type !== "number" && property.type !== "string") {
      return { template: ALIAS_MESSAGES.argumentKind, parts };
    }
    if (repeated && index + 1 < positional.length) return { template: ALIAS_MESSAGES.repeatedNotLast, parts };
    if (!input.required.includes(argument) && positional.slice(index + 1).some((later) => input.required.includes(later))) {
      return { template: ALIAS_MESSAGES.optionalBeforeRequired, parts };
    }
  }
  return undefined;
}

const isOneOf = (names: readonly string[], name: string): boolean => names.includes(name);

const filled = (template: string, parts: { readonly [part: string]: string }): string =>
  template.replaceAll(/\{(\w+)\}/g, (placeholder, part: string) => parts[part] ?? placeholder);

export const httpStatus = (outcome: Outcome<unknown, unknown>): number =>
  isCallFailure(outcome) ? HTTP_STATUS[outcome.kind] : 200;

/** One message of a stream of server-sent events, as text, with the blank line that ends it. */
export function sseMessage(fields: { readonly event?: string | undefined; readonly id?: string | undefined; readonly data: string }): string {
  const lines = [
    ...(fields.event === undefined ? [] : [`event: ${fields.event}`]),
    ...(fields.id === undefined ? [] : [`id: ${fields.id}`]),
    ...fields.data.split("\n").map((line) => (line === "" ? "data:" : `data: ${line}`)),
  ];
  return `${lines.join("\n")}\n\n`;
}

/** The messages of a subscription through the HTTP surface (spec/surfaces/http.md#events). */
export const httpEventMessage = {
  next: (occurrence: Occurrence): string => sseMessage({ event: "next", id: occurrence.cursor, data: JSON.stringify(occurrence) }),
  complete: (): string => sseMessage({ event: "complete", data: "" }),
  error: (failure: CallFailure): string => sseMessage({ event: "error", data: JSON.stringify(callFailureJson(failure)) }),
  keepalive: (): string => ":\n\n",
} as const;

export type ListedCapability = { readonly id: string } & Availability;

export type CapabilityUpdate =
  | { readonly type: "availability"; readonly capabilities: readonly ListedCapability[] }
  | { readonly type: "state"; readonly id: string; readonly value: unknown };

export function parseListedCapability(value: unknown): ListedCapability | undefined {
  if (!isJsonObject(value) || typeof value.id !== "string") return undefined;
  if (value.available === true) return { id: value.id, available: true };
  if (value.available === false && typeof value.reason === "string") return { id: value.id, available: false, reason: value.reason };
  return undefined;
}

export function parseCapabilityUpdate(value: unknown): CapabilityUpdate | undefined {
  if (!isJsonObject(value) || typeof value.type !== "string") return undefined;
  if (value.type === "availability") {
    if (!Array.isArray(value.capabilities)) return undefined;
    const capabilities: ListedCapability[] = [];
    for (const item of value.capabilities) {
      const parsed = parseListedCapability(item);
      if (parsed === undefined) return undefined;
      capabilities.push(parsed);
    }
    return { type: "availability", capabilities };
  }
  if (value.type === "state" && typeof value.id === "string" && value.id.length > 0 && "value" in value) {
    return { type: "state", id: value.id, value: value.value };
  }
  return undefined;
}

/** The messages of `GET {base}/capabilities/stream` (spec/surfaces/http.md#availability-and-state). */
export const httpCapabilityStreamMessage = {
  availability: (capabilities: readonly ListedCapability[]): string =>
    sseMessage({ event: "next", data: JSON.stringify({ type: "availability", capabilities }) }),
  state: (id: string, value: unknown): string =>
    sseMessage({ event: "next", data: JSON.stringify({ type: "state", id, value }) }),
  next: (update: CapabilityUpdate): string =>
    update.type === "availability"
      ? httpCapabilityStreamMessage.availability(update.capabilities)
      : httpCapabilityStreamMessage.state(update.id, update.value),
  complete: httpEventMessage.complete,
  error: httpEventMessage.error,
  keepalive: httpEventMessage.keepalive,
} as const;

/** The capability id of `GET {base}/capabilities/{id}/state`, or `undefined` when `path` is not that route. */
export function httpCapabilityStateId(path: string): string | undefined {
  const prefix = "/capabilities/";
  if (!path.startsWith(prefix) || !path.endsWith(HTTP_CAPABILITY_STATE_SUFFIX)) return undefined;
  const encoded = path.slice(prefix.length, -HTTP_CAPABILITY_STATE_SUFFIX.length);
  if (encoded === "" || encoded.includes("/")) return undefined;
  try {
    return decodeURIComponent(encoded);
  } catch {
    return undefined;
  }
}

export type HttpWsClientMessage =
  | { readonly type: "connection_init"; readonly headers?: Readonly<Record<string, string>> }
  | { readonly type: "ping" }
  | { readonly type: "pong" }
  | {
      readonly type: "subscribe";
      readonly id: string;
      readonly event: string;
      readonly input: unknown;
      readonly cursor?: unknown;
      readonly maxAgeMs?: unknown;
    }
  | { readonly type: "complete"; readonly id: string };

export type HttpWsServerMessage =
  | { readonly type: "connection_ack" }
  | { readonly type: "ping" }
  | { readonly type: "pong" }
  | { readonly type: "subscribed"; readonly id: string }
  | { readonly type: "next"; readonly id: string; readonly payload: Occurrence }
  | { readonly type: "complete"; readonly id: string }
  | { readonly type: "error"; readonly id: string; readonly payload: CallFailure };

const HTTP_HEADER_VALUE = /^[\t\x20-\x7e]*$/;
const WS_PROTECTED_HEADERS: ReadonlySet<string> = new Set(HTTP_WS_PROTECTED_HEADERS);
const CALL_FAILURE_KIND_SET: ReadonlySet<string> = new Set(CALL_FAILURE_KINDS);

const isCallFailureKindValue = (value: unknown): value is CallFailureKind => typeof value === "string" && CALL_FAILURE_KIND_SET.has(value);

/** True when a header name cannot be added or overridden by `connection_init.headers` (spec/surfaces/http.md#websocket-events). */
export function isHttpWsProtectedHeader(name: string): boolean {
  const lower = name.toLowerCase();
  return WS_PROTECTED_HEADERS.has(lower) || lower.startsWith(HTTP_WS_PROTECTED_HEADER_PREFIX);
}

/** Merge `connection_init.headers` onto the headers of the HTTP upgrade request without overriding existing or protected headers. */
export function mergeHttpWsHeaders(upgradeHeaders: Headers, initHeaders?: Readonly<Record<string, string>>): Headers {
  const merged = new Headers(upgradeHeaders);
  if (initHeaders === undefined) return merged;
  for (const [name, value] of Object.entries(initHeaders)) {
    if (!isHttpWsProtectedHeader(name) && !merged.has(name)) merged.set(name, value);
  }
  return merged;
}

/** The WebSocket close code for an HTTP refusal status (400 to 599). */
export const httpWsCloseCode = (status: number): number => HTTP_WS_REFUSAL_CODE_OFFSET + status;

/** Truncate a WebSocket close reason to at most 123 UTF-8 bytes (RFC 6455 section 5.5). */
export function httpWsCloseReason(message: string): string {
  const encoder = new TextEncoder();
  if (encoder.encode(message).byteLength <= HTTP_WS_CLOSE_REASON_MAX_BYTES) return message;
  let result = "";
  let bytes = 0;
  for (const character of message) {
    const size = encoder.encode(character).byteLength;
    if (bytes + size > HTTP_WS_CLOSE_REASON_MAX_BYTES) break;
    result += character;
    bytes += size;
  }
  return result;
}

/** Select the AcidCat WebSocket subprotocol when offered in `Sec-WebSocket-Protocol`. */
export function httpWsSubprotocol(header: string | null): string | undefined {
  if (header === null) return undefined;
  const offered = header.split(",").map((part) => part.trim());
  return offered.includes(HTTP_WS_SUBPROTOCOL) ? HTTP_WS_SUBPROTOCOL : undefined;
}

export const isHttpWsUpgrade = (request: Request): boolean =>
  request.method === "GET" && (request.headers.get("Upgrade") ?? "").trim().toLowerCase() === "websocket";

function parseJsonObject(text: string): JsonObject | undefined {
  try {
    const parsed: unknown = JSON.parse(text);
    return isJsonObject(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

export function parseHttpWsClientMessage(text: string): HttpWsClientMessage | undefined {
  const parsed = parseJsonObject(text);
  if (parsed === undefined || typeof parsed["type"] !== "string") return undefined;
  const type = parsed["type"];
  if (type === "ping") return { type: "ping" };
  if (type === "pong") return { type: "pong" };
  if (type === "connection_init") {
    const rawHeaders = parsed["headers"];
    if (rawHeaders === undefined) return { type: "connection_init" };
    if (!isJsonObject(rawHeaders)) return undefined;
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(rawHeaders)) {
      if (!HTTP_TOKEN.test(name) || typeof value !== "string" || !HTTP_HEADER_VALUE.test(value)) return undefined;
      headers[name] = value;
    }
    return { type: "connection_init", headers };
  }
  if (type === "subscribe") {
    const id = parsed["id"];
    const event = parsed["event"];
    if (typeof id !== "string" || id.length === 0 || typeof event !== "string") return undefined;
    const input = Object.hasOwn(parsed, "input") && parsed["input"] !== undefined ? parsed["input"] : {};
    return {
      type: "subscribe",
      id,
      event,
      input,
      ...(Object.hasOwn(parsed, "cursor") && parsed["cursor"] !== undefined ? { cursor: parsed["cursor"] } : {}),
      ...(Object.hasOwn(parsed, "maxAgeMs") && parsed["maxAgeMs"] !== undefined ? { maxAgeMs: parsed["maxAgeMs"] } : {}),
    };
  }
  if (type === "complete") {
    const id = parsed["id"];
    return typeof id === "string" && id.length > 0 ? { type: "complete", id } : undefined;
  }
  return undefined;
}

export function parseHttpWsServerMessage(text: string): HttpWsServerMessage | undefined {
  const parsed = parseJsonObject(text);
  if (parsed === undefined || typeof parsed["type"] !== "string") return undefined;
  const type = parsed["type"];
  if (type === "connection_ack") return { type: "connection_ack" };
  if (type === "ping") return { type: "ping" };
  if (type === "pong") return { type: "pong" };
  const id = parsed["id"];
  if (typeof id !== "string" || id.length === 0) return undefined;
  if (type === "subscribed") return { type: "subscribed", id };
  if (type === "complete") return { type: "complete", id };
  if (type === "next") {
    const payload = parsed["payload"];
    return isOccurrence(payload) ? { type: "next", id, payload } : undefined;
  }
  if (type === "error") {
    const failure = parseCallFailure(parsed["payload"]);
    return failure === undefined ? undefined : { type: "error", id, payload: failure };
  }
  return undefined;
}

/** Format server messages of the HTTP WebSocket events protocol (spec/surfaces/http.md#websocket-events). */
export const httpWsServerMessage = {
  connectionAck: (): string => '{"type":"connection_ack"}',
  ping: (): string => HTTP_WS_PING,
  pong: (): string => HTTP_WS_PONG,
  subscribed: (id: string): string => JSON.stringify({ type: "subscribed", id }),
  next: (id: string, occurrence: Occurrence): string => JSON.stringify({ type: "next", id, payload: occurrence }),
  complete: (id: string): string => JSON.stringify({ type: "complete", id }),
  error: (id: string, failure: CallFailure): string => JSON.stringify({ type: "error", id, payload: callFailureJson(failure) }),
} as const;

/** Format client messages of the HTTP WebSocket events protocol (spec/surfaces/http.md#websocket-events). */
export const httpWsClientMessage = {
  connectionInit: (headers?: Readonly<Record<string, string>>): string =>
    headers !== undefined && Object.keys(headers).length > 0 ? JSON.stringify({ type: "connection_init", headers }) : '{"type":"connection_init"}',
  ping: (): string => HTTP_WS_PING,
  pong: (): string => HTTP_WS_PONG,
  subscribe: (id: string, event: string, input: unknown, resume?: Resume): string =>
    JSON.stringify({
      type: "subscribe",
      id,
      event,
      input: input ?? {},
      ...(resume?.cursor === undefined ? {} : { cursor: resume.cursor }),
      ...(resume?.maxAgeMs === undefined ? {} : { maxAgeMs: resume.maxAgeMs }),
    }),
  complete: (id: string): string => JSON.stringify({ type: "complete", id }),
} as const;

export type Rejection = "method" | "origin" | "media-type" | "too-large" | "not-utf8";

export type AllowedOrigins = readonly string[] | ((origin: string, request: Request) => boolean);

export function isAllowedOrigin(origin: string, request: Request, allowedOrigins: AllowedOrigins): boolean {
  return typeof allowedOrigins === "function" ? allowedOrigins(origin, request) : allowedOrigins.includes(origin);
}

/** Extract the lowercased media type before any `;` parameters. */
export function parseMediaType(headerValue: string | null): string {
  return ((headerValue ?? "").split(";")[0] ?? "").trim().toLowerCase();
}

function parseQValue(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (!/^(?:0(?:\.[0-9]{0,3})?|1(?:\.0{0,3})?)$/u.test(trimmed)) return undefined;
  return Number(trimmed);
}

/**
 * Negotiate the response format for `POST {base}/capabilities/{id}` from an `Accept` header
 * (spec/surfaces/http.md#binary-capn-proto-payloads). Absent or empty `Accept` defaults to `"json"`.
 * Returns `undefined` when no offered format has `q > 0` (406 Not Acceptable).
 */
export function negotiateHttpCapabilityAccept(acceptHeader: string | null, allowCapnp: boolean): "json" | "capnp" | undefined {
  if (acceptHeader === null || acceptHeader.trim() === "") return "json";
  let jsonSpec = 0;
  let jsonQ = -1;
  let capnpSpec = 0;
  let capnpQ = -1;

  for (const part of acceptHeader.split(",")) {
    const trimmed = part.trim();
    if (trimmed === "") continue;
    const segments = trimmed.split(";");
    const range = (segments[0] ?? "").trim().toLowerCase();
    const slash = range.indexOf("/");
    if (slash <= 0 || slash === range.length - 1) continue;
    let q = 1;
    let valid = true;
    for (let i = 1; i < segments.length; i++) {
      const param = segments[i]?.trim() ?? "";
      if (param === "") continue;
      const eq = param.indexOf("=");
      if (eq <= 0) continue;
      const key = param.slice(0, eq).trim().toLowerCase();
      if (key === "q") {
        const parsed = parseQValue(param.slice(eq + 1));
        if (parsed === undefined) {
          valid = false;
          break;
        }
        q = parsed;
      }
    }
    if (!valid) continue;

    const consider = (target: "json" | "capnp", spec: number) => {
      if (target === "json") {
        if (spec > jsonSpec || (spec === jsonSpec && q > jsonQ)) {
          jsonSpec = spec;
          jsonQ = q;
        }
      } else if (spec > capnpSpec || (spec === capnpSpec && q > capnpQ)) {
        capnpSpec = spec;
        capnpQ = q;
      }
    };

    if (range === "application/json") {
      consider("json", 3);
    } else if (range === HTTP_CAPNP_MEDIA_TYPE) {
      if (allowCapnp) consider("capnp", 3);
    } else if (range === "application/*") {
      consider("json", 2);
      if (allowCapnp) consider("capnp", 2);
    } else if (range === "*/*") {
      consider("json", 1);
      if (allowCapnp) consider("capnp", 1);
    }
  }

  const jsonOk = jsonQ > 0;
  const capnpOk = allowCapnp && capnpQ > 0;
  if (!jsonOk && !capnpOk) return undefined;
  if (jsonOk && !capnpOk) return "json";
  if (capnpOk && !jsonOk) return "capnp";
  if (capnpQ > jsonQ) return "capnp";
  if (jsonQ > capnpQ) return "json";
  if (capnpSpec > jsonSpec) return "capnp";
  return "json";
}

/** The first rule that a request breaks, before its body is read: method, origin, media type, declared length. */
export function screenRequest(
  request: Request,
  rules: {
    readonly methods: readonly string[];
    readonly allowedOrigins: AllowedOrigins;
    readonly mediaType: string | readonly string[];
    readonly maximumBytes: number;
  },
): Rejection | undefined {
  if (!rules.methods.includes(request.method)) return "method";
  const origin = request.headers.get("Origin");
  if (origin !== null && !isAllowedOrigin(origin, request, rules.allowedOrigins)) return "origin";
  if (request.method === "GET" || request.method === "HEAD") return undefined;
  const mediaType = parseMediaType(request.headers.get("Content-Type"));
  const allowed = typeof rules.mediaType === "string" ? mediaType === rules.mediaType : rules.mediaType.includes(mediaType);
  if (!allowed) return "media-type";
  const declared = Number(request.headers.get("Content-Length") ?? "");
  if (Number.isFinite(declared) && declared > rules.maximumBytes) return "too-large";
  return undefined;
}

export const MCP_REJECTIONS: { readonly [R in Rejection]: { readonly status: number; readonly code?: number } } = REJECTIONS;

/** The status of a rejected request through the HTTP surface (spec/surfaces/http.md). It is the status of the same rejection through MCP. */
export const httpRejectionStatus = (reason: Rejection): number => REJECTIONS[reason].status;

/** Echo the valid HTTP header name tokens from `Access-Control-Request-Headers`, or fall back to `fallback` when absent or empty. */
export function corsAllowHeaders(requested: string | null, fallback: string): string {
  if (requested === null) return fallback;
  const tokens = requested
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => HTTP_TOKEN.test(entry));
  return tokens.length === 0 ? fallback : tokens.join(", ");
}

/** Merge `additions` into a `Vary` header value without duplicating tokens (case-insensitive). */
export function mergeVaryHeader(existing: string | null, additions: readonly string[]): string {
  const values = existing === null ? [] : existing.split(",").map((entry) => entry.trim()).filter((entry) => entry !== "");
  const seen = new Set(values.map((entry) => entry.toLowerCase()));
  for (const addition of additions) {
    const key = addition.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      values.push(addition);
    }
  }
  return values.join(", ");
}

export function mcpSubscribeError(failure: CallFailure): { readonly code: number; readonly message: string; readonly data?: JsonObject } {
  const retryAfter = normalizeRetryAfterSeconds(failure.kind, failure.retryAfterSeconds);
  const retryData = retryAfter === undefined ? {} : { retryAfterSeconds: retryAfter };
  if (failure.kind === "unknown-capability") return { code: MCP_EVENT_ERRORS.notFound, message: failure.message, data: { kind: "event" } };
  if (failure.kind === "unauthenticated" || failure.kind === "forbidden") return { code: MCP_EVENT_ERRORS.forbidden, message: failure.message, data: { kind: failure.kind } };
  if (failure.kind === "rate-limited") return { code: MCP_EVENT_ERRORS.resourceExhausted, message: failure.message, data: { kind: "rate-limited", ...retryData } };
  if (failure.kind === "unavailable") return { code: MCP_EVENT_ERRORS.internal, message: failure.message, data: { kind: "unavailable", ...retryData } };
  if (failure.kind === "invalid-input") return { code: MCP_EVENT_ERRORS.invalidParams, message: failure.message };
  return { code: MCP_EVENT_ERRORS.internal, message: failure.message };
}

/** An entry of `events/list`. `input` and `payload` are the bundled schemas. */
export function mcpEventEntry(
  id: string,
  description: string,
  input: JsonObject | undefined,
  payload: JsonObject | undefined,
  webhook = false,
): JsonObject {
  return {
    name: id,
    description,
    delivery: webhook ? ["push", "poll", "webhook"] : ["push", "poll"],
    inputSchema: input ?? { type: "object" },
    payloadSchema: payload ?? { type: "object" },
  };
}

/** The params of `notifications/events/event` for an occurrence: the occurrence without `truncated`. */
export function mcpEventParams(occurrence: Occurrence, subscriptionId: string | number): JsonObject {
  const { truncated: _, ...rest } = occurrence;
  return { ...rest, _meta: { [MCP_SUBSCRIPTION_ID]: subscriptionId } };
}

/** A valid `heartbeatMs` of `events/stream`: absent, `null`, or an integer that is 1 or more (spec/surfaces/mcp.md#push). */
export const isMcpHeartbeatSuggestion = (value: unknown): value is number | null | undefined =>
  value === undefined || value === null || (typeof value === "number" && Number.isSafeInteger(value) && value >= 1);

/** The heartbeat interval that the server grants for a valid suggestion, or `deploymentMs` with no suggestion. */
export function mcpHeartbeatGrant(suggestion: number | null | undefined, deploymentMs: number): number {
  if (suggestion === null || suggestion === undefined) return deploymentMs;
  return Math.min(MCP_HEARTBEAT_MAX_MS, Math.max(MCP_HEARTBEAT_MIN_MS, suggestion));
}

const NAMED_METHODS: ReadonlySet<string> = new Set(MCP_NAMED_METHODS);
const URI_NAMED_METHODS: ReadonlySet<string> = new Set(MCP_URI_NAMED_METHODS);

/** The member of `params` that the `Mcp-Name` header of a method mirrors, or `undefined` when the method has no `Mcp-Name` header. */
export function mcpNameParam(method: string): "name" | "uri" | undefined {
  if (NAMED_METHODS.has(method)) return "name";
  if (URI_NAMED_METHODS.has(method)) return "uri";
  return undefined;
}

const BASE64_PREFIX = "=?base64?";
const BASE64_SUFFIX = "?=";

const isSentinel = (value: string): boolean => value.length >= BASE64_PREFIX.length + BASE64_SUFFIX.length && value.startsWith(BASE64_PREFIX) && value.endsWith(BASE64_SUFFIX);

/** The value of an `Mcp-Name` or `Mcp-Param-{Name}` header for a text: the text, or the base64 sentinel form when the text is not a safe header value. */
export function encodeMcpHeaderValue(text: string): string {
  const safe = /^(?:[\x21-\x7e](?:[\t\x20-\x7e]*[\x21-\x7e])?)?$/.test(text) && !isSentinel(text);
  if (safe) return text;
  return `${BASE64_PREFIX}${base64OfBytes(new TextEncoder().encode(text))}${BASE64_SUFFIX}`;
}

function base64OfBytes(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export function decodeMcpHeaderValue(value: string): string | undefined {
  if (!isSentinel(value)) return /^[\t\x20-\x7e]*$/.test(value) ? value : undefined;
  const encoded = value.slice(BASE64_PREFIX.length, -BASE64_SUFFIX.length);
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(encoded) || encoded.length % 4 !== 0) return undefined;
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(Uint8Array.from(atob(encoded), (character) => character.charCodeAt(0)));
  } catch {
    return undefined;
  }
}

/** A property of an input schema with an `x-mcp-header` annotation: the name after `Mcp-Param-`, and the path of the property in the arguments. */
export interface McpHeaderProperty {
  readonly header: string;
  readonly path: readonly string[];
}

/** The properties with an `x-mcp-header` annotation that a chain of `properties` keys reaches from the root of a bundled input schema. */
export function mcpHeaderProperties(inputSchema: unknown): readonly McpHeaderProperty[] {
  const found: McpHeaderProperty[] = [];
  const visit = (schema: unknown, path: readonly string[]) => {
    const properties = isJsonObject(schema) ? schema["properties"] : undefined;
    if (!isJsonObject(properties)) return;
    for (const [name, property] of Object.entries(properties)) {
      const header = isJsonObject(property) ? property["x-mcp-header"] : undefined;
      if (typeof header === "string") found.push({ header, path: [...path, name] });
      visit(property, [...path, name]);
    }
  };
  visit(inputSchema, []);
  return found;
}

export const isHttpToken = (name: string): boolean => HTTP_TOKEN.test(name);

const HTTP_TOKEN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const MCP_HEADER_TYPES: ReadonlySet<unknown> = new Set(["string", "integer", "boolean"]);
const SCHEMA_MAPS: ReadonlySet<string> = new Set(["$defs", "patternProperties", "dependentSchemas"]);

const pointerOf = (path: readonly string[]): string => path.map((key) => `/${key.replaceAll("~", "~0").replaceAll("/", "~1")}`).join("");

/**
 * The errors of the `x-mcp-header` members of a bundled input schema (spec/surfaces/mcp.md#header-annotations). Each
 * error names the location of the member as a JSON pointer into the bundled schema.
 */
export function mcpHeaderErrors(inputSchema: unknown): string[] {
  const errors: string[] = [];
  const seen = new Map<string, string>();
  const visit = (node: unknown, path: readonly string[], onChain: boolean) => {
    if (Array.isArray(node)) {
      node.forEach((item, index) => visit(item, [...path, String(index)], false));
      return;
    }
    if (!isJsonObject(node)) return;
    if (Object.hasOwn(node, "x-mcp-header")) {
      const header = node["x-mcp-header"];
      const where = `the x-mcp-header at ${pointerOf(path) || "the root"}`;
      if (!onChain || path.length === 0) errors.push(`${where} is not on a property that a chain of properties members reaches from the root`);
      else if (typeof header !== "string" || !HTTP_TOKEN.test(header)) errors.push(`${where} is ${JSON.stringify(header)}, which is not an HTTP token`);
      else if (!MCP_HEADER_TYPES.has(node["type"])) errors.push(`${where} is on a property whose type is not string, integer or boolean`);
      else {
        const earlier = seen.get(header.toLowerCase());
        if (earlier === undefined) seen.set(header.toLowerCase(), pointerOf(path));
        else errors.push(`${where} is ${JSON.stringify(header)}, which the x-mcp-header at ${earlier} already names without regard to case`);
      }
    }
    for (const [key, value] of Object.entries(node)) {
      if ((key === "properties" || SCHEMA_MAPS.has(key)) && isJsonObject(value)) {
        for (const [name, schema] of Object.entries(value)) visit(schema, [...path, key, name], onChain && key === "properties");
      } else {
        visit(value, [...path, key], false);
      }
    }
  };
  visit(inputSchema, [], true);
  return errors;
}

function argumentAt(args: unknown, path: readonly string[]): unknown {
  let value = args;
  for (const key of path) value = isJsonObject(value) && Object.hasOwn(value, key) ? value[key] : undefined;
  return value;
}

function headerTextOf(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (typeof value === "boolean") return String(value);
  if (typeof value === "number" && Number.isSafeInteger(value)) return String(value);
  return undefined;
}

/** The `Mcp-Param-{Name}` headers that a client sends through HTTP for the arguments of a request, encoded. */
export function mcpParamHeaders(inputSchema: unknown, args: unknown): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const { header, path } of mcpHeaderProperties(inputSchema)) {
    const text = headerTextOf(argumentAt(args, path));
    if (text !== undefined) headers[`Mcp-Param-${header}`] = encodeMcpHeaderValue(text);
  }
  return headers;
}

function paramAgrees(header: string | null, value: unknown): boolean {
  if (value === undefined || value === null) return header === null;
  const decoded = header === null ? undefined : decodeMcpHeaderValue(header);
  if (decoded === undefined) return false;
  if (typeof value === "number") return Number.isSafeInteger(value) && decoded.trim() !== "" && Number(decoded) === value;
  return headerTextOf(value) === decoded;
}

/**
 * Why the headers of a request of revision 2026-07-28 through HTTP do not agree with its body, or `undefined` when they
 * agree (spec/surfaces/mcp.md#http). `inputSchema` is the bundled input schema of the tool or the event that the
 * request names, or `undefined` when the server does not know it. The server answers a mismatch with the status 400 and
 * `MCP_HEADER_MISMATCH`.
 */
export function mcpHeaderMismatch(header: (name: string) => string | null, method: string, params: JsonObject, inputSchema: unknown): string | undefined {
  if (header("Mcp-Method") !== method) return "The Mcp-Method header does not agree with the method of the request.";
  const named = mcpNameParam(method);
  if (named !== undefined) {
    const name = header("Mcp-Name");
    if (typeof params[named] !== "string" || name === null || decodeMcpHeaderValue(name) !== params[named]) return `The Mcp-Name header does not agree with params.${named}.`;
  }
  for (const { header: name, path } of mcpHeaderProperties(inputSchema)) {
    if (!paramAgrees(header(`Mcp-Param-${name}`), argumentAt(params["arguments"], path))) return `The Mcp-Param-${name} header does not agree with params.arguments.${path.join(".")}.`;
  }
  return undefined;
}

/**
 * Order strings by Unicode code point. The `<` operator compares UTF-16 code units, which put a character after U+FFFF
 * before a character from U+E000 to U+FFFF.
 */
export function byCodePoint(left: string, right: string): number {
  const a = Array.from(left, (character) => character.codePointAt(0) ?? 0);
  const b = Array.from(right, (character) => character.codePointAt(0) ?? 0);
  for (let i = 0; i < Math.min(a.length, b.length); i += 1) {
    const difference = (a[i] ?? 0) - (b[i] ?? 0);
    if (difference !== 0) return difference;
  }
  return a.length - b.length;
}

/** The canonical JSON of a value (spec/surfaces/mcp.md#canonical-json): no spaces, and the keys of each object in code point order. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (isJsonObject(value)) {
    const keys = Object.keys(value).sort(byCodePoint);
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** The defaults of poll delivery (spec/surfaces/mcp.md#poll). */
export const MCP_POLL_DEFAULTS = { leaseMs: 300_000, bufferLimit: 1000, maxEvents: 100, nextPollMs: 2000 } as const;

/** Where a poll cursor points: a lease, a position in its buffer, and the last cursor of the provider. */
export interface PollPosition {
  readonly lease: string;
  readonly position: number;
  readonly provider?: string;
}

/** The cursor of a poll position. Only the server reads it. */
export function encodePollCursor(position: PollPosition): string {
  const parts = position.provider === undefined ? [position.lease, position.position] : [position.lease, position.position, position.provider];
  return `p1.${base64UrlOfText(JSON.stringify(parts))}`;
}

export function decodePollCursor(cursor: string): PollPosition | undefined {
  if (!cursor.startsWith("p1.")) return undefined;
  let parts: unknown;
  try {
    parts = JSON.parse(textOfBase64Url(cursor.slice(3)));
  } catch {
    return undefined;
  }
  if (!Array.isArray(parts) || parts.length < 2 || parts.length > 3) return undefined;
  const items: readonly unknown[] = parts;
  const [lease, position, provider] = items;
  if (typeof lease !== "string" || typeof position !== "number" || !Number.isSafeInteger(position) || position < 0) return undefined;
  if (provider !== undefined && typeof provider !== "string") return undefined;
  return provider === undefined ? { lease, position } : { lease, position, provider };
}

function base64UrlOfText(text: string): string {
  return base64OfBytes(new TextEncoder().encode(text)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function textOfBase64Url(text: string): string {
  const binary = atob(text.replaceAll("-", "+").replaceAll("_", "/"));
  return new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(binary, (character) => character.charCodeAt(0)));
}

/** The defaults of webhook delivery (spec/surfaces/mcp.md#webhook). */
export const MCP_WEBHOOK_DEFAULTS = {
  maxTtlMs: 3_600_000,
  minTtlMs: 60_000,
  maxSubscriptions: 100,
  attempts: 5,
  retryWindowMs: 900_000,
  timeoutMs: 5000,
  rotationGraceMs: 300_000,
} as const;

/** The reasons of a `CallbackEndpointError`, and the values of `lastError` (spec/surfaces/mcp.md#webhook). */
export const WEBHOOK_ERRORS = ["challenge_failed", "connection_refused", "timeout", "tls_error", "http_4xx", "http_5xx"] as const;

export type WebhookError = (typeof WEBHOOK_ERRORS)[number];

/** The bytes of a Standard Webhooks secret: `whsec_` and the base64 of 24 to 64 bytes. `undefined` when it is not valid. */
export function webhookSecretBytes(secret: string): Uint8Array<ArrayBuffer> | undefined {
  if (!secret.startsWith("whsec_")) return undefined;
  const text = secret.slice(6);
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(text) || text.length % 4 !== 0) return undefined;
  let binary: string;
  try {
    binary = atob(text);
  } catch {
    return undefined;
  }
  return binary.length >= 24 && binary.length <= 64 ? Uint8Array.from(binary, (character) => character.charCodeAt(0)) : undefined;
}

/** The lifetime that the server grants for a suggested `ttlMs` (spec/surfaces/mcp.md#webhook). */
export function webhookGrantMs(ttlMs: number | null | undefined, limits: { readonly maxTtlMs: number; readonly minTtlMs: number }): number {
  if (ttlMs === null || ttlMs === undefined) return limits.maxTtlMs;
  return Math.min(limits.maxTtlMs, Math.max(limits.minTtlMs, ttlMs));
}

/** The text that a Standard Webhooks signature covers. */
export const webhookSignedText = (webhookId: string, timestamp: number, body: string): string => `${webhookId}.${timestamp}.${body}`;

/**
 * The `webhook-signature` header: one `v1,` signature for each secret, then one `v1a,` signature for each signing key,
 * with a space between them (spec/surfaces/mcp.md#webhook).
 */
export async function webhookSignature(secrets: readonly string[], webhookId: string, timestamp: number, body: string, signingKeys: readonly CryptoKey[] = []): Promise<string> {
  const content = new TextEncoder().encode(webhookSignedText(webhookId, timestamp, body));
  const signatures: string[] = [];
  for (const secret of secrets) {
    const bytes = webhookSecretBytes(secret);
    if (bytes === undefined) throw new TypeError("A webhook secret is not valid.");
    const key = await crypto.subtle.importKey("raw", bytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    signatures.push(`v1,${base64OfBytes(new Uint8Array(await crypto.subtle.sign("HMAC", key, content)))}`);
  }
  for (const key of signingKeys) signatures.push(`v1a,${base64OfBytes(new Uint8Array(await crypto.subtle.sign("Ed25519", key, content)))}`);
  return signatures.join(" ");
}

function bytesOfBase64Url(text: string): Uint8Array<ArrayBuffer> | undefined {
  if (!/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1) return undefined;
  const binary = atob(text.replaceAll("-", "+").replaceAll("_", "/"));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

/** A signing key of webhook delivery: the `kid` and the 32 bytes of the Ed25519 seed `d` of a private JWK. */
export interface WebhookSigningSeed {
  readonly kid: string;
  readonly seed: Uint8Array<ArrayBuffer>;
}

export interface WebhookSigningKey {
  readonly privateKey: CryptoKey;
  readonly publicJwk: JsonObject;
}

/** A signing key of webhook delivery, as a private JWK of an Ed25519 key. The server takes the public key from `d`. */
export interface WebhookSigningJwk {
  readonly kty: "OKP";
  readonly crv: "Ed25519";
  readonly kid: string;
  /** The seed of the key: the base64url of 32 bytes, with no padding. */
  readonly d: string;
  readonly x?: string | undefined;
}

export interface WebhookPublication {
  readonly signingKeys?: readonly WebhookSigningJwk[] | undefined;
  readonly egressIpRanges?: readonly string[] | undefined;
}

/**
 * Read the signing keys and the egress ranges of webhook delivery (spec/surfaces/mcp.md#webhook). Each key is a private
 * JWK of an Ed25519 key. Throws a `TypeError` for a key of another form, two keys with the same `kid`, or a range that
 * is not CIDR text, so that a server with such settings fails when it starts.
 */
export function readWebhookPublication(publication: WebhookPublication): readonly WebhookSigningSeed[] {
  const seeds = (publication.signingKeys ?? []).map((key, index) => {
    const seed = signingSeedOf(key);
    if (seed === undefined) throw new TypeError(`Signing key ${index} must be a private JWK with kty "OKP", crv "Ed25519", a kid that is not empty, and d, the base64url of 32 bytes.`);
    return seed;
  });
  const kids = seeds.map((each) => each.kid);
  const repeated = kids.find((kid, index) => kids.indexOf(kid) !== index);
  if (repeated !== undefined) throw new TypeError(`Two signing keys have the kid ${JSON.stringify(repeated)}.`);
  for (const range of publication.egressIpRanges ?? []) {
    if (!isCidr(range)) throw new TypeError(`The egress range ${JSON.stringify(range)} is not CIDR text, for example 203.0.113.0/24 or 2001:db8::/32.`);
  }
  return seeds;
}

function signingSeedOf(key: unknown): WebhookSigningSeed | undefined {
  if (!isJsonObject(key) || key["kty"] !== "OKP" || key["crv"] !== "Ed25519") return undefined;
  const { kid, d } = key;
  if (typeof kid !== "string" || kid === "" || typeof d !== "string" || d.length !== 43) return undefined;
  const seed = bytesOfBase64Url(d);
  return seed?.length === 32 ? { kid, seed } : undefined;
}

const PKCS8_ED25519_PREFIX = [0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20];

export async function importWebhookSigningKey({ kid, seed }: WebhookSigningSeed): Promise<WebhookSigningKey> {
  const pkcs8 = new Uint8Array([...PKCS8_ED25519_PREFIX, ...seed]);
  const exportable = await crypto.subtle.importKey("pkcs8", pkcs8, { name: "Ed25519" }, true, ["sign"]);
  const { x } = await crypto.subtle.exportKey("jwk", exportable);
  if (x === undefined) throw new TypeError("The runtime gives no public key for an Ed25519 key.");
  const privateKey = await crypto.subtle.importKey("pkcs8", pkcs8, { name: "Ed25519" }, false, ["sign"]);
  return { privateKey, publicJwk: { kty: "OKP", crv: "Ed25519", kid, x } };
}

/**
 * The `webhooks` member of the entry `io.modelcontextprotocol/events` in the `extensionsInfo` of a Server Card, or
 * `undefined` when the deployment publishes nothing (spec/surfaces/mcp.md#server-card).
 */
export function webhookCardInfo(publicJwks: readonly JsonObject[], egressIpRanges: readonly string[]): JsonObject | undefined {
  if (publicJwks.length === 0 && egressIpRanges.length === 0) return undefined;
  return {
    ...(publicJwks.length === 0 ? {} : { signingKeys: { keys: [...publicJwks] } }),
    ...(egressIpRanges.length === 0 ? {} : { egressIpRanges: [...egressIpRanges] }),
  };
}

/** Tell if a text is CIDR text: an IPv4 address and a prefix length from 0 to 32, or an IPv6 address and one from 0 to 128. */
export function isCidr(text: string): boolean {
  const slash = text.lastIndexOf("/");
  const address = text.slice(0, slash);
  const prefixLength = text.slice(slash + 1);
  if (slash === -1 || !/^(0|[1-9][0-9]{0,2})$/.test(prefixLength)) return false;
  if (ipv4Bytes(address) !== undefined) return Number(prefixLength) <= 32;
  return ipv6Words(address) !== undefined && Number(prefixLength) <= 128;
}

export interface McpServerCardSettings {
  /**
   * The name, in reverse-DNS form with one `/`, for example `com.example/aircon`. The default comes from the host of
   * the URL of the server and the name of the server: `com.example.aircon/<name>` for `aircon.example.com`.
   */
  readonly name?: string | undefined;
  /**
   * The description, from 1 to 100 characters. The default is the description of the catalog, shortened to 100
   * characters.
   */
  readonly description?: string | undefined;
  /**
   * The absolute `http` or `https` URL of the server in the card, with a host. The default is the URL of the request of
   * the card, without `/server-card`. Give it when a platform in front of the server ends TLS, because the server then
   * gets `http` URLs.
   */
  readonly url?: string | undefined;
}

/** What the server tells about itself, from which a Server Card takes its defaults. */
export interface McpServerCardServer {
  /** The `name` of `serverInfo` in `server/discover`. */
  readonly name: string;
  /** The `version` of `serverInfo` in `server/discover`. */
  readonly version: string;
  /** The texts from which the default description comes, in order. The first one that is not empty is the description. */
  readonly descriptions: readonly (string | undefined)[];
}

export interface McpServerCardIdentity {
  /** The name that the deployment gives, or `undefined` for the default name of each request. */
  readonly name: string | undefined;
  readonly serverName: string;
  readonly version: string;
  readonly description: string;
  readonly url: string | undefined;
}

const SERVER_CARD_NAME = /^[a-zA-Z0-9.-]+\/[a-zA-Z0-9._-]+$/;

const characterCount = (text: string): number => Array.from(text).length;

function httpHost(url: string): string | undefined {
  if (/\s/.test(url) || !URL.canParse(url)) return undefined;
  const parsed = new URL(url);
  if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || parsed.hostname === "") return undefined;
  return parsed.hostname;
}

/** Tell if the deployment gives signing keys or egress ranges, which only a Server Card publishes. */
export const publishesOnServerCard = (publication: WebhookPublication | undefined): boolean =>
  (publication?.signingKeys?.length ?? 0) > 0 || (publication?.egressIpRanges?.length ?? 0) > 0;

/**
 * Tell if a version is a range, as the Server Card extension refuses: it starts with `^`, `~`, `<`, `>` or `=`, has
 * `||`, has a white space before a `-`, or a part of it before the first `-` or `+` is `x`, `X` or `*`.
 */
export function isVersionRange(version: string): boolean {
  const text = version.trim();
  if (/^[\^~<>=]/.test(text) || text.includes("||") || /\s-/.test(text)) return true;
  const release = text.split(/[-+]/, 1)[0] ?? "";
  return release.split(".").some((part) => part === "x" || part === "X" || part === "*");
}

/**
 * Check the settings of the Server Card when the server starts (spec/surfaces/mcp.md#server-card), and give
 * `undefined` when the deployment turns the card off with `false`. Throws a `TypeError` for a given name that is not
 * in reverse-DNS form, a given description that is empty or too long, or a given URL that is not an
 * absolute `http` or `https` URL with a host. With the card off, throws a `TypeError` if `publishesWebhookInfo` is
 * true: no receiver can then get the signing keys and the egress ranges.
 */
export function mcpServerCardSettings(settings: McpServerCardSettings | false | undefined, publishesWebhookInfo: boolean): McpServerCardSettings | undefined {
  if (settings === false) {
    if (publishesWebhookInfo) {
      throw new TypeError("Webhook signing keys and egress ranges need a Server Card, because a receiver gets them only from the card. Turn the Server Card on, or remove the signing keys and the egress ranges.");
    }
    return undefined;
  }
  const card = settings ?? {};
  const { name, description, url } = card;
  if (name !== undefined && (!SERVER_CARD_NAME.test(name) || characterCount(name) < MCP_SERVER_CARD_NAME_MIN_LENGTH || characterCount(name) > MCP_SERVER_CARD_NAME_MAX_LENGTH)) {
    throw new TypeError(`The name of the Server Card ${JSON.stringify(name)} must have the reverse-DNS form with one /, for example com.example/aircon, and ${MCP_SERVER_CARD_NAME_MIN_LENGTH} to ${MCP_SERVER_CARD_NAME_MAX_LENGTH} characters.`);
  }
  if (description !== undefined && (description === "" || characterCount(description) > MCP_SERVER_CARD_DESCRIPTION_MAX_LENGTH)) {
    throw new TypeError(`The description of the Server Card must have 1 to ${MCP_SERVER_CARD_DESCRIPTION_MAX_LENGTH} characters.`);
  }
  if (url !== undefined && httpHost(url) === undefined) {
    throw new TypeError(`The URL of the Server Card ${JSON.stringify(url)} must be an absolute http or https URL with a host.`);
  }
  return card;
}

/**
 * The identity of a Server Card, from its checked settings and from what the server tells about itself. Throws a
 * `TypeError` for a version that is a range or is too long.
 */
export function mcpServerCardIdentity(settings: McpServerCardSettings, server: McpServerCardServer): McpServerCardIdentity {
  const { version } = server;
  if (characterCount(version) > MCP_SERVER_CARD_VERSION_MAX_LENGTH) {
    throw new TypeError(`The version of a server with a Server Card must have ${MCP_SERVER_CARD_VERSION_MAX_LENGTH} characters or less.`);
  }
  if (isVersionRange(version)) throw new TypeError(`The version of a server with a Server Card ${JSON.stringify(version)} must be one version, not a range such as ^1.2.3, >=1.2.3 or 1.x.`);
  return {
    name: settings.name,
    serverName: server.name,
    version,
    description: settings.description ?? mcpServerCardDescription(server.descriptions),
    url: settings.url,
  };
}

const DEFAULT_SERVER_CARD_DESCRIPTION = "MCP server";

/**
 * The default description of a Server Card: the first text that is not empty, or else `MCP server`. A text longer than
 * the longest description of a card is cut, and ends with `…`.
 */
export function mcpServerCardDescription(texts: readonly (string | undefined)[]): string {
  const text = texts.find((each) => each !== undefined && each !== "") ?? DEFAULT_SERVER_CARD_DESCRIPTION;
  const characters = Array.from(text);
  return characters.length <= MCP_SERVER_CARD_DESCRIPTION_MAX_LENGTH ? text : `${characters.slice(0, MCP_SERVER_CARD_DESCRIPTION_MAX_LENGTH - 1).join("")}…`;
}

const FALLBACK_SERVER_CARD_NAMESPACE = "local";

/**
 * The default name of a Server Card (spec/surfaces/mcp.md#server-card), from the host of the URL of the server, with or
 * without a port, and the name of the server.
 */
export function mcpServerCardName(host: string, serverName: string): string {
  const server = serverName.replace(/[^a-zA-Z0-9._-]/gu, "-").slice(0, MCP_SERVER_CARD_NAME_PART_MAX_LENGTH) || "mcp";
  return `${serverCardNamespace(host)}/${server}`;
}

function serverCardNamespace(host: string): string {
  if (host.startsWith("[")) return FALLBACK_SERVER_CARD_NAMESPACE;
  const hostname = host
    .replace(/:[0-9]*$/, "")
    .replace(/\.$/, "")
    .replace(/[A-Z]/g, (letter) => letter.toLowerCase());
  const labels = hostname.split(".");
  if (hostname === "" || /^[0-9]+$/.test(labels.at(-1) ?? "")) return FALLBACK_SERVER_CARD_NAMESPACE;
  const namespace = labels.reverse().join(".").replace(/[^a-zA-Z0-9.-]/gu, "-");
  return namespace.length >= MCP_SERVER_CARD_NAME_PART_MAX_LENGTH ? FALLBACK_SERVER_CARD_NAMESPACE : namespace;
}

/**
 * A Server Card (spec/surfaces/mcp.md#server-card). `url` is the URL of the server, from the request of the card.
 * `supportedProtocolVersions` are the revisions that the server serves at that URL.
 */
export function mcpServerCard(identity: McpServerCardIdentity, url: string, webhooks: JsonObject | undefined, supportedProtocolVersions: readonly string[] = [MCP_PROTOCOL_VERSION]): JsonObject {
  const remoteUrl = identity.url ?? url;
  return {
    $schema: MCP_SERVER_CARD_SCHEMA,
    name: identity.name ?? mcpServerCardName(httpHost(remoteUrl) ?? "", identity.serverName),
    version: identity.version,
    description: identity.description,
    remotes: [
      {
        type: "streamable-http",
        url: remoteUrl,
        supportedProtocolVersions: [...supportedProtocolVersions],
        ...(webhooks === undefined ? {} : { extensionsInfo: { [MCP_EVENTS_EXTENSION]: { webhooks } } }),
      },
    ],
  };
}

const MCP_CLIENT_CAPABILITIES_KEY = "io.modelcontextprotocol/clientCapabilities";
const MCP_SERVER_INFO_KEY = "io.modelcontextprotocol/serverInfo";

/**
 * The MCP headers and the body of a request of revision 2026-07-28 that a wrapper sends, with no session, to the server
 * that it wraps. The `_meta` of `params` stays, and gets the revision and empty client capabilities. The caller gives
 * `Content-Type`, so that the server still rejects the media type of a request that is not JSON.
 */
export function mcpWrappedRequest(method: string, params: JsonObject = {}): { readonly headers: { readonly [name: string]: string }; readonly body: string } {
  const named = mcpNameParam(method);
  const name = named === undefined ? undefined : params[named];
  const headers = {
    Accept: `application/json, ${SSE_MEDIA_TYPE}`,
    "MCP-Protocol-Version": MCP_PROTOCOL_VERSION,
    "Mcp-Method": method,
    ...(typeof name === "string" ? { "Mcp-Name": encodeMcpHeaderValue(name) } : {}),
  };
  const given = params["_meta"];
  const meta = { ...(isJsonObject(given) ? given : {}), [MCP_PROTOCOL_VERSION_KEY]: MCP_PROTOCOL_VERSION, [MCP_CLIENT_CAPABILITIES_KEY]: {} };
  return { headers, body: JSON.stringify({ jsonrpc: "2.0", id: 0, method, params: { ...params, _meta: meta } }) };
}

/** What a client reads from the result of `server/discover`. A member is `undefined` when the result does not have it in the right form. */
export interface McpDiscovered {
  readonly name: string | undefined;
  readonly version: string | undefined;
  readonly instructions: string | undefined;
  readonly supportedVersions: readonly string[] | undefined;
  readonly capabilities: JsonObject | undefined;
}

export function mcpDiscovered(result: JsonObject): McpDiscovered {
  const meta = result["_meta"];
  const info = isJsonObject(meta) ? meta[MCP_SERVER_INFO_KEY] : undefined;
  const text = (value: unknown) => (typeof value === "string" ? value : undefined);
  const { instructions, supportedVersions, capabilities } = result;
  return {
    name: isJsonObject(info) ? text(info["name"]) : undefined,
    version: isJsonObject(info) ? text(info["version"]) : undefined,
    instructions: text(instructions),
    supportedVersions: Array.isArray(supportedVersions) && supportedVersions.every((each) => typeof each === "string") ? supportedVersions : undefined,
    capabilities: isJsonObject(capabilities) ? capabilities : undefined,
  };
}

export function mcpServerUrlOfCardRequest(request: Request): string | undefined {
  const url = new URL(request.url);
  if (!url.pathname.endsWith(MCP_SERVER_CARD_PATH)) return undefined;
  return `${url.origin}${url.pathname.slice(0, -MCP_SERVER_CARD_PATH.length)}`;
}

const SERVER_CARD_HEADERS = { ...MCP_SERVER_CARD_CORS_HEADERS, "Cache-Control": MCP_SERVER_CARD_CACHE_CONTROL } as const;

/**
 * The answer to a request to the URL of a Server Card that is not a `GET` request: the CORS headers for `OPTIONS`, and
 * 405 for other methods (spec/surfaces/mcp.md#server-card). `undefined` for a `GET` request.
 */
export function mcpServerCardPreflight(request: Request): Response | undefined {
  if (request.method === "GET") return undefined;
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: SERVER_CARD_HEADERS });
  return new Response(null, { status: 405, headers: { Allow: "GET, OPTIONS" } });
}

/**
 * The answer to a request to the URL of a Server Card: the card for `GET`, the CORS headers for `OPTIONS`, and 405 for
 * other methods (spec/surfaces/mcp.md#server-card).
 */
export async function mcpServerCardResponse(request: Request, card: JsonObject): Promise<Response> {
  const preflight = mcpServerCardPreflight(request);
  if (preflight !== undefined) return preflight;
  const text = JSON.stringify(card);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  const etag = `"${Array.from(digest.slice(0, 16), (byte) => byte.toString(16).padStart(2, "0")).join("")}"`;
  const headers = { ...SERVER_CARD_HEADERS, ETag: etag };
  const tags = (request.headers.get("If-None-Match") ?? "").split(",").map((each) => each.trim());
  if (tags.includes(etag) || tags.includes("*")) return new Response(null, { status: 304, headers });
  return new Response(text, { status: 200, headers: { ...headers, "Content-Type": MCP_SERVER_CARD_MEDIA_TYPE } });
}

/** The subscription id of a webhook subscription: `sub_` and 16 hexadecimal digits of the SHA-256 of its key. */
export async function webhookSubscriptionId(principal: string, url: string, id: string, input: unknown): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonicalJson([principal, url, id, input]))));
  return `sub_${Array.from(digest.slice(0, 8), (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

/**
 * Tell if an IP address is globally routable: not in a special-purpose range of the IANA IPv4 and IPv6 registries that
 * is not global, for example loopback, private, link-local, shared, documentation or multicast addresses.
 */
export function isGloballyRoutable(address: string): boolean {
  const ipv4 = ipv4Bytes(address);
  if (ipv4 !== undefined) return isGlobalIpv4(ipv4);
  const ipv6 = ipv6Words(address);
  if (ipv6 === undefined) return false;
  if (inIpv6Range(ipv6, IPV4_MAPPED)) {
    const [g = 0, h = 0] = ipv6.slice(6);
    return isGlobalIpv4([g >> 8, g & 255, h >> 8, h & 255]);
  }
  if (IPV6_NOT_GLOBAL.some((range) => inIpv6Range(ipv6, range))) return false;
  return inIpv6Range(ipv6, IPV6_GLOBAL_UNICAST);
}

interface Ipv6Range {
  readonly words: readonly number[];
  readonly prefixLength: number;
}

function ipv6Range(cidr: string): Ipv6Range {
  const [address = "", prefixLength = ""] = cidr.split("/");
  const words = ipv6Words(address);
  if (words === undefined || !/^\d+$/.test(prefixLength)) throw new Error(`${cidr} is not an IPv6 range`);
  return { words, prefixLength: Number(prefixLength) };
}

function inIpv6Range(words: readonly number[], range: Ipv6Range): boolean {
  return words.every((word, index) => {
    const bits = Math.min(16, Math.max(0, range.prefixLength - 16 * index));
    const mask = (0xffff << (16 - bits)) & 0xffff;
    return (word & mask) === ((range.words[index] ?? 0) & mask);
  });
}

const IPV4_MAPPED = ipv6Range("::ffff:0:0/96");
const IPV6_GLOBAL_UNICAST = ipv6Range("2000::/3");
const IPV6_NOT_GLOBAL = [
  "::/128",
  "::1/128",
  "64:ff9b::/96",
  "64:ff9b:1::/48",
  "100::/64",
  "2001::/23",
  "2001:db8::/32",
  "2002::/16",
  "3fff::/20",
  "5f00::/16",
  "fc00::/7",
  "fe80::/10",
  "ff00::/8",
].map(ipv6Range);

function isGlobalIpv4([a = 0, b = 0, c = 0]: readonly number[]): boolean {
  if (a === 0 || a === 10 || a === 127) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return false;
  if (a === 192 && b === 88 && c === 99) return false;
  if (a === 192 && b === 168) return false;
  if (a === 198 && (b === 18 || b === 19)) return false;
  if (a === 198 && b === 51 && c === 100) return false;
  if (a === 203 && b === 0 && c === 113) return false;
  return a < 224;
}

function ipv4Bytes(address: string): number[] | undefined {
  const parts = address.split(".");
  if (parts.length !== 4 || !parts.every((part) => /^(0|[1-9][0-9]{0,2})$/.test(part))) return undefined;
  const bytes = parts.map(Number);
  return bytes.every((byte) => byte <= 255) ? bytes : undefined;
}

function splitEmbeddedIpv4(address: string): { readonly hexadecimal: string; readonly ipv4Words: readonly number[] } {
  const lastColon = address.lastIndexOf(":");
  const ipv4 = lastColon === -1 ? undefined : ipv4Bytes(address.slice(lastColon + 1));
  if (ipv4 === undefined) return { hexadecimal: address, ipv4Words: [] };
  const [w = 0, x = 0, y = 0, z = 0] = ipv4;
  const head = address.slice(0, lastColon + 1);
  return { hexadecimal: head.endsWith("::") ? head : head.slice(0, -1), ipv4Words: [(w << 8) | x, (y << 8) | z] };
}

function ipv6Words(input: string): number[] | undefined {
  let address = input.startsWith("[") && input.endsWith("]") ? input.slice(1, -1) : input;
  const zone = address.indexOf("%");
  if (zone !== -1) address = address.slice(0, zone);
  const { hexadecimal, ipv4Words } = splitEmbeddedIpv4(address);
  const halves = hexadecimal.split("::");
  if (halves.length > 2) return undefined;
  const words = (text: string) => (text === "" ? [] : text.split(":"));
  const head = words(halves[0] ?? "");
  const rest = halves.length === 2 ? words(halves[1] ?? "") : [];
  if (![...head, ...rest].every((word) => /^[0-9a-fA-F]{1,4}$/.test(word))) return undefined;
  const count = head.length + rest.length + ipv4Words.length;
  if (halves.length === 1 ? count !== 8 : count > 7) return undefined;
  const zeros = halves.length === 2 ? Array.from({ length: 8 - count }, () => 0) : [];
  return [...head.map((word) => parseInt(word, 16)), ...zeros, ...rest.map((word) => parseInt(word, 16)), ...ipv4Words];
}

export interface McpToolResult {
  readonly content: readonly [{ readonly type: "text"; readonly text: string }];
  readonly isError?: true;
  readonly structuredContent?: unknown;
}

/** The MCP tool result for an outcome that is not `unknown-capability`. */
export function mcpToolResult(outcome: Outcome<unknown, unknown>, hasOutputSchema: boolean): McpToolResult {
  const text = (value: unknown) => [{ type: "text", text: JSON.stringify(value) }] as const;
  if (isCallFailure(outcome)) return { content: text(callFailureJson(outcome)), isError: true };
  if (!outcome.ok) return { content: text({ ok: false, error: outcome.error }), isError: true };
  return {
    content: text(outcome.value),
    ...(hasOutputSchema ? { structuredContent: outcome.value } : {}),
    ...(outcome.verdict === "negative" ? { isError: true } : {}),
  };
}

export interface McpToolAnnotations {
  readonly readOnlyHint: boolean;
  readonly destructiveHint?: boolean;
  readonly idempotentHint?: boolean;
}

/** A hint that the capability does not give has no annotation. */
export function mcpToolAnnotations(capability: CatalogCapability): McpToolAnnotations {
  return {
    readOnlyHint: capability.readOnly === true,
    ...(capability.destructive === undefined ? {} : { destructiveHint: capability.destructive }),
    ...(capability.idempotent === undefined ? {} : { idempotentHint: capability.idempotent }),
  };
}

export type JsonObject = { readonly [key: string]: unknown };

export type Access = string | { readonly all: readonly Access[] } | { readonly any: readonly Access[] };

export function isAccess(value: unknown): value is Access {
  if (typeof value === "string") return value.length > 0;
  if (!isJsonObject(value) || Object.keys(value).length !== 1) return false;
  const items = value.all ?? value.any;
  return Array.isArray(items) && items.length > 0 && items.every(isAccess);
}

export function* accessScopes(access: Access): Generator<string> {
  if (typeof access === "string") {
    if (access !== PUBLIC_ACCESS) yield access;
    return;
  }
  for (const child of "all" in access ? access.all : access.any) yield* accessScopes(child);
}

export type InputPropertyAudience = Readonly<Record<string, readonly string[]>>;
export type OutputViews = Readonly<Record<string, { readonly select: string; readonly contentMediaType: string }>>;
export type ViewRequest = "json" | { readonly name: string } | undefined;
export type ViewSelection = { readonly kind: "text"; readonly text: string } | { readonly kind: "json"; readonly value: unknown } | { readonly kind: "error"; readonly message: string };

export const isOutputViews = (value: unknown): value is OutputViews =>
  isJsonObject(value) && Object.values(value).every((view) =>
    isJsonObject(view) && typeof view.select === "string" && typeof view.contentMediaType === "string" && Object.keys(view).length === 2,
  );

const pointerTokens = (pointer: string): readonly string[] | undefined => {
  if (pointer === "") return [];
  if (!pointer.startsWith("/") || /~(?![01])/u.test(pointer)) return undefined;
  return pointer.slice(1).split("/").map((token) => token.replaceAll("~1", "/").replaceAll("~0", "~"));
};

const arrayIndex = (token: string): boolean => /^(0|[1-9][0-9]*)$/u.test(token) && Number.isSafeInteger(Number(token));

function selectedSchema(output: JsonObject | undefined, path: readonly string[], types: Readonly<Record<string, JsonObject>>): JsonObject | undefined {
  let schema = output;
  for (let depth = 0; schema !== undefined; depth++) {
    const seen = new Set<JsonObject>();
    while (schema.$ref !== undefined) {
      if (seen.has(schema)) return undefined;
      seen.add(schema);
      schema = resolveType(schema, types);
    }
    const token = path[depth];
    if (token === undefined) return schema;
    if (schema.type === "array") {
      if (!arrayIndex(token) || (typeof schema.maxItems === "number" && Number(token) >= schema.maxItems)) return undefined;
      schema = isJsonObject(schema.items) ? schema.items : undefined;
    } else {
      const property: unknown = isJsonObject(schema.properties) ? ownMember(schema.properties, token) : undefined;
      schema = isJsonObject(property) ? property : undefined;
    }
  }
  return undefined;
}

type ViewCatalog = {
  readonly targets: Readonly<Record<string, { readonly surfaces: readonly string[]; readonly options?: unknown }>>;
  readonly capabilities: Readonly<Record<string, { readonly output?: JsonObject; readonly views?: OutputViews; readonly audience?: readonly string[] }>>;
  readonly $defs?: Readonly<Record<string, JsonObject>>;
};

function preferences(target: ViewCatalog["targets"][string] | undefined): unknown {
  const cli = isJsonObject(target?.options) ? target.options.cli : undefined;
  return isJsonObject(cli) ? cli.preferredViews : undefined;
}

const viewNames = (value: unknown): value is readonly string[] => Array.isArray(value) && value.every((name) => typeof name === "string");

export function preferredViews(catalog: ViewCatalog, target: string, id: string): readonly string[] | undefined {
  const prefs = preferences(ownMember(catalog.targets, target));
  const names = isJsonObject(prefs) ? ownMember(prefs, id) : undefined;
  return viewNames(names) ? names : undefined;
}

export function viewErrors(catalog: ViewCatalog): string[] {
  const errors: string[] = [];
  for (const [id, capability] of Object.entries(catalog.capabilities)) {
    const views = capability.views;
    if (views === undefined) continue;
    if (!isOutputViews(views) || Object.keys(views).length === 0) {
      errors.push(`${id} has invalid views`);
      continue;
    }
    for (const [name, view] of Object.entries(views)) {
      const where = `${id} view ${name}`;
      const path = pointerTokens(view.select);
      if (!/^[a-z][a-z0-9-]*$/u.test(name)) errors.push(`${where} is invalid`);
      if (path === undefined) {
        errors.push(`${where} has an invalid pointer`);
        continue;
      }
      const schema = selectedSchema(capability.output, path, catalog.$defs ?? {});
      if (schema === undefined) {
        errors.push(`${where} selects an unknown path`);
        continue;
      }
      const strings = schema.type === "string" || (schema.type === undefined && Array.isArray(schema.enum) && schema.enum.length > 0 && schema.enum.every((v) => typeof v === "string"));
      if (view.contentMediaType !== "application/json" && (!strings || !/^text\/[A-Za-z0-9!#$%&'*+.^_`|~-]+$/u.test(view.contentMediaType))) {
        errors.push(`${where} has an incompatible media type`);
      }
    }
  }
  for (const [target, entry] of Object.entries(catalog.targets)) {
    const prefs = preferences(entry);
    if (prefs === undefined) continue;
    if (!isJsonObject(prefs)) {
      errors.push(`target ${target} has invalid preferredViews`);
      continue;
    }
    for (const [id, names] of Object.entries(prefs)) {
      const capability = ownMember(catalog.capabilities, id);
      if (!entry.surfaces.includes("cli") || !capability?.audience?.includes(target) || !viewNames(names) || !names.length ||
        new Set(names).size !== names.length || names.some((name) => !Object.hasOwn(capability.views ?? {}, name))) {
        errors.push(`target ${target} has invalid preferredViews for ${id}`);
      }
    }
  }
  return errors;
}

export function selectView(value: unknown, views: OutputViews, preferred: readonly string[] | undefined, request: ViewRequest): ViewSelection {
  if (request === "json") return { kind: "json", value };
  for (const name of request === undefined ? preferred ?? [] : [request.name]) {
    const view = ownMember(views, name);
    if (view === undefined) return { kind: "error", message: `Unknown output view: ${name}.` };
    const tokens = pointerTokens(view.select);
    if (tokens === undefined) return { kind: "error", message: `Invalid pointer for view ${name}.` };
    let selected = value;
    for (const token of tokens) {
      if (Array.isArray(selected) && arrayIndex(token)) selected = selected[Number(token)];
      else if (isJsonObject(selected)) selected = ownMember(selected, token);
      else selected = undefined;
    }
    if (selected === undefined) continue;
    if (view.contentMediaType === "application/json") return { kind: "json", value: selected };
    if (typeof selected === "string") return { kind: "text", text: selected };
    return { kind: "error", message: `Expected text for view ${name}.` };
  }
  return request === undefined ? { kind: "json", value } : { kind: "error", message: `Output view ${request.name} is unavailable.` };
}

export interface CatalogCapability extends JsonObject {
  readonly views?: OutputViews;
  readonly description: string;
  readonly audience?: readonly string[];
  readonly inputPropertyAudience?: InputPropertyAudience;
  readonly access?: Access;
  readonly input?: JsonObject;
  readonly output?: JsonObject;
  readonly failures?: { readonly [tag: string]: JsonObject };
  readonly readOnly?: boolean;
  readonly destructive?: boolean;
  readonly idempotent?: boolean;
  readonly state?: JsonObject;
}

export interface CatalogEvent extends JsonObject {
  readonly description: string;
  readonly audience?: readonly string[];
  readonly access?: Access;
  readonly input?: JsonObject;
  readonly payload?: JsonObject;
}

export interface CatalogDocument extends JsonObject {
  readonly scopes?: readonly string[];
  readonly acidcat: string;
  readonly title?: string;
  readonly description?: string;
  readonly targets: { readonly [name: string]: JsonObject & { readonly surfaces: readonly string[] } };
  readonly $defs?: { readonly [name: string]: JsonObject };
  readonly capabilities: { readonly [id: string]: CatalogCapability };
  readonly events?: { readonly [id: string]: CatalogEvent };
}

export const REFERENCE = /^#\/\$defs\/([A-Za-z][A-Za-z0-9_]*)$/;

const referenceName = (schema: JsonObject): string | undefined =>
  typeof schema.$ref === "string" ? REFERENCE.exec(schema.$ref)?.[1] : undefined;

export const isJsonObject = (value: unknown): value is JsonObject => typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The member of an object with this key, or `undefined` when the object does not have it. Inherited names, such as
 * `constructor` or `toString`, are not members.
 */
export function ownMember<Value>(object: { readonly [key: string]: Value }, key: string): Value | undefined {
  return Object.hasOwn(object, key) ? object[key] : undefined;
}

const objectOrEmpty = (value: unknown): JsonObject => (isJsonObject(value) ? value : {});

const arrayOrEmpty = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);

const stringsOf = (value: unknown): readonly string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

/** The schemas of a capability, each with the member that holds it. */
export function schemasOf(capability: CatalogCapability): readonly (readonly [string, JsonObject])[] {
  const members: (readonly [string, JsonObject | undefined])[] = [
    ["input", capability.input],
    ["output", capability.output],
    ["state", capability.state],
    ...Object.entries(capability.failures ?? {}).map(([tag, schema]) => [`failure ${tag}`, schema] as const),
  ];
  return members.filter((entry): entry is readonly [string, JsonObject] => entry[1] !== undefined);
}

/** The schemas of an event, each with the member that holds it. */
export function eventSchemasOf(event: CatalogEvent): readonly (readonly [string, JsonObject])[] {
  const members: (readonly [string, JsonObject | undefined])[] = [
    ["input", event.input],
    ["payload", event.payload],
  ];
  return members.filter((entry): entry is readonly [string, JsonObject] => entry[1] !== undefined);
}

export function visitObjects(value: unknown, onObject: (node: JsonObject) => void): void {
  if (Array.isArray(value)) {
    value.forEach((item) => visitObjects(item, onObject));
  } else if (isJsonObject(value)) {
    onObject(value);
    Object.values(value).forEach((item) => visitObjects(item, onObject));
  }
}

/** The types that a schema uses, directly or through other types. */
export function typesUsedBy(schema: unknown, types: { readonly [name: string]: JsonObject }): Map<string, JsonObject> {
  const used = new Map<string, JsonObject>();
  const collect = (node: unknown) =>
    visitObjects(node, (inner) => {
      const name = referenceName(inner);
      const type = name === undefined ? undefined : ownMember(types, name);
      if (name !== undefined && type !== undefined && !used.has(name)) {
        used.set(name, type);
        collect(type);
      }
    });
  collect(schema);
  return used;
}

/**
 * An input schema that is a union of object schemas, with `"type": "object"`, so that it is an object schema
 * (spec/catalog.md#capabilities). A union is `anyOf` or `oneOf`, directly or in the type that a `$ref` names. Each of
 * its schemas is an object, or a `$ref` to a type that is an object. Other schemas do not change.
 */
export function objectInput(schema: JsonObject, types: { readonly [name: string]: JsonObject }): JsonObject {
  const resolve = (node: unknown): JsonObject | undefined => {
    if (!isJsonObject(node)) return undefined;
    const name = referenceName(node);
    return name === undefined ? node : ownMember(types, name);
  };
  const target = resolve(schema);
  if (schema.type !== undefined || target === undefined || target.type !== undefined) return schema;
  const union = target.anyOf ?? target.oneOf;
  if (!Array.isArray(union) || union.length === 0) return schema;
  return union.every((member) => resolve(member)?.type === "object") ? { type: "object", ...schema } : schema;
}

/**
 * The type that a schema's `$ref` refers to, whatever other keys the schema has, or the schema itself when it has no
 * `$ref` to a type in `types`. A catalog uses it to tell if an input or a payload is an object
 * (spec/catalog.md#capabilities).
 */
export function resolveType(schema: JsonObject, types: { readonly [name: string]: JsonObject }): JsonObject {
  const name = referenceName(schema);
  return (name === undefined ? undefined : ownMember(types, name)) ?? schema;
}

/** Bundle a schema (spec/catalog.md#bundling). */
export function bundle(schema: JsonObject, types: { readonly [name: string]: JsonObject }): JsonObject {
  const base = Object.keys(schema).length === 1 ? resolveType(schema, types) : schema;
  const used = typesUsedBy(base, types);
  return used.size === 0 ? base : { ...base, $defs: Object.fromEntries(used) };
}

const CALL_FAILURE_SCHEMA: JsonObject = {
  type: "object",
  required: ["kind", "message"],
  properties: {
    kind: { enum: [...CALL_FAILURE_KINDS] },
    message: { type: "string" },
    retryAfterSeconds: { type: "integer", minimum: 0 },
  },
  additionalProperties: false,
};

/** The bundled WebMCP `outputSchema` of a capability: the JSON form of its outcome envelope (spec/surfaces/webmcp.md#tools). */
export function webMcpOutputSchema(
  capability: { readonly output?: JsonObject | undefined; readonly failures?: { readonly [tag: string]: JsonObject } | undefined },
  types: { readonly [name: string]: JsonObject } = {},
): JsonObject {
  const valueBranch: JsonObject = {
    type: "object",
    required: ["ok", "value"],
    properties: {
      ok: { const: true },
      value: capability.output ?? { type: "null" },
      verdict: { const: "negative" },
    },
    additionalProperties: false,
  };
  const failureMap = capability.failures;
  const failures =
    failureMap === undefined
      ? []
      : Object.keys(failureMap)
          .sort(byCodePoint)
          .flatMap((tag) => {
            const schema = ownMember(failureMap, tag);
            return schema === undefined ? [] : [schema];
          });
  const failureBranches: readonly JsonObject[] =
    failures.length === 0
      ? []
      : [
          {
            type: "object",
            required: ["ok", "error"],
            properties: {
              ok: { const: false },
              error: failures.length === 1 ? failures[0] : { oneOf: failures },
            },
            additionalProperties: false,
          },
        ];
  return bundle({ type: "object", oneOf: [valueBranch, ...failureBranches, CALL_FAILURE_SCHEMA] }, types);
}

/**
 * The input schema that the CLI surface reads (spec/surfaces/cli.md#commands): the bundled type that the `$ref` of the
 * schema refers to, whatever other keys the schema has, as `resolveType` gives it. The flags, the usage and the choice
 * of JSON text come from it.
 */
export function cliInputSchema(schema: JsonObject, types: { readonly [name: string]: JsonObject }): JsonObject {
  return bundle(resolveType(schema, types), types);
}

export function inputPropertyAudienceErrors(id: string, capability: CatalogCapability, types: Readonly<Record<string, JsonObject>>): string[] {
  if (capability.inputPropertyAudience === undefined) return [];
  const schema = resolveType(capability.input ?? {}, types);
  const errors: string[] = [];
  for (const [field, targets] of Object.entries(capability.inputPropertyAudience)) {
    const where = `${id} inputPropertyAudience.${field}`;
    if (!Object.hasOwn(objectOrEmpty(schema.properties), field)) errors.push(`${where}: no such input property`);
    if (stringsOf(schema.required).includes(field)) errors.push(`${where}: a required property cannot have an audience`);
    if (new Set(targets).size !== targets.length) errors.push(`${where}: repeated target`);
    for (const target of targets) {
      if (!capability.audience?.includes(target)) errors.push(`${where}: ${target} is outside the capability audience`);
    }
  }
  return errors;
}

function hiddenFields(inputPropertyAudience: InputPropertyAudience, target: string): string[] {
  return Object.keys(inputPropertyAudience).filter((field) => !inputPropertyAudience[field]?.includes(target));
}

export function inputPropertyAudienceFailure(inputPropertyAudience: InputPropertyAudience | undefined, target: string, input: unknown): CallFailure | undefined {
  if (inputPropertyAudience === undefined || !isJsonObject(input)) return undefined;
  return hiddenFields(inputPropertyAudience, target).some((field) => Object.hasOwn(input, field))
    ? callFailure("invalid-input", "Unexpected input property.")
    : undefined;
}

function projectCapability(capability: CatalogCapability, target: string, types: Readonly<Record<string, JsonObject>>): CatalogCapability {
  const { inputPropertyAudience, ...rest } = capability;
  const projected = { ...rest, audience: [target] };
  if (inputPropertyAudience === undefined || rest.input === undefined) return projected;
  const hidden = hiddenFields(inputPropertyAudience, target);
  if (hidden.length === 0) return projected;
  const input = withoutProperties(resolveType(rest.input, types), hidden);
  const description = rest.input.description;
  return { ...projected, input: typeof description === "string" ? { ...input, description } : input };
}

function projectTargetFlagSets(
  declared: CatalogDocument["targets"][string],
  capabilities: CatalogDocument["capabilities"],
): CatalogDocument["targets"][string] {
  if (!isJsonObject(declared.options) || !isJsonObject(declared.options.cli) || !isJsonObject(declared.options.cli.flagSets)) {
    return declared;
  }
  const kept = Object.fromEntries(
    Object.entries(declared.options.cli.flagSets).filter(([id]) => Object.hasOwn(capabilities, id)),
  );
  const { flagSets: _, ...restCli } = declared.options.cli;
  const cli = Object.keys(kept).length > 0 ? { ...restCli, flagSets: kept } : restCli;
  return { ...declared, options: { ...declared.options, cli } };
}

/** The catalog of a target (spec/catalog.md#the-catalog-of-a-target). */
export function targetCatalog(catalog: CatalogDocument, target: string): CatalogDocument {
  const types = catalog.$defs ?? {};
  const capabilities = Object.fromEntries(
    Object.entries(catalog.capabilities)
      .filter(([, capability]) => (capability.audience ?? []).includes(target))
      .map(([id, capability]) => [id, projectCapability(capability, target, types)]),
  );
  const events = Object.fromEntries(
    Object.entries(catalog.events ?? {})
      .filter(([, event]) => (event.audience ?? []).includes(target))
      .map(([id, event]) => [id, { ...event, audience: [target] }]),
  );
  const used = new Map<string, JsonObject>();
  const schemas = [...Object.values(capabilities).flatMap(schemasOf), ...Object.values(events).flatMap(eventSchemasOf)];
  for (const [, schema] of schemas) for (const [name, type] of typesUsedBy(schema, types)) used.set(name, type);
  const { $defs: _, events: __, ...rest } = catalog;
  const declared = ownMember(catalog.targets, target);
  const projectedTarget = declared === undefined ? undefined : projectTargetFlagSets(declared, capabilities);
  return {
    ...rest,
    targets: projectedTarget === undefined ? {} : { [target]: projectedTarget },
    ...(used.size > 0 ? { $defs: Object.fromEntries(used) } : {}),
    capabilities,
    ...(Object.keys(events).length > 0 ? { events } : {}),
  };
}

const SKILL_NAME = new RegExp(MCP_SKILL_NAME_PATTERN);
const MCP_TOOL_NAME = new RegExp(MCP_TOOL_NAME_PATTERN);

/** The MCP tool name of a capability id: each `.` becomes `_` (spec/surfaces/mcp.md#tools). */
export const mcpToolName = (id: string): string => id.replaceAll(".", "_");

/** True when `name` matches `^[a-zA-Z0-9_-]{1,64}$` (spec/surfaces/mcp.md#tools). */
export const isMcpToolName = (name: unknown): name is string =>
  typeof name === "string" && name.length <= MCP_TOOL_NAME_MAX_LENGTH && MCP_TOOL_NAME.test(name);

/** The capability id in `capabilities` whose MCP tool name is `name`, or `undefined` when none matches. */
export function mcpCapabilityId(capabilities: { readonly [id: string]: unknown }, name: string): string | undefined {
  if (!name.includes("_") || name.includes(".")) return undefined;
  const id = name.replaceAll("_", ".");
  return Object.hasOwn(capabilities, id) ? id : undefined;
}

export function mcpToolNameErrors(catalog: Pick<CatalogDocument, "targets" | "capabilities">): string[] {
  const mcpTargets = new Set(
    Object.entries(catalog.targets)
      .filter(([, target]) => target.surfaces.includes("mcp"))
      .map(([name]) => name),
  );
  if (mcpTargets.size === 0) return [];
  const errors: string[] = [];
  for (const [id, capability] of Object.entries(catalog.capabilities)) {
    if (!(capability.audience ?? []).some((target) => mcpTargets.has(target))) continue;
    const name = mcpToolName(id);
    if (name.length > MCP_TOOL_NAME_MAX_LENGTH) {
      errors.push(filled(MCP_TOOL_NAME_TOO_LONG, { id, name, maxLength: String(MCP_TOOL_NAME_MAX_LENGTH) }));
    }
  }
  return errors;
}

/** A skill name has 1 to 64 characters, and matches `[a-z0-9]+(-[a-z0-9]+)*` (spec/surfaces/mcp.md#skills-of-a-target). */
export const isMcpSkillName = (name: unknown): name is string => typeof name === "string" && name.length <= MCP_SKILL_NAME_MAX_LENGTH && SKILL_NAME.test(name);

/**
 * The errors of `options.mcp` of a target of a catalog (spec/surfaces/mcp.md#skills-of-a-target): the target has the
 * surface `mcp`, and `options.mcp.skills` is a list of skill names, each one time.
 */
export function mcpOptionsErrors(name: string, target: JsonObject): string[] {
  const options = isJsonObject(target["options"]) ? target["options"]["mcp"] : undefined;
  if (options === undefined) return [];
  const where = `target ${name}`;
  if (!isJsonObject(options)) return [filled(MCP_SKILL_MESSAGES.optionsNotObject, { where })];
  const errors: string[] = [];
  const surfaces = target["surfaces"];
  if (!Array.isArray(surfaces) || !surfaces.includes("mcp")) errors.push(filled(MCP_SKILL_MESSAGES.noMcpSurface, { where }));
  const skills = options["skills"];
  if (skills === undefined) return errors;
  if (!Array.isArray(skills)) return [...errors, filled(MCP_SKILL_MESSAGES.skillsNotList, { where })];
  const seen = new Set<unknown>();
  for (const skill of skills) {
    if (!isMcpSkillName(skill)) errors.push(filled(MCP_SKILL_MESSAGES.badName, { where, name: JSON.stringify(skill), maxLength: String(MCP_SKILL_NAME_MAX_LENGTH) }));
    else if (seen.has(skill)) errors.push(filled(MCP_SKILL_MESSAGES.skillTwice, { where, name: skill }));
    seen.add(skill);
  }
  return errors;
}

/** The names of the skills of a target, in the order of `options.mcp.skills`. A target with no skill gives an empty list. */
export function mcpTargetSkills(target: JsonObject | undefined): readonly string[] {
  const options = isJsonObject(target?.["options"]) ? target["options"]["mcp"] : undefined;
  const skills = isJsonObject(options) ? options["skills"] : undefined;
  return Array.isArray(skills) ? skills.filter((skill) => typeof skill === "string") : [];
}

export function mcpSkillPathError(path: string): string | undefined {
  const bad = path.split("/").find((segment) => segment === "" || segment === "." || segment === ".." || segment.includes("\\"));
  if (bad === undefined) return undefined;
  return filled(MCP_SKILL_MESSAGES.badPath, { path: JSON.stringify(path), segment: JSON.stringify(bad) });
}

export const mcpSkillUri = (name: string, path: string = MCP_SKILL_FILE): string => `${MCP_SKILL_SCHEME}://${name}/${path}`;

export function mcpSkillMediaType(path: string, utf8: boolean): string {
  if (path.endsWith(".md")) return MCP_SKILL_MARKDOWN_MEDIA_TYPE;
  return utf8 ? MCP_SKILL_TEXT_MEDIA_TYPE : MCP_SKILL_BINARY_MEDIA_TYPE;
}

/**
 * The YAML text of the frontmatter at the start of a `SKILL.md`: the lines between a first line `---` and the next line
 * `---`. `undefined` when the text does not start with frontmatter.
 */
export function mcpSkillFrontmatterText(text: string): string | undefined {
  const opening = /^---\r?\n/.exec(text);
  if (opening === null) return undefined;
  const rest = text.slice(opening[0].length);
  const closing = /^---\r?$/m.exec(rest);
  return closing === null ? undefined : rest.slice(0, closing.index);
}

export const mcpResourceNotFound = (uri: string): string => MCP_RESOURCE_NOT_FOUND.replace("{uri}", () => uri);

export const mcpSkillNotFound = (uri: string): string => MCP_SKILL_NOT_FOUND.replace("{uri}", () => uri);

/** `digest` is `sha256:` and the SHA-256 hash of the bytes in lowercase hexadecimal digits. */
export interface McpSkillResource {
  readonly uri: string;
  readonly digest: string;
  readonly size: number;
}

export interface McpSkillEntry {
  readonly uri: string;
  readonly frontmatter: JsonObject & { readonly name: string; readonly description: string };
  readonly resources: readonly McpSkillResource[];
}

export const isAttachmentHandle = (value: unknown): value is string =>
  typeof value === "string" && value.length >= ATTACHMENT_HANDLE_MIN_LENGTH && value.length <= ATTACHMENT_HANDLE_MAX_LENGTH;

export function isAttachmentSchema(property: JsonObject, definitions: JsonObject = {}): boolean {
  const resolved = cliResolve(property, definitions);
  if (isStringEnum(resolved.enum)) return false;
  return resolved.type === "string" && (property.format === ATTACHMENT_FORMAT || resolved.format === ATTACHMENT_FORMAT);
}

export function isAttachmentArraySchema(property: JsonObject, definitions: JsonObject = {}): boolean {
  const resolved = cliResolve(property, definitions);
  if (resolved.type !== "array" || !isJsonObject(resolved.items)) return false;
  return isAttachmentSchema(resolved.items, definitions);
}

export const attachmentUri = (handle: string): string => `${MCP_ATTACHMENT_SCHEME}://${handle}`;

export function parseAttachmentUri(uri: string): string | undefined {
  const prefix = `${MCP_ATTACHMENT_SCHEME}://`;
  if (!uri.startsWith(prefix)) return undefined;
  const handle = uri.slice(prefix.length);
  if (!isAttachmentHandle(handle) || handle.includes("/")) return undefined;
  return handle;
}

const SHA256_HEX = /^[0-9a-fA-F]{64}$/;

export const isSha256Hex = (value: string): boolean => SHA256_HEX.test(value);

export function normalizeAttachmentMediaType(header: string | null | undefined): string {
  const mediaType = (header ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  return mediaType === "" ? ATTACHMENT_DEFAULT_MEDIA_TYPE : mediaType;
}

export function sanitizeAttachmentName(raw: string | null | undefined): string {
  if (typeof raw !== "string") return ATTACHMENT_DEFAULT_NAME;
  const base = raw.split(/[\\/]/).pop() ?? "";
  const cleaned = Array.from(base)
    .filter((char) => {
      const code = char.codePointAt(0) ?? 0;
      return code >= 0x20 && code !== 0x7f && char !== '"' && char !== "\\";
    })
    .join("")
    .trim();
  return cleaned === "" || cleaned === "." || cleaned === ".." ? ATTACHMENT_DEFAULT_NAME : cleaned;
}

export function parseContentDispositionFilename(header: string | null | undefined): string | undefined {
  if (typeof header !== "string") return undefined;
  const quoted = /filename\s*=\s*"([^"]*)"/i.exec(header);
  if (quoted?.[1] !== undefined) return quoted[1];
  const bare = /filename\s*=\s*([^;\s]+)/i.exec(header);
  return bare?.[1];
}

export const attachmentContentDisposition = (name: string): string => `attachment; filename="${sanitizeAttachmentName(name)}"`;

export const isTextAttachmentMediaType = (mediaType: string): boolean => {
  const normalized = normalizeAttachmentMediaType(mediaType);
  return normalized.startsWith("text/") || normalized === "application/json";
};

const EXTENSION_MEDIA_TYPES: Readonly<Record<string, string>> = {
  ".fits": "application/fits",
  ".fit": "application/fits",
  ".fts": "application/fits",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".pdf": "application/pdf",
  ".json": "application/json",
  ".txt": "text/plain",
  ".log": "text/plain",
  ".md": "text/markdown",
  ".csv": "text/csv",
  ".xml": "application/xml",
  ".gz": "application/gzip",
  ".zip": "application/zip",
};

export function attachmentMediaTypeForPath(filePath: string): string {
  const base = filePath.split(/[\\/]/).pop() ?? "";
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return ATTACHMENT_DEFAULT_MEDIA_TYPE;
  const ext = base.slice(dot).toLowerCase();
  return EXTENSION_MEDIA_TYPES[ext] ?? ATTACHMENT_DEFAULT_MEDIA_TYPE;
}

export function catalogUsesAttachments(catalog: CatalogDocument): boolean {
  let found = false;
  visitObjects(catalog, (node) => {
    if (node.format === ATTACHMENT_FORMAT) found = true;
  });
  return found;
}
