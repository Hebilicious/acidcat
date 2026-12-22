// The plain facts that every core shares: names, numbers and the templates of messages. No rule reads them, so they
// need no proofs. A command or a flag that a rule reads is a list of characters.
module facts {
  type RpcCode = NoCode | Code(int)

  pure val CALL_FAILURE_KINDS: List[str] = [
    "cancelled",
    "unknown-capability",
    "unavailable",
    "invalid-input",
    "unauthenticated",
    "forbidden",
    "rate-limited",
    "internal",
  ]

  pure val CLI_EXIT_CODES: List[(str, int)] = [
    ("value", 0),
    ("failure", 1),
    ("unknown-capability", 2),
    ("invalid-input", 3),
    ("unavailable", 4),
    ("internal", 5),
    ("unauthenticated", 6),
    ("forbidden", 7),
    ("rate-limited", 8),
    ("cancelled", 130),
  ]

  pure def exitCode(name: str): int = CLI_EXIT_CODES.foldl(-1, (found, entry) => if (entry._1 == name) entry._2 else found)

  pure val INVALID_INPUT_EXIT_CODE: int = exitCode("invalid-input")

  pure val CLI_WATCH_EXIT_CODES: List[(str, int)] = [
    ("complete", exitCode("value")),
    ("cancelled", exitCode("cancelled")),
    ("internal", exitCode("internal")),
  ]

  pure val HTTP_STATUS: List[(str, int)] = [
    ("unknown-capability", 404),
    ("invalid-input", 422),
    ("unauthenticated", 401),
    ("forbidden", 403),
    ("rate-limited", 429),
    ("unavailable", 503),
    ("cancelled", 409),
    ("internal", 500),
  ]

  pure val PROGRAM_FLAGS: List[List[str]] = [["-", "-", "h", "e", "l", "p"], ["-", "-", "v", "e", "r", "s", "i", "o", "n"]]

  pure val RESUME_FLAGS: List[List[str]] = [["-", "-", "c", "u", "r", "s", "o", "r"], ["-", "-", "m", "a", "x", "-", "a", "g", "e", "-", "m", "s"]]

  pure val KEEPALIVE_MS: int = 15000

  pure val INTERRUPT_GRACE_MS: int = 1000

  pure val SSE_MEDIA_TYPE: str = "text/event-stream"

  pure val HTTP_CAPNP_MEDIA_TYPE: str = "application/capnp"

  pure val HTTP_VERDICT_HEADER: str = "X-AcidCat-Verdict"

  pure val CORS_CREDENTIAL_HEADERS: str = "Content-Disposition, ETag, Retry-After, WWW-Authenticate, X-AcidCat-Verdict, X-Attachment-SHA256, X-Request-Id"
  pure val CORS_EXPOSE_HEADERS: str = "*"

  pure val HTTP_CORS_ALLOW_METHODS: str = "GET, POST"

  pure val HTTP_CORS_DEFAULT_ALLOW_HEADERS: str = "Content-Type, Authorization, Last-Event-ID"

  pure val HTTP_ATTACHMENTS_CORS_ALLOW_METHODS: str = "GET, POST, HEAD, DELETE"

  pure val HTTP_ATTACHMENTS_CORS_DEFAULT_ALLOW_HEADERS: str = "Content-Type, Authorization, Last-Event-ID, X-Attachment-Name, X-Attachment-SHA256"

  pure val ATTACHMENT_FORMAT: str = "acidcat-attachment"

  pure val ATTACHMENT_HANDLE_MIN_LENGTH: int = 1

  pure val ATTACHMENT_HANDLE_MAX_LENGTH: int = 128

  pure val ATTACHMENT_FAILURE_TAG: str = "AttachmentUnavailable"

  pure val ATTACHMENT_DEFAULT_MEDIA_TYPE: str = "application/octet-stream"

  pure val ATTACHMENT_DEFAULT_NAME: str = "attachment"

  pure val ATTACHMENT_NAME_HEADER: str = "X-Attachment-Name"

  pure val ATTACHMENT_SHA256_HEADER: str = "X-Attachment-SHA256"

  pure val ATTACHMENT_MAX_BYTES_DEFAULT: int = 104857600

  pure val MCP_ATTACHMENT_SCHEME: str = "attachment"

  pure val MCP_ATTACHMENT_MAX_READ_BYTES: int = 16777216

  pure val MCP_CORS_ALLOW_METHODS: str = "POST"

  pure val MCP_CORS_DEFAULT_ALLOW_HEADERS: str = "Content-Type, Accept, Authorization, MCP-Protocol-Version, Mcp-Method, Mcp-Name"

  pure val HTTP_CAPABILITIES_STREAM_PATH: str = "/capabilities/stream"

  pure val HTTP_CAPABILITY_STATE_SUFFIX: str = "/state"

  pure val HTTP_CAPABILITY_UPDATE_TYPES: List[str] = ["availability", "state"]

  pure val HTTP_WS_SUBPROTOCOL: str = "acidcat.events.v1"

  pure val HTTP_WS_INIT_TIMEOUT_MS: int = 5000

  pure val HTTP_WS_PING_TYPE: str = "ping"

  pure val HTTP_WS_PONG_TYPE: str = "pong"

  pure val HTTP_WS_REFUSAL_CODE_OFFSET: int = 4000

  pure val HTTP_WS_CLOSE_REASON_MAX_BYTES: int = 123

  pure val HTTP_WS_CLOSE_CODES: List[(str, int)] = [
    ("normal", 1000),
    ("messageTooBig", 1009),
    ("badRequest", 4400),
    ("unauthorized", 4401),
    ("initTimeout", 4408),
    ("subscriberAlreadyExists", 4409),
    ("tooManyInits", 4429),
  ]

  pure val HTTP_WS_PROTECTED_HEADERS: List[str] = ["host", "origin", "cookie", "upgrade", "connection"]

  pure val HTTP_WS_PROTECTED_HEADER_PREFIX: str = "sec-websocket-"

  pure val CAPNP_TLS_ALPN: str = "acidcat-capnp"

  pure val CAPNP_WS_SUBPROTOCOL: str = "acidcat.capnp.v1"

  pure val TLS_HANDSHAKE_TIMEOUT_MS_DEFAULT: int = 5000

  pure val CAPNP_MAX_MESSAGE_BYTES_DEFAULT: int = 8388608

  pure val CAPNP_TRAVERSAL_LIMIT_WORDS_DEFAULT: int = 8388608

  pure val CAPNP_NESTING_LIMIT_DEFAULT: int = 64

  pure val CAPNP_ATTACHMENT_CHUNK_BYTES_DEFAULT: int = 65536

  pure val CAPNP_EVENT_BUFFER_LIMIT_DEFAULT: int = 256
  pure val CAPNP_MAX_BATCH_SIZE: int = 128
  pure val CAPNP_MIN_TIMESTAMP_MS: int = -62167219200000
  pure val CAPNP_MAX_TIMESTAMP_MS: int = 253402300799999
  pure val CAPNP_ZSTD_STREAM_WINDOW_BYTES: int = 65536
  pure val CAPNP_ZSTD_HEADER_BYTES: int = 8
  pure val CAPNP_ZSTD_DELTA_FLAG: int = 1
  pure val CAPNP_ZSTD_DELTA_MIN_BYTES: int = 4096
  pure val CAPNP_ZSTD_DELTA_HASH: int = 2654435769
  pure val CAPNP_ZSTD_DELTA_BITS: int = 6

  pure val CAPNP_AUTH_TIMEOUT_MS_DEFAULT: int = 5000

  pure val CAPNP_WS_CLOSE_CODES: List[(str, int)] = [
    ("normal", 1000),
    ("protocolError", 1002),
    ("unsupportedData", 1003),
    ("messageTooBig", 1009),
  ]

  pure val MCP_PROTOCOL_VERSION: str = "2026-07-28"

  pure val MCP_PROTOCOL_VERSION_KEY: str = "io.modelcontextprotocol/protocolVersion"

  pure val MCP_EVENTS_EXTENSION: str = "io.modelcontextprotocol/events"

  pure val MCP_SUBSCRIPTION_ID: str = "io.modelcontextprotocol/subscriptionId"

  pure val MCP_UNKNOWN_TOOL: int = -32602

  pure val MCP_TOOL_NAME_PATTERN: str = "^[a-zA-Z0-9_-]{1,64}$"

  pure val MCP_TOOL_NAME_MAX_LENGTH: int = 64

  pure val MCP_TOOL_NAME_TOO_LONG: str = "{id}: the MCP tool name {name} must have at most {maxLength} characters"

  pure val MCP_HEADER_MISMATCH: int = -32020

  pure val MCP_NAMED_METHODS: List[str] = ["tools/call", "events/stream", "events/poll", "events/subscribe", "events/unsubscribe"]

  pure val MCP_URI_NAMED_METHODS: List[str] = ["resources/read"]

  pure val MCP_SKILLS_EXTENSION: str = "io.modelcontextprotocol/skills"

  pure val MCP_SKILL_MAX_FILES: int = 512

  pure val MCP_SKILL_MAX_BYTES: int = 16777216

  pure val MCP_SKILL_SCHEME: str = "skill"

  pure val MCP_SKILL_FILE: str = "SKILL.md"

  pure val MCP_SKILL_NAME_PATTERN: str = "^[a-z0-9]+(-[a-z0-9]+)*$"

  pure val MCP_SKILL_NAME_MAX_LENGTH: int = 64

  pure val MCP_SKILL_MARKDOWN_MEDIA_TYPE: str = "text/markdown"

  pure val MCP_SKILL_TEXT_MEDIA_TYPE: str = "text/plain"

  pure val MCP_SKILL_BINARY_MEDIA_TYPE: str = "application/octet-stream"

  pure val MCP_SKILL_MESSAGES: List[(str, str)] = [
    ("optionsNotObject", "{where}: options.mcp must be an object"),
    ("noMcpSurface", "{where}: has options.mcp, but not the surface mcp"),
    ("skillsNotList", "{where}: options.mcp.skills must be a list of skill names"),
    ("badName", "{where}: the skill name {name} must have 1 to {maxLength} characters, with the letters a-z, the digits 0-9 and single hyphens between them"),
    ("skillTwice", "{where}: the skill {name} is in options.mcp.skills two times"),
    ("badPath", "the path {path} has the segment {segment}. Each segment between the / characters is not empty, . or .., and has no \"),
    ("noFiles", "the application gives no files for it"),
    ("tooManyFiles", "it has {count} files, more than {most}"),
    ("tooManyBytes", "its files have {size} bytes, more than {most}"),
    ("noSkillFile", "it has no file SKILL.md"),
    ("noFrontmatter", "its SKILL.md does not start with YAML frontmatter between two lines ---"),
    ("badYaml", "the frontmatter of its SKILL.md is not valid YAML: {error}"),
    ("notJsonMapping", "the frontmatter of its SKILL.md is not a mapping of JSON values"),
    ("noNameOrDescription", "the frontmatter of its SKILL.md does not have a string name and a string description"),
    ("otherName", "the name in the frontmatter of its SKILL.md is {name}, not the name of the skill"),
  ]

  pure val MCP_RESOURCE_NOT_FOUND: str = "Resource not found: {uri}"

  pure val MCP_SKILL_NOT_FOUND: str = "No skill is served at {uri}"

  pure val MCP_MISSING_URI: str = "Missing required string parameter uri"

  pure val MCP_HEARTBEAT_MIN_MS: int = 1000

  pure val MCP_HEARTBEAT_MAX_MS: int = 60000

  pure val MCP_OAUTH_PATH: str = "/.well-known/oauth-protected-resource"
  pure val MCP_SERVER_CARD_PATH: str = "/server-card"

  pure val MCP_SERVER_CARD_MEDIA_TYPE: str = "application/mcp-server-card+json"

  pure val MCP_SERVER_CARD_SCHEMA: str = "https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json"

  pure val MCP_SERVER_CARD_CACHE_CONTROL: str = "public, max-age=3600"

  pure val MCP_SERVER_CARD_CORS_HEADERS: List[(str, str)] = [
    ("Access-Control-Allow-Origin", "*"),
    ("Access-Control-Allow-Methods", "GET"),
    ("Access-Control-Allow-Headers", "Content-Type, If-None-Match"),
    ("Access-Control-Expose-Headers", "ETag"),
  ]

  pure val MCP_SERVER_CARD_NAME_MIN_LENGTH: int = 3

  pure val MCP_SERVER_CARD_NAME_MAX_LENGTH: int = 200

  pure val MCP_SERVER_CARD_NAME_PART_MAX_LENGTH: int = MCP_SERVER_CARD_NAME_MAX_LENGTH / 2

  pure val MCP_SERVER_CARD_DESCRIPTION_MAX_LENGTH: int = 100

  pure val MCP_SERVER_CARD_VERSION_MAX_LENGTH: int = 255

  pure val MCP_EVENT_ERRORS: List[(str, int)] = [
    ("notFound", -32023),
    ("forbidden", -32024),
    ("resourceExhausted", -32025),
    ("unsupported", -32026),
    ("callbackEndpoint", -32027),
    ("invalidParams", -32602),
    ("internal", -32603),
  ]

  pure val MCP_REJECTIONS: List[{ rejection: str, status: int, code: RpcCode }] = [
    { rejection: "method", status: 405, code: NoCode },
    { rejection: "origin", status: 403, code: NoCode },
    { rejection: "media-type", status: 415, code: NoCode },
    { rejection: "too-large", status: 413, code: Code(-32600) },
    { rejection: "not-utf8", status: 400, code: Code(-32700) },
  ]

  pure val START_MESSAGES: { sharedPrefix: str, resumeProperty: str, badFlagName: str, duplicateFlagName: str, badFlagCase: str, duplicateFlagSpelling: str } = {
    sharedPrefix: "The command {command} is also the start of the command {longer}. A shared prefix only contains other commands.",
    resumeProperty: "The input of the event {id} has a property {flag}, which is a flag of watchEvent.",
    badFlagName: "The input property {property} of {id} gives the CLI flag --{flag}, which is not a valid flag name.",
    duplicateFlagName: "The input properties {first} and {second} of {id} both give the CLI flag --{flag}.",
    badFlagCase: "{where}: options.cli.flagCase must be exact, kebab or any",
    duplicateFlagSpelling: "The flag --{flag} was given with two spellings: --{first} and --{second}.",
  }

  pure val CLI_RESUME_FLAG_DESCRIPTIONS: List[(str, str)] = [
    ("cursor", "Resume after this cursor of an occurrence."),
    ("max-age-ms", "Do not replay occurrences older than this number of milliseconds."),
  ]

  pure val ALIAS_MESSAGES: List[(str, str)] = [
    ("settingsNotObject", "{where}: options.cli must be an object"),
    ("noCliSurface", "{where}: has options.cli, but not the surface cli"),
    ("aliasesNotObject", "{where}: options.cli.aliases must be an object"),
    ("badName", "{where}: the alias {name} must be one word, two words with one space between them, or -- and one word, with the letters a-z, the digits 0-9 and single hyphens in each word"),
    ("reservedName", "{where}: the alias {name} has the name of a flag of the command line"),
    ("commandPath", "{where}: the alias {name} has the path of the command of a capability"),
    ("badTarget", "{where}: the alias {name} must be an object with the id of a capability in capability, or the id of an event in event"),
    ("unknownMember", "{where}: the alias {name} has the unknown member {members}"),
    ("notInTarget", "{where}: the alias {name} refers to {id}, which is not {kind} in the catalog of the target"),
    ("inputNotObject", "{where}: the alias {name} must have an object as its input"),
    ("noProperties", "{where}: the alias {name} has a fixed input, but the input schema of {id} has no properties"),
    ("notAProperty", "{where}: the alias {name} has the fixed input {members}, which is not a property of the input of {id}"),
    ("argumentsNotList", "{where}: the alias {name} must have a list of names of properties as its arguments"),
    ("flagAliasArguments", "{where}: the alias {name} is a flag alias, so it takes no arguments"),
    ("prefixDefaultArguments", "{where}: the alias {name} is a shared prefix, so it takes no arguments"),
    ("argumentsNoProperties", "{where}: the alias {name} has arguments, but the input schema of {id} has no properties"),
    ("argumentNotAProperty", "{where}: the alias {name} has the argument {argument}, which is not a property of the input of {id}"),
    ("argumentFixed", "{where}: the alias {name} has the argument {argument}, which is in its fixed input"),
    ("argumentTwice", "{where}: the alias {name} has the argument {argument} two times"),
    ("argumentKind", "{where}: the alias {name} has the argument {argument}, which must be a string, an integer, a number, an enum of strings, or an array of these"),
    ("repeatedNotLast", "{where}: the alias {name} has the repeated argument {argument}, which is not the last argument"),
    ("optionalBeforeRequired", "{where}: the alias {name} has the optional argument {argument} before a required argument"),
    ("defaultArguments", "{where}: the default alias {name} takes no arguments"),
    ("badDefault", "{where}: options.cli.default must be the name of a command alias"),
    ("defaultHasReservedFlag", "{where}: the default alias {name} has the flag {flag}, which is a flag of the command line"),
    ("flagOfDefault", "{where}: the alias {name} has the name of a flag of the default alias {default}"),
  ]

  pure val GENERIC_MESSAGES: List[(str, str)] = [
    ("notObject", "{where}: options.cli.generic must be false or an object"),
    ("unknownMember", "{where}: options.cli.generic has the unknown member {members}"),
    ("badHelp", "{where}: options.cli.generic.help must be true or false"),
    ("badValue", "{where}: options.cli.generic.{command} must be false or a name"),
    ("badName", "{where}: the name {name} of {command} in options.cli.generic must start with a letter or _, and have only the letters a-z and A-Z, the digits 0-9, _ and -"),
    ("nameTaken", "{where}: the name {name} of {command} in options.cli.generic is the first word of a command or of an alias"),
    ("nameTwice", "{where}: options.cli.generic gives the name {name} to two generic commands"),
    ("capabilityUnreachable", "{where}: options.cli.generic removes callCapability, so {id} needs an alias: its input schema has no properties, so its command has no flags"),
    ("eventUnreachable", "{where}: options.cli.generic removes watchEvent, so the event {id} needs an alias"),
  ]

  pure val FILTER_MESSAGES: List[(str, str)] = [
    ("noOperator", "The filter {filter} of --where has no operator. Use = or !=."),
    ("otherOperator", "The filter {filter} of --where has the operator {operator} after the field {field}. Use = or !=."),
    ("unknownField", "The filter {filter} of --where has the field {field}, which is not a filter field. The filter fields are: {fields}."),
    ("noValue", "The filter {filter} of --where has no value for the field {field}."),
    ("refusedValue", "The value {value} of the field {field} in the filter {filter} of --where does not match the schema of the field: {schema}."),
  ]

  pure val FILTER_HELP: { header: str, line: str } = {
    header: "Filters (--where <field>=<value>,... or <field>!=<value>,...):",
    line: "  {field}=<{value}>",
  }
}

module factsData {
  import facts.* from "./facts"

  var facts: {
    callFailureKinds: List[str],
    cliExitCodes: List[(str, int)],
    cliWatchExitCodes: List[(str, int)],
    httpStatus: List[(str, int)],
    programFlags: List[List[str]],
    resumeFlags: List[List[str]],
    keepaliveMs: int,
    interruptGraceMs: int,
    publicAccess: str,
    missingCapabilityMessage: str,
    sseMediaType: str,
    httpCapnpMediaType: str,
    httpVerdictHeader: str,
    corsCredentialHeaders: str,
    corsExposeHeaders: str,
    httpCorsAllowMethods: str,
    httpCorsDefaultAllowHeaders: str,
    httpAttachmentsCorsAllowMethods: str,
    httpAttachmentsCorsDefaultAllowHeaders: str,
    attachmentFormat: str,
    attachmentHandleMinLength: int,
    attachmentHandleMaxLength: int,
    attachmentFailureTag: str,
    attachmentDefaultMediaType: str,
    attachmentDefaultName: str,
    attachmentNameHeader: str,
    attachmentSha256Header: str,
    attachmentMaxBytesDefault: int,
    mcpAttachmentScheme: str,
    mcpAttachmentMaxReadBytes: int,
    mcpCorsAllowMethods: str,
    mcpCorsDefaultAllowHeaders: str,
    httpCapabilitiesStreamPath: str,
    httpCapabilityStateSuffix: str,
    httpCapabilityUpdateTypes: List[str],
    httpWsSubprotocol: str,
    httpWsInitTimeoutMs: int,
    httpWsPing: str,
    httpWsPong: str,
    httpWsRefusalCodeOffset: int,
    httpWsCloseReasonMaxBytes: int,
    httpWsCloseCodes: List[(str, int)],
    httpWsProtectedHeaders: List[str],
    httpWsProtectedHeaderPrefix: str,
    capnpTlsAlpn: str,
    capnpWsSubprotocol: str,
    tlsHandshakeTimeoutMsDefault: int,
    capnpMaxMessageBytesDefault: int,
    capnpTraversalLimitWordsDefault: int,
    capnpNestingLimitDefault: int,
    capnpAttachmentChunkBytesDefault: int,
    capnpEventBufferLimitDefault: int,
    capnpMaxBatchSize: int,
    capnpMinTimestampMs: int,
    capnpMaxTimestampMs: int,
    capnpZstdStreamWindowBytes: int,
    capnpZstdHeaderBytes: int,
    capnpZstdDeltaFlag: int,
    capnpZstdDeltaMinBytes: int,
    capnpZstdDeltaHash: int,
    capnpZstdDeltaBits: int,
    capnpAuthTimeoutMsDefault: int,
    capnpWsCloseCodes: List[(str, int)],
    mcpProtocolVersion: str,
    mcpProtocolVersionKey: str,
    mcpEventsExtension: str,
    mcpSubscriptionId: str,
    mcpUnknownTool: int,
    mcpToolNamePattern: str,
    mcpToolNameMaxLength: int,
    mcpToolNameTooLong: str,
    mcpHeaderMismatch: int,
    mcpNamedMethods: List[str],
    mcpUriNamedMethods: List[str],
    mcpSkillsExtension: str,
    mcpSkillMaxFiles: int,
    mcpSkillMaxBytes: int,
    mcpSkillScheme: str,
    mcpSkillFile: str,
    mcpSkillNamePattern: str,
    mcpSkillNameMaxLength: int,
    mcpSkillMarkdownMediaType: str,
    mcpSkillTextMediaType: str,
    mcpSkillBinaryMediaType: str,
    mcpSkillMessages: List[(str, str)],
    mcpResourceNotFound: str,
    mcpSkillNotFound: str,
    mcpMissingUri: str,
    mcpHeartbeatMinMs: int,
    mcpHeartbeatMaxMs: int,
    mcpOAuthPath: str,
    mcpServerCardPath: str,
    mcpServerCardMediaType: str,
    mcpServerCardSchema: str,
    mcpServerCardCacheControl: str,
    mcpServerCardCorsHeaders: List[(str, str)],
    mcpServerCardNameMinLength: int,
    mcpServerCardNameMaxLength: int,
    mcpServerCardNamePartMaxLength: int,
    mcpServerCardDescriptionMaxLength: int,
    mcpServerCardVersionMaxLength: int,
    mcpEventErrors: List[(str, int)],
    mcpRejections: List[{ rejection: str, status: int, code: RpcCode }],
    startMessages: { sharedPrefix: str, resumeProperty: str, badFlagName: str, duplicateFlagName: str, badFlagCase: str, duplicateFlagSpelling: str },
    cliResumeFlagDescriptions: List[(str, str)],
    aliasMessages: List[(str, str)],
    genericMessages: List[(str, str)],
    filterMessages: List[(str, str)],
    filterHelp: { header: str, line: str },
  }

  action init = facts' = {
    callFailureKinds: CALL_FAILURE_KINDS,
    cliExitCodes: CLI_EXIT_CODES,
    cliWatchExitCodes: CLI_WATCH_EXIT_CODES,
    httpStatus: HTTP_STATUS,
    programFlags: PROGRAM_FLAGS,
    resumeFlags: RESUME_FLAGS,
    keepaliveMs: KEEPALIVE_MS,
    interruptGraceMs: INTERRUPT_GRACE_MS,
    publicAccess: "public",
    missingCapabilityMessage: "The server does not serve this capability.",
    sseMediaType: SSE_MEDIA_TYPE,
    httpCapnpMediaType: HTTP_CAPNP_MEDIA_TYPE,
    httpVerdictHeader: HTTP_VERDICT_HEADER,
    corsCredentialHeaders: CORS_CREDENTIAL_HEADERS,
    corsExposeHeaders: CORS_EXPOSE_HEADERS,
    httpCorsAllowMethods: HTTP_CORS_ALLOW_METHODS,
    httpCorsDefaultAllowHeaders: HTTP_CORS_DEFAULT_ALLOW_HEADERS,
    httpAttachmentsCorsAllowMethods: HTTP_ATTACHMENTS_CORS_ALLOW_METHODS,
    httpAttachmentsCorsDefaultAllowHeaders: HTTP_ATTACHMENTS_CORS_DEFAULT_ALLOW_HEADERS,
    attachmentFormat: ATTACHMENT_FORMAT,
    attachmentHandleMinLength: ATTACHMENT_HANDLE_MIN_LENGTH,
    attachmentHandleMaxLength: ATTACHMENT_HANDLE_MAX_LENGTH,
    attachmentFailureTag: ATTACHMENT_FAILURE_TAG,
    attachmentDefaultMediaType: ATTACHMENT_DEFAULT_MEDIA_TYPE,
    attachmentDefaultName: ATTACHMENT_DEFAULT_NAME,
    attachmentNameHeader: ATTACHMENT_NAME_HEADER,
    attachmentSha256Header: ATTACHMENT_SHA256_HEADER,
    attachmentMaxBytesDefault: ATTACHMENT_MAX_BYTES_DEFAULT,
    mcpAttachmentScheme: MCP_ATTACHMENT_SCHEME,
    mcpAttachmentMaxReadBytes: MCP_ATTACHMENT_MAX_READ_BYTES,
    mcpCorsAllowMethods: MCP_CORS_ALLOW_METHODS,
    mcpCorsDefaultAllowHeaders: MCP_CORS_DEFAULT_ALLOW_HEADERS,
    httpCapabilitiesStreamPath: HTTP_CAPABILITIES_STREAM_PATH,
    httpCapabilityStateSuffix: HTTP_CAPABILITY_STATE_SUFFIX,
    httpCapabilityUpdateTypes: HTTP_CAPABILITY_UPDATE_TYPES,
    httpWsSubprotocol: HTTP_WS_SUBPROTOCOL,
    httpWsInitTimeoutMs: HTTP_WS_INIT_TIMEOUT_MS,
    httpWsPing: HTTP_WS_PING_TYPE,
    httpWsPong: HTTP_WS_PONG_TYPE,
    httpWsRefusalCodeOffset: HTTP_WS_REFUSAL_CODE_OFFSET,
    httpWsCloseReasonMaxBytes: HTTP_WS_CLOSE_REASON_MAX_BYTES,
    httpWsCloseCodes: HTTP_WS_CLOSE_CODES,
    httpWsProtectedHeaders: HTTP_WS_PROTECTED_HEADERS,
    httpWsProtectedHeaderPrefix: HTTP_WS_PROTECTED_HEADER_PREFIX,
    capnpTlsAlpn: CAPNP_TLS_ALPN,
    capnpWsSubprotocol: CAPNP_WS_SUBPROTOCOL,
    tlsHandshakeTimeoutMsDefault: TLS_HANDSHAKE_TIMEOUT_MS_DEFAULT,
    capnpMaxMessageBytesDefault: CAPNP_MAX_MESSAGE_BYTES_DEFAULT,
    capnpTraversalLimitWordsDefault: CAPNP_TRAVERSAL_LIMIT_WORDS_DEFAULT,
    capnpNestingLimitDefault: CAPNP_NESTING_LIMIT_DEFAULT,
    capnpAttachmentChunkBytesDefault: CAPNP_ATTACHMENT_CHUNK_BYTES_DEFAULT,
    capnpEventBufferLimitDefault: CAPNP_EVENT_BUFFER_LIMIT_DEFAULT,
    capnpMaxBatchSize: CAPNP_MAX_BATCH_SIZE,
    capnpMinTimestampMs: CAPNP_MIN_TIMESTAMP_MS,
    capnpMaxTimestampMs: CAPNP_MAX_TIMESTAMP_MS,
    capnpZstdStreamWindowBytes: CAPNP_ZSTD_STREAM_WINDOW_BYTES,
    capnpZstdHeaderBytes: CAPNP_ZSTD_HEADER_BYTES,
    capnpZstdDeltaFlag: CAPNP_ZSTD_DELTA_FLAG,
    capnpZstdDeltaMinBytes: CAPNP_ZSTD_DELTA_MIN_BYTES,
    capnpZstdDeltaHash: CAPNP_ZSTD_DELTA_HASH,
    capnpZstdDeltaBits: CAPNP_ZSTD_DELTA_BITS,
    capnpAuthTimeoutMsDefault: CAPNP_AUTH_TIMEOUT_MS_DEFAULT,
    capnpWsCloseCodes: CAPNP_WS_CLOSE_CODES,
    mcpProtocolVersion: MCP_PROTOCOL_VERSION,
    mcpProtocolVersionKey: MCP_PROTOCOL_VERSION_KEY,
    mcpEventsExtension: MCP_EVENTS_EXTENSION,
    mcpSubscriptionId: MCP_SUBSCRIPTION_ID,
    mcpUnknownTool: MCP_UNKNOWN_TOOL,
    mcpToolNamePattern: MCP_TOOL_NAME_PATTERN,
    mcpToolNameMaxLength: MCP_TOOL_NAME_MAX_LENGTH,
    mcpToolNameTooLong: MCP_TOOL_NAME_TOO_LONG,
    mcpHeaderMismatch: MCP_HEADER_MISMATCH,
    mcpNamedMethods: MCP_NAMED_METHODS,
    mcpUriNamedMethods: MCP_URI_NAMED_METHODS,
    mcpSkillsExtension: MCP_SKILLS_EXTENSION,
    mcpSkillMaxFiles: MCP_SKILL_MAX_FILES,
    mcpSkillMaxBytes: MCP_SKILL_MAX_BYTES,
    mcpSkillScheme: MCP_SKILL_SCHEME,
    mcpSkillFile: MCP_SKILL_FILE,
    mcpSkillNamePattern: MCP_SKILL_NAME_PATTERN,
    mcpSkillNameMaxLength: MCP_SKILL_NAME_MAX_LENGTH,
    mcpSkillMarkdownMediaType: MCP_SKILL_MARKDOWN_MEDIA_TYPE,
    mcpSkillTextMediaType: MCP_SKILL_TEXT_MEDIA_TYPE,
    mcpSkillBinaryMediaType: MCP_SKILL_BINARY_MEDIA_TYPE,
    mcpSkillMessages: MCP_SKILL_MESSAGES,
    mcpResourceNotFound: MCP_RESOURCE_NOT_FOUND,
    mcpSkillNotFound: MCP_SKILL_NOT_FOUND,
    mcpMissingUri: MCP_MISSING_URI,
    mcpHeartbeatMinMs: MCP_HEARTBEAT_MIN_MS,
    mcpHeartbeatMaxMs: MCP_HEARTBEAT_MAX_MS,
    mcpOAuthPath: MCP_OAUTH_PATH,
    mcpServerCardPath: MCP_SERVER_CARD_PATH,
    mcpServerCardMediaType: MCP_SERVER_CARD_MEDIA_TYPE,
    mcpServerCardSchema: MCP_SERVER_CARD_SCHEMA,
    mcpServerCardCacheControl: MCP_SERVER_CARD_CACHE_CONTROL,
    mcpServerCardCorsHeaders: MCP_SERVER_CARD_CORS_HEADERS,
    mcpServerCardNameMinLength: MCP_SERVER_CARD_NAME_MIN_LENGTH,
    mcpServerCardNameMaxLength: MCP_SERVER_CARD_NAME_MAX_LENGTH,
    mcpServerCardNamePartMaxLength: MCP_SERVER_CARD_NAME_PART_MAX_LENGTH,
    mcpServerCardDescriptionMaxLength: MCP_SERVER_CARD_DESCRIPTION_MAX_LENGTH,
    mcpServerCardVersionMaxLength: MCP_SERVER_CARD_VERSION_MAX_LENGTH,
    mcpEventErrors: MCP_EVENT_ERRORS,
    mcpRejections: MCP_REJECTIONS,
    startMessages: START_MESSAGES,
    cliResumeFlagDescriptions: CLI_RESUME_FLAG_DESCRIPTIONS,
    aliasMessages: ALIAS_MESSAGES,
    genericMessages: GENERIC_MESSAGES,
    filterMessages: FILTER_MESSAGES,
    filterHelp: FILTER_HELP,
  }

  action step = facts' = facts
}
