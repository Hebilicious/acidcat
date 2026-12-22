# CLI surface

A protocol surface that serves the catalog of a target as a command line. The commands come from the catalog. Thus a new capability or a new event gets its command with no change to the surface.

## Commands

- **Names.** Each capability in the target is a command. The segments of the id give the path of the command: `aircon.power.set` becomes `aircon power set`. A shared prefix is a command that only contains other commands.
- **Input.** Each top-level property of the input schema becomes a flag `--<flag-name>`, for example `--celsius 22`, `--celsius=22` or `--retry-after-seconds 60`. `options.cli.flagCase` on the target chooses how `<flag-name>` derives from a property name:

  - `"exact"` (the default, when `options.cli.flagCase` is omitted): `<flag-name>` is the property name verbatim. No conversion occurs.
  - `"kebab"`: derive `<flag-name>` from the property name in three steps:

    1. Replace each `_` with `-`.
    2. Insert `-` between an ASCII lowercase letter or digit and an ASCII uppercase letter (`[a-z0-9][A-Z]`), and between an ASCII uppercase letter followed by an ASCII uppercase letter and an ASCII lowercase letter (`[A-Z][A-Z][a-z]`).
    3. Convert all ASCII uppercase letters to lowercase.

    For example: `retryAfterSeconds` becomes `retry-after-seconds`, `retry_after_seconds` becomes `retry-after-seconds`, `mediaType` becomes `media-type`, `textOnly` becomes `text-only`, `maxAgeMs` becomes `max-age-ms`, `HTTPPort` becomes `http-port`, and `already-kebab` stays `already-kebab`. Each derived flag name MUST match `^[a-z][a-z0-9]*(-[a-z0-9]+)*$`, MUST NOT be a reserved flag (`--help`, `--version`, or `--cursor` / `--max-age-ms` on an event), and two top-level properties of the same input schema MUST NOT derive the same flag name. `acid-cat check` rejects a catalog that breaks any of these rules, and a program MUST stop with an error when it starts. The command line accepts `--<flag-name>` only, and stores the value in the input object under the original property name from the schema.
  - `"any"`: uses the same canonical kebab-case `<flag-name>` and the same validation and collision rules as `"kebab"` for `usage`, `listCatalog`, `--help` and error messages. On input, the command line accepts any of four spellings for each property: canonical kebab-case (`--retry-after-seconds`), camelCase (`--retryAfterSeconds`, formed by removing `-` and uppercasing the next ASCII letter), snake_case (`--retry_after_seconds`, formed by replacing `-` with `_`), and the original schema property name. Two top-level properties of the same input schema MUST NOT share an accepted spelling. Passing two spellings of the same non-repeated flag on one invocation is rejected as a duplicate flag (exit code 3, empty standard output); for repeated array and filter flags, spellings accumulate in argument order. Under `"kebab"` and `"any"`, an accepted spelling of a top-level property flag MUST NOT be a reserved flag (`--help`, `--version`, or `--cursor` / `--max-age-ms` on an event). Output flags and flag aliases on the default alias MUST NOT collide with any accepted spelling of a property flag. Output view flags (`--view`, `--json`) follow [Output views](#output-views).

  `callCapability <id> '<json>'` and `watchEvent <id> '<json>'` always take the original property names from the schema. When projecting a catalog to a target, keep `options.cli.flagCase` on that target.

  Each flag that is not a switch takes a value. Such a flag, with no `=`, takes the next argument as its value, also when that argument starts with `-`: `--key --cursor` gives the value `--cursor`. The argument `--help` is the exception: it is not the value of the flag before it, and the program writes the help. The same is true for `-h`, when the program takes it as `--help`. Such a flag with no argument after it is not valid. A switch takes no value, so the argument after it is an argument of its own. If the input schema has a `$ref`, use the type that it refers to, also when the schema has other members, such as a `description`. If a property schema is a `$ref`, use the type that it refers to. A property in `required` is a required flag. The provider validates the input against the schema.

  | Property schema | Flag value |
  | --- | --- |
  | `enum` of strings | One of the strings |
  | `integer` or `number` | A number |
  | `boolean` | A switch |
  | `string` | The text |
  | `array` with simple items | One item, or JSON text of the array. The flag is a repeated flag |
  | A [filter flag](#filters) | One filter, such as `mode=cool,dry`, or JSON text of the array. The flag is a repeated flag |
  | Other | JSON text |

  The items of an `array` are simple if its `items` schema is an `enum` of strings, `integer`, `number` or `string`. If the `items` schema is a `$ref`, use the type that it refers to. A repeated flag gives the array in one of two forms:

  1. If the flag occurs exactly once, and its value is JSON text of an array, the array is that value. For example, `--seasons '[1,2]'` gives `[1, 2]`, and `--seasons '[]'` gives an empty array.
  2. If not, each occurrence of the flag gives one item, with the flag value of the `items` schema. The items are in the order of the flags. For example, `--seasons 1 --seasons 2` gives `[1, 2]`, and `--tags '["a"]' --tags b` gives the two strings `["a"]` and `b`.

  A required repeated flag MUST occur at least once. If an optional repeated flag does not occur, the input does not have the property. An `array` with other items, or with no `items` schema, takes JSON text.

- **First `--`.** A program MUST ignore a first argument `--`: `aircon -- status` is `aircon status`. Package runners, such as `pnpm` and `npx`, pass this `--` to the program. A `--` after the first argument is an argument.
- **Generic commands.** Three commands work for each id: `callCapability`, `listCatalog` and `watchEvent`. `callCapability <id> [input]` calls a capability with its input as JSON text. The default input is `{}`. Use `callCapability` when the input schema has no top-level `properties` member. `listCatalog` writes a JSON array: one item for each capability of the target, then one item for each event of the target. A capability has `kind: "capability"`, `id`, `description`, `available` and `usage`. For [output views](#output-views), include the capability’s `views` map and its ordered `preferredViews` array for this target when present. A capability with a [document output](#documents) also has `mediaType`: the media type of its documents. A capability with one or more [aliases](#aliases) also has `aliases`: the usage of each alias, in code point order of the names of the aliases. An event has `kind: "event"`, `id`, `description` and `usage`, and `aliases` in the same way.
- **Usage.** The `usage` of a capability is one line of text that tells how to call it. Each part has one space before it:

  1. The name of the program.
  2. If the capability has an input schema with no top-level `properties` member: `callCapability <id> '<json>'`, with the id of the capability. Nothing comes after it.
  3. If not, the path of the command, then one part for each flag. The required flags come first, then the optional flags. In each of these two lists, the flags are in code point order of their derived flag names.

  | Property schema | Required flag | Optional flag |
  | --- | --- | --- |
  | `enum` of strings | `--name <a\|b>`, with the strings in the order of the `enum` | `[--name <a\|b>]` |
  | `integer` | `--name <integer>` | `[--name <integer>]` |
  | `number` | `--name <number>` | `[--name <number>]` |
  | `boolean` | `--name` | `[--name]` |
  | A [document input](#standard-input) | `--name <document>` | `[--name <document>]` |
  | An [attachment input](#attachments) | `--name <file>` | `[--name <file>]` |
  | Other `string` | `--name <string>` | `[--name <string>]` |
  | `array` with simple items | `--name <value>...`, with `<value>` as for the `items` schema, for example `--name <integer>...` or `--name <a\|b>...` | `[--name <value>...]` |
  | A [filter flag](#filters) | `--where <filter>...` | `[--where <filter>...]` |
  | Other | `--name <json>` | `[--name <json>]` |

  If a property schema or an `items` schema is a `$ref`, use the type that it refers to. A value shown as `<json>` or `<document>`, and the input `'<json>'`, also take the value `-`, which reads [standard input](#standard-input). A capability with no input schema, or with `"properties": {}`, has no flags. For example, with the program name `aircon`: `aircon power set --on`, `aircon fan set --speed <auto|low|medium|high>`, `aircon schedule set --days <mon|tue|wed|thu|fri|sat|sun>... [--hours <integer>...]` and `aircon status get`.
- **Help.** If an argument after the path of a command is `--help`, the program MUST write the help of the capability to standard output, and the exit code is 0. The program does not call the capability. The **help** of a capability, an alias or an event has these sections, separated by one empty line:

  1. `Usage: ` and the **synopsis**. If the input schema has no top-level `properties` member, the synopsis is the full usage (`<program> callCapability <id> '<json>'`, `<program> <alias> '<json>'`, or `<program> watchEvent <id> '<json>' [--cursor <string>] [--max-age-ms <integer>]`). Otherwise, the synopsis is `<program>`, the command path or alias name, any positional arguments of the alias, each required flag in usage order, and `[flags]` when the command, alias or event has at least one optional flag. For an event, `--cursor` and `--max-age-ms` are optional flags, so an event with top-level `properties` or no input schema ends with `[flags]`.
  2. The description.
  3. `Arguments:`, when an alias has [positional arguments](#positional-arguments). List each positional argument in the order of `arguments`. For each argument, write two spaces and its exact positional usage token (for example `  <path>`, `  [<path>]`, `  <catalog>...`, or `  <a|b>`). When the property schema (or the type its `$ref` refers to) has a non-empty `description` or a `default` annotation, write one more line indented with six spaces using the same format as `Flags:` (`      <description> (default: <canonical-json>)`, `      <description>`, or `      Default: <canonical-json>`).
  4. `Flags:`, when the command, alias or event has at least one flag outside [flag sets](#flag-sets) (excluding positional arguments of an alias, and including `--cursor` and `--max-age-ms` for an event). List the required flags first, then the optional flags, each in code point order of derived flag name, with `--cursor` and `--max-age-ms` at the end for an event. For each flag, write two spaces and its exact usage token (for example `  --on`, `  [--strict]`, `  [--deadline <integer>]`, `  [--cursor <string>]` or `  [--max-age-ms <integer>]`). When the property schema (or the type its `$ref` refers to) has a non-empty `description` or a `default` annotation, write one more line indented with six spaces:
     - Both present: `      <description> (default: <canonical-json>)`
     - Only `description`: `      <description>`
     - Only `default`: `      Default: <canonical-json>`

     Format `<canonical-json>` in compact [canonical JSON](../catalog.md#canonical-form) with no spaces. A `default` annotation in JSON Schema is documentation only; the CLI surface does not inject defaults at run time. For an event, `--cursor` has the description `Resume after this cursor of an occurrence.` and `--max-age-ms` has the description `Do not replay occurrences older than this number of milliseconds.`
  5. One section for each [flag set](#flag-sets), in code point order of its derived CLI flag name, when the capability command or alias has flag sets.
  6. The [filter list](#filters), when the flags include a [filter flag](#filters).

  For example: `aircon power set --help` writes:

  ```
  Usage: aircon power set --on

  Turn the unit on or off.

  Flags:
    --on
  ```

  Root `--help` lists each alias with its synopsis (without the program name prefix) so commands with many optional flags stay concise. It lists the generic commands in a section of their own, after the line `Generic commands:`, one line for each. It lists `watchEvent` only when the target has an event. A target can [rename, remove or hide](#generic-commands) them.

  A program MAY take the argument `-h` as `--help` in each rule of this surface, unless a flag that the application adds has the name `-h`.
- **Shared prefix.** The **command list** of a shared prefix has the line `Commands:`, then one line for each capability whose path starts with the words of the shared prefix. Each of these lines is two spaces and the usage of the capability. The capabilities are in the order of `listCatalog`. For example, `aircon status` has the command list `Commands:`, `  aircon status get`, `  aircon status report` and `  aircon status export --path <string>`.

  | Arguments | Standard output | Standard error | Exit code |
  | --- | --- | --- | --- |
  | `<prefix> --help` | The command list | Nothing | 0 |
  | `<prefix>`, or `<prefix>` and arguments that are not `--help` | Nothing | The command list | 2 |

  A shared prefix can have one word or more words: `aircon --help` and `aircon status --help` are both the help of a shared prefix, if no capability has the path `aircon` or `aircon status`. The program uses the longest shared prefix at the start of the arguments. If the arguments after it do not continue the path of a command, the command is unknown. If one of these arguments is `--help`, the program writes the command list to standard output. If not, the program writes the command list to standard error. For example, `aircon status --on`, `aircon status nope` and `aircon status` all write the command list of `aircon status` to standard error, with exit code 2. These rules do not apply to a shared prefix that is the name of an alias, a [prefix default](#aliases). The alias then runs, and `--help` after it writes the help of the alias.
- **Cancellation.** An interrupt (`SIGINT`) cancels the call. When the call ends after the interrupt, the program writes the outcome of the call, and exits with the exit code of that outcome, as [Outcomes](#outcomes) tells. For example, a value without a negative verdict after the interrupt has exit code 0. If the call has not ended within a grace period after the interrupt, the program SHOULD exit with code 130. The default grace period is one second. A program MAY give a different grace period, for example to let a server close its connections. At a second interrupt, the program SHOULD exit with code 130 at once.

Each command of the program comes from the catalog of the target: the command of a capability, an [alias](#aliases), `watchEvent` of an [event](#events), or a generic command. An application MAY add its own flags, for example the flags that choose the form of the output (see [Outcomes](#outcomes)). If two flags have the same name, the program MUST stop with an error when it starts.

## Standard input

The value `-` reads a value from standard input, for the values that carry a document. Thus a large value, such as the findings of a review as JSON or the text of a report, does not need to fit in an argument. A file comes through the shell:

```sh
review submit --findings - < findings.json
cat findings.json | review submit --findings -
review callCapability review.submit - < input.json
```

- **Document input.** A **document input** is a top-level property of an input schema with these two rules:

  1. Its flag value is the text: the row `string` of the table in [Commands](#commands).
  2. It has the two rules of a [document output](#documents), **String** and **Media type**, for the property schema and the type that its `$ref` refers to.

  For example, `{ "type": "string", "contentMediaType": "text/plain" }`, or a `$ref` to a type with `type: "string"` and `contentMediaType`. A property schema with `type: "string"` and `contentMediaType` beside a `$ref` to a type with no `type` is not a document input: the flag uses the type that the `$ref` refers to, so the row is "Other", and the flag takes JSON text.
- **Values.** The value `-` reads standard input when it is one of these:

  1. The value of a flag that takes JSON text: a property schema of the row "Other" of the table in [Commands](#commands), or an `array` that takes JSON text.
  2. The value of the flag of a document input.
  3. The input of `callCapability <id> [input]`, of `watchEvent <id> [input]`, or of an alias that takes the input as JSON text.

  The rule reads the value, not the form of the flag: `--name -` and `--name=-` are the same. A [positional value](#positional-arguments) of `-` has the same meaning as `--name=-`. For a document input named `text`, `read -` reads standard input as `read --text=-` does. Text that is `-` is never valid JSON, so the rule changes no command line that gives JSON text.
- **Other values.** For each other value, `-` is the text `-`, and the program does not read standard input: for example `--path -` for a `string` with no `contentMediaType`, and an item of a repeated flag.
- **Text.** The program reads the bytes of standard input up to its end, as UTF-8. For a document input, the value is that text exactly: the program adds and removes no line feed, and an empty standard input gives the empty string. For JSON text, the program reads the text as it reads the same text in an argument. Thus standard input that is not JSON has the outcome of the same text in an argument.
- **Errors.** One value at most in each call can read standard input. With two values that read standard input, the input is not valid. Standard input that is not UTF-8 is not valid. In each case, the program writes the error to standard error and does not call the capability or subscribe, and the exit code is 3, as [Outcomes](#outcomes) tells.
- **Order.** The program reads standard input after the checks that the command line itself makes on the arguments:

  1. The capability, the event or the alias is in the target.
  2. Each flag is known, and each required flag occurs.
  3. Each other value has the form of its flag, and no argument is too many.
  4. One value at most reads standard input.

  If one of these checks fails, the program does not read standard input. For the first three checks, the outcome is the outcome of the same command line with a valid value in place of `-`. For example, `callCapability no.such.id -` exits with code 2 at once, as `callCapability no.such.id '{}'` does, also when standard input never ends. The provider validates the input against the schema after the read, as [Commands](#commands) tells. Thus a value that has the form of its flag, but that the schema does not accept, gives exit code 3 only after the end of standard input.
- **No wait.** The program reads standard input only for a value `-` that reads it. A command with no such value does not read standard input, and does not wait for its end.
- **Usage.** The usage of a document input is `<document>`, as [Commands](#commands) tells. Thus `listCatalog` and `--help` tell which values accept `-`: each value shown as `<json>` or `<document>`, and `'<json>'`.

## Generic commands

`options.cli.generic` of a target sets its [generic commands](#commands). With no `generic`, the target has the three commands with their names, and root `--help` lists them.

- `false` removes the three commands.
- An object sets each command. Each member is optional:

| Member | Value |
| --- | --- |
| `callCapability`, `listCatalog`, `watchEvent` | A string is the new name of the command. `false` removes the command |
| `help` | `false` leaves the generic commands out of root `--help`. They still work. The default is `true` |

```json
{
  "targets": {
    "cli": {
      "surfaces": ["cli"],
      "options": { "cli": { "generic": { "listCatalog": "ls", "watchEvent": false } } }
    }
  }
}
```

The object can also have members whose names start with `x-`. A program ignores them. It MUST NOT have other members.

- **Names.** A name matches `[A-Za-z_][A-Za-z0-9_-]*`. It MUST NOT be the first word of the path of a command or of a command alias. Two generic commands MUST NOT have the same name.
- **New name.** The new name replaces the name of this specification: with `"listCatalog": "ls"`, `aircon ls` writes the list, and `aircon listCatalog` is an unknown command. Each usage, help and list has the new name. In the rules of this specification, `callCapability`, `listCatalog` and `watchEvent` mean the command, with each name that a target gives it.
- **Removed command.** A removed command is an unknown command, and no usage, help or list has it. Each id stays reachable:
  - With no `callCapability`, each capability of the target whose input schema has no top-level `properties` member MUST have an [alias](#aliases). Its usage is the usage of its first alias, in code point order of the names.
  - With no `watchEvent`, each event of the target MUST have an alias. Its usage is the usage of its first alias, in the same order.

If `generic` breaks a rule of this section, the program MUST stop with an error when it starts. `acid-cat check` rejects the catalog.

With no `callCapability`, a caller cannot give an input property named `view` or `json` to a capability with [views](#output-views), except in the fixed input of an alias. With no `listCatalog`, no command gives the availability and the usage of each capability as JSON.

## Aliases

An **alias** is a short name for a capability or an event. The catalog gives the aliases of a target in the options of the target, in `options.cli.aliases`. Each key is the name of an alias. Each value is an object with one of `capability` and `event`:

| Member | Required | Value |
| --- | --- | --- |
| `capability` | One of the two | The id of the capability. The capability MUST be in the catalog of the target |
| `event` | One of the two | The id of the event. The event MUST be in the catalog of the target |
| `input` | No | A JSON object: the **fixed input**. Each key MUST be a top-level property of the input schema of the capability or the event |
| `arguments` | No | A list of names of top-level properties of the input schema: the [positional arguments](#positional-arguments) of the alias, in order |

An alias can also have members whose names start with `x-`. A program ignores them. An alias MUST NOT have other members.

`options.cli.default` is the name of the **default alias**. It MUST be the name of a command alias.

```json
{
  "targets": {
    "cli": {
      "surfaces": ["cli"],
      "options": {
        "cli": {
          "aliases": {
            "status": { "capability": "aircon.status.get" },
            "--on": { "capability": "aircon.power.set", "input": { "on": true } },
            "--off": { "capability": "aircon.power.set", "input": { "on": false } },
            "aircon power": { "capability": "aircon.power.set" },
            "follow": { "event": "aircon.status.changed" },
            "fan": { "capability": "aircon.fan.set" },
            "fan high": { "capability": "aircon.fan.set", "input": { "speed": "high" } },
            "export": { "capability": "aircon.status.export", "arguments": ["path"] }
          },
          "default": "status"
        }
      }
    }
  }
}
```

- **Target.** A target that has `options.cli` MUST have the surface `cli`.
- **Names.** A **command alias** has a name that is one word, or two words with one space between them, for example `fan high`. A **flag alias** has a name that is `--` and one word. Each word matches `[a-z][a-z0-9]*(-[a-z0-9]+)*`. The name of a command alias MUST NOT be the path of the command of a capability in the target. The name of a flag alias MUST NOT be `--help`, `--version`, or the name of a different flag of the program, for example a flag that the application adds.
- **Prefix default.** The name of a command alias MAY be a shared prefix of one word or two words: `inbox` for the capabilities `inbox.adopt` and `inbox.list`, or `aircon power` for `aircon.power.set`. The alias is then the **prefix default** of that shared prefix. The commands under the shared prefix keep their paths. A two-word alias can also have a first word that is a shared prefix, when its name is not the path of a command: `inbox all`.
- **Group.** The command aliases whose names have the same first word are a **group**. A group can have a one-word alias with that word and two-word aliases: `fan`, `fan auto` and `fan high`.
- **Call.** The name of an alias is the first argument, or the first two arguments for a two-word alias: `aircon status`, `aircon --on`, `aircon fan high`. The flags come after the name, with the rules of [Commands](#commands). The flags come from the properties of the input schema that are not in the fixed input. A property in the fixed input is not a flag: a flag with its name is not valid. The input is the fixed input with the properties of the flags. The provider validates this input, fixed input included, as it validates the input of each call or subscription. If an argument after the name is `--help`, the program MUST write the [help](#commands) of the alias to standard output, and the exit code is 0.
- **Dispatch.** The program finds the command or the alias of the arguments in this order:

  1. If the arguments start with the path of the command of a capability, the program runs that command: `aircon aircon power set --on`.
  2. If not, and the words after the name of an alias continue the path of a command, the program follows the rules of [Commands](#commands) for these words: with the prefix default `inbox` and the capability `inbox.items.list`, `inbox items` is the shared prefix `inbox items`, not the alias `inbox`.
  3. If not, and the first two arguments are the name of a two-word alias, the program runs that alias. This is also true when the one-word alias of the group takes the input as JSON text.
  4. If not, and the first argument is the name of a one-word alias, the program runs the one-word alias with the other arguments.
  5. If not, the arguments are an unknown command.

  In steps 3 and 4, the argument after the name of the alias is an unknown command if it is a word, and one of these is true: the alias is a prefix default, or the alias has one word, has no positional arguments and its group has two-word aliases. For example: `aircon fan medium`, and `aircon aircon power nope`. A word is a text that matches the pattern of a word in **Names**. If the first argument is the first word of a group with no one-word alias, and the first two arguments are not the name of an alias, the arguments are an unknown command. The name of an alias is never the path of a command, so the arguments name one command or one alias at most.

  A one-word alias with positional arguments takes the remaining arguments when no two-word alias matches. For example, give `review` an optional string `path` in `arguments` and a switch `document`. Give `review record` a required string `file` in `arguments`.

  | Arguments | Alias | Input |
  | --- | --- | --- |
  | `review` | `review` | `{}` |
  | `review kitchen` | `review` | `{"path":"kitchen"}` |
  | `review --document kitchen` | `review` | `{"document":true,"path":"kitchen"}` |
  | `review record answers.json` | `review record` | `{"file":"answers.json"}` |
  | `review ./record` | `review` | `{"path":"./record"}` |
  | `review --path record` | `review` | `{"path":"record"}` |
- **Capability.** An alias of a capability makes the same call as the command of the capability, with the outcomes of [Outcomes](#outcomes).
- **Event.** An alias of an event subscribes as `watchEvent` does, with the same ends and exit codes: `aircon follow` is `aircon watchEvent aircon.status.changed`. It also takes `--cursor` and `--max-age-ms`, as in [Events](#events).
- **No input.** If the capability or the event has no input schema, the alias has no flags from the input. An alias of a capability then takes no other argument. An alias of an event then takes only `--cursor` and `--max-age-ms`.
- **No properties.** If the capability or the event has an input schema with no top-level `properties` member, the alias takes the input as JSON text, as `callCapability` and `watchEvent` do: `<name> [input]`. The default input is `{}`. Such an alias MUST NOT have a fixed input.
- **Usage.** The usage of an alias is the name of the program, the name of the alias with each of its words, the [positional arguments](#positional-arguments) of the alias, then the flags as in [Commands](#commands), with only the properties that are not in the fixed input and are not positional arguments. If the input schema has no top-level `properties` member, the flags are replaced by `'<json>'`. The usage of an alias of an event ends with `[--cursor <string>] [--max-age-ms <integer>]`. For example: `aircon status`, `aircon --on`, `aircon fan high`, `aircon export <path>` and `aircon follow [--cursor <string>] [--max-age-ms <integer>]`.
- **Default alias.** With no arguments, the program runs the default alias: `aircon` is `aircon status`. The default alias can have one word or two words. If the first argument starts with `--`, and it is not the name of a flag alias or a flag of the program, the program runs the default alias with all the arguments as its flags. A flag of the default alias MUST NOT have the name of a flag alias or of a different flag of the program. `--help` writes the help. With no default alias, the program writes the help when it gets no arguments.

If an alias breaks a rule of this section, the program MUST stop with an error when it starts. `acid-cat check` rejects a catalog with an alias that breaks a rule of this section.

### Positional arguments

A **positional argument** is a property of the input that an alias takes as a value with no flag name: `aircon export status.json` is `aircon export --path status.json`. `arguments` of an alias gives the names of these properties, in the order of the values. An empty list is the same as no `arguments`.

- **Properties.** Each name in `arguments` MUST be a top-level property of the input schema. It MUST NOT be in the fixed input, MUST NOT name a [flag set](#flag-sets) property, and MUST NOT be in the list two times. If the property schema is a `$ref`, use the type that it refers to. The property schema MUST be an `enum` of strings, `integer`, `number`, `string`, or an `array` with simple items, as in [Commands](#commands). A `boolean` is a switch and takes no value. Other schemas take JSON text. Thus neither can be a positional argument.
- **Order.** An `array` with simple items is a **repeated argument**. It takes one value or more. Only the last positional argument can be a repeated argument. A property in `required` is a required argument. An optional argument MUST NOT come before a required argument. These two rules give each list of values one reading.
- **Aliases.** A flag alias, a prefix default, and the default alias MUST NOT have positional arguments. A flag alias has the form of a switch, and a switch takes no value. After a prefix default, a word is a command, or the arguments are an unknown command, as **Dispatch** tells. The default alias runs with no command word, so a positional value of the default alias and a mistyped command would look the same. The input schema of an alias with positional arguments MUST have a top-level `properties` member. An alias of an event takes positional arguments with the same rules.
- **Reading.** The program reads the arguments after the name of the alias in order. A flag that takes a value, with no `=`, takes the next argument as its value, as in [Commands](#commands). For an alias of an event, `--cursor` and `--max-age-ms` take a value. A single `-` that is not the value of a flag is a positional value. Each other argument that starts with `-` is a flag. Each other argument is a **positional value**. Each property of a positional argument stays a flag. The positional values fill, in order, the positional arguments whose properties do not occur as flags. A repeated argument takes each value that remains. Thus flags can come before, between and after the positional values: with `"arguments": ["from", "to"]` and a boolean property `force`, `copy a b`, `copy --to b a` and `copy a --force b` give `a` to `from` and `b` to `to`.
- **Values.** A positional value gives its property the value of the flag with the same name, as in [Commands](#commands). The values of a repeated argument are the values of a repeated flag, in order. Thus one value that is JSON text of an array gives that array. A lone `-` follows the [standard input](#standard-input) rules. Use the flag for a longer value that starts with `-`, for example `aircon export --path=-status.json`.

  For an alias `fmt` with a repeated argument `paths` of strings, `fmt -` is `fmt --paths=-`. The command `fmt a - b` gives `["a","-","b"]`. For the two-word alias in [Dispatch](#aliases), `review record -` is `review record --file=-`. These paths are plain strings. Neither command reads standard input.

- **Errors.** A positional value with no positional argument to fill is not valid. A required argument with no value is a required flag that does not occur. A value that is not valid for the property schema is a flag value that is not valid. In each case, the exit code is 3, as [Outcomes](#outcomes) tells. If an argument after the name is `--help`, the program writes the help of the alias.
- **Usage.** In the usage of an alias, the positional arguments come after the name of the alias, in the order of `arguments`, before the flags. Each part has one space before it:

  | Property schema | Required argument | Optional argument |
  | --- | --- | --- |
  | `enum` of strings | `<a\|b>`, with the strings in the order of the `enum` | `[<a\|b>]` |
  | `integer`, `number` or `string` | `<name>`, with the derived flag name of the property | `[<name>]` |
  | `array` with simple items | `<value>...`, with `<value>` as above for the `items` schema, for example `<name>...` or `<a\|b>...` | `[<value>...]` |

  For example, with `"arguments": ["catalog"]` for a required `array` of strings, and an optional boolean `strict`: `acid-cat check <catalog>... [--strict]`.

## Flag sets

A **flag set** flattens a top-level object property of a capability's input schema into command-line flags under the property's derived CLI name. Declare flag sets in `targets.<target>.options.cli.flagSets`. Each key is the id of a capability in the target. Each value is a non-empty object mapping top-level input property names to flag-set definitions.

```json
{
  "targets": {
    "cli": {
      "surfaces": ["cli"],
      "options": {
        "cli": {
          "flagSets": {
            "implementation.conform": {
              "capnp": { "primary": "address" },
              "mcp": { "primary": "url" },
              "pollLease": {},
              "webhook": {}
            }
          }
        }
      }
    }
  }
}
```

Each flag-set definition is an object with an optional string member `primary`. It MAY also have members whose names start with `x-`; a program ignores them. It MUST NOT have other members.

- **Validation.** `acid-cat check` rejects a catalog that breaks any rule below, and a program MUST stop with an error when it starts:
  1. Each capability id in `flagSets` MUST exist in the catalog of the target, and its mapping MUST have at least one property.
  2. Each flag-set property MUST exist in the top-level `properties` of the resolved input schema of the capability in the catalog of the target (after `inputPropertyAudience` projection).
  3. The resolved schema of each flag-set property MUST have `type: "object"` (not an array of types) and a non-empty `properties` object.
  4. A flag-set property MUST NOT have a child property that is a [filter flag](#filters) or an [attachment input](#attachments).
  5. The **prefix** is the derived CLI flag name of the flag-set property under the target's `options.cli.flagCase` (`"exact"` uses the property name verbatim; `"kebab"` and `"any"` convert it to kebab-case). Under `"kebab"` or `"any"`, the prefix MUST match `^[a-z][a-z0-9]*(-[a-z0-9]+)*$`. Under `"exact"`, the prefix MUST be non-empty, contain no whitespace, and MUST NOT start with `-`.
  6. If `primary` is set, it MUST name a property in the flag set's `properties`, MUST be in the flag set's `required` list, and its resolved schema MUST NOT have `type: "boolean"`. Its canonical CLI flag name is the prefix (for example `capnp.address` becomes `--capnp`, and `pollLease.mcp` becomes `--pollLease` under `"exact"` or `--poll-lease` under `"kebab"` and `"any"`).
  7. Each other child property derives a child flag segment under the target's `options.cli.flagCase` (`"exact"` uses the child property name verbatim; `"kebab"` and `"any"` convert it to kebab-case). Under `"kebab"` or `"any"`, the derived segment MUST match `^[a-z][a-z0-9]*(-[a-z0-9]+)*$`. Under `"exact"`, the child property name MUST be non-empty, contain no whitespace, and MUST NOT start with `-`. Its canonical CLI flag name is `<prefix>-<child-flag-name>` (for example `webhook.minTtlMs` becomes `--webhook-minTtlMs` under `"exact"` or `--webhook-min-ttl-ms` under `"kebab"` and `"any"`).
  8. All accepted CLI flag spellings under the target's `options.cli.flagCase` across a capability or alias (regular top-level properties, all flag-set child flags, `--help` and `--version`, output flags, flag aliases on the default alias, and `--view` and `--json` when the capability declares output views) MUST be distinct.
  9. An alias's `arguments` MUST NOT name a flag-set property. An alias's fixed `input` MAY fix a whole flag-set property, which removes all of that flag set's flags from the alias.
- **Target projection.** When projecting a catalog to a target, keep `options.cli.flagSets` entries only for capabilities present in that target.
- **Usage and help.** A flag-set property does not get its own `--<name> <json>` flag on the capability command or alias. `callCapability <id> '<json>'` continues to take nested JSON directly.
  - In `usage`, `listCatalog`, and the `Usage:` synopsis of `--help`: when the flag-set property is required at top level, its required child flags are required flags (`--flag <type>`) and its optional child flags are optional flags (`[--flag <type>]`); when the flag-set property is optional at top level, all of its child flags are optional flags (`[--flag <type>]`). Required flags come first, then optional flags, each in code point order of their derived CLI flag name.
  - In `--help`: top-level (non-flag-set) flags appear under `Flags:` (omitted when there are no top-level flags). Each flag set then renders its own section after `Flags:` and before `Filters (...):`, in code point order of the flag-set prefix. Its heading label is the flag-set schema's `title` if present and non-empty, otherwise its prefix. When the flag-set property is optional at top level and has at least one required child property, the heading is `<Label> (requires <flags> when set):`, where `<flags>` is the comma-space-separated list of required child flags in code point order of their derived CLI flag names (for example `Webhook (requires --webhook-cert, --webhook-key, --webhook-principal when set):`). Otherwise, the heading is `<Label>:`. Under the heading, list the flag set's required child flags first, then its optional child flags, each in code point order of derived CLI flag name, using the same two-space usage token and six-space description or canonical JSON default line format as `Flags:`.
- **Parsing and reconstruction.** Each flattened child flag parses according to its child schema (including repeated flags and `-` standard input for JSON or document child schemas). Under `options.cli.flagCase: "any"`, each flag-set child flag accepts the same case spellings as any CLI flag of that canonical name (kebab-case, camelCase, and snake_case — for example `webhook.minTtlMs` accepts `--webhook-min-ttl-ms`, `--webhookMinTtlMs`, and `--webhook_min_ttl_ms`, and a primary `pollLease.mcp` accepts `--poll-lease`, `--pollLease`, and `--poll_lease`). Passing two different spellings of the same non-repeated child flag on one invocation is rejected as a duplicate flag (exit code 3, empty standard output); for repeated child flags, spellings accumulate in argument order.
  - **Pre-stdin validation.** Before reading standard input (`-`) or opening any attachment file, the program MUST verify required child flags: if an optional flag set has at least one child flag provided on the command line (including falsy values such as a boolean switch, `0`, or `""`), every required child flag of that flag set MUST also be provided; if a required flag set is missing any required child flag, it fails the same way. On a missing required child flag, the program writes an error naming `--<flag>` to standard error, writes nothing to standard output, does not call the capability, and exits with code 3 (`invalid-input`). Schema `default` annotations never activate a flag set.
  - **Object reconstruction.** After resolving any `-` standard input value: omit an optional flag set with zero flags provided; set `<prop>: {}` for a required flag set with zero flags provided; set `<prop>: { <child>: <value>, ... }` using the original schema property names when one or more child flags are provided.

## Events

- **Names.** `watchEvent <id>` subscribes to the event with that id. If the event is not in the target, the subscription fails as `unknown-capability`, whatever the arguments after the id, also `--help`.
- **Input.** If the input schema of the event has a top-level `properties` member, each property is a flag, with the rules of [Commands](#commands): `aircon watchEvent aircon.status.changed --room kitchen`. If not, `watchEvent <id> [input]` takes the input as JSON text. The default input is `{}`.
- **Cursor.** `--cursor <cursor>` gives the cursor, and `--max-age-ms <integer>` gives `maxAgeMs`. Each occurrence on standard output has its cursor, so a script can keep the last cursor, and resume with it after the program stops. They take a value as the flags of the input do. The program reads the arguments from left to right, so `--key --cursor` gives the flag `--key` the value `--cursor`, and `--cursor --key` gives the cursor `--key`. These two flags are not properties of the input. If any accepted spelling of a top-level property of the input schema of an event is `cursor` or `max-age-ms` under the target's `options.cli.flagCase`, `acid-cat check` rejects the catalog and the program MUST stop with an error when it starts.
- **Usage.** The `usage` of an event is the name of the program, `watchEvent`, the id, the flags as for a capability, and then `[--cursor <string>] [--max-age-ms <integer>]`. If the input schema has no top-level `properties` member, it is the name of the program, `watchEvent <id> '<json>'`, and the same two flags.
- **Help.** If an argument after `watchEvent <id>` is `--help`, and the event is in the target, the program MUST write the [help](#commands) of the event to standard output, and the exit code is 0. The program does not subscribe.
- **Occurrences.** Each occurrence goes to standard output as its JSON on one line, as soon as it comes.
- **Cancellation.** An interrupt (`SIGINT`) cancels the subscription. If the subscription has not ended within a grace period after the interrupt, the program SHOULD exit with code 130, and write nothing to standard error. At a second interrupt, it SHOULD exit in the same way at once.

| End | Standard error | Exit code |
| --- | --- | --- |
| Complete | Nothing | 0 |
| Cancelled | Nothing | 130 |
| `internal` | `{ "kind", "message" }` | 5 |

A call failure before the subscription starts has the exit code of the table in [Outcomes](#outcomes), and goes to standard error. An interrupt is always the end Cancelled, also before the first occurrence and before the subscription starts: nothing goes to standard error.

## Output views

A capability with [views](../catalog.md#output-views) accepts `--view NAME` or `--json` on its command, its aliases and `callCapability`. The same rules apply to a forwarded call. Select from the complete validated value of one call. Do not call the handler again or test whether the output is a terminal to select a view.

Declaring `views` reserves `--view` and `--json` for output selection on that capability, even without `preferredViews`. These flags take precedence over input flags with the same names. Commands without views keep their existing flag rules.

The catalog permits top-level input properties named `view` and `json`. To pass them to a capability with views, give `callCapability` a JSON object. For example, if `report.show` accepts both properties, `callCapability report.show '{"view":"compact","json":false}' --json` passes both values to the handler and writes the complete result as JSON.

1. With `--json`, write the whole value as JSON, even for a document output.
2. With `--view NAME`, use only that view. Reject an unknown name, a missing name, repeated `--view` or the two flags together. If the selected path is absent, reject the selection. Each rejection is `invalid-input` (exit 3) with nothing on standard output.
3. With neither flag, try the target’s `preferredViews` for this capability in order. Use the first path present in the value. An empty string, `false`, zero and JSON `null` are present. If every path is absent, write the whole value as JSON.
4. With no preference and neither flag, use the ordinary [outcome rules](#outcomes). These rules also apply to commands without views.

For `application/json`, write the selected value as JSON. For a text view, write the exact string to standard output. Preserve all line feeds and add none. An empty string writes zero bytes. A successful selection keeps the exit code of the call. A negative verdict exits with code 1. Other values exit with code 0.

With `--view` or automatic selection from a preference list, write a declared failure as JSON to standard error and exit with code 1. Leave standard output empty. Call failures keep their usual stream and exit code. With `--json`, failures follow the ordinary rules.

## Outcomes

Outside [output views](#output-views), the output is JSON, except the value of a [document output](#documents). A result goes to standard output. A call failure goes to standard error as `{ "kind", "message" }`.

A core MAY also write a form of the output for a person. That form, and the way to choose it, are a concern of the core. The flags that choose the form are flags that the application adds. When standard output is not a terminal, the output MUST be JSON, unless the user asks for another form or the result is the value of a document output. The exit code and the stream of each outcome are the same in each form.

When standard output is not a terminal, the program SHOULD write a result, a failure and the output of `listCatalog` in the JSON form each as one line of JSON. The result of a [document output](#documents) is the exception: the program writes it as it is. On a terminal, the layout of the JSON is a concern of the core.

When a capability with no output schema in the catalog of the program ends with a value, the program MUST write nothing to standard output, in each form. The output schema decides, not the value: in the JSON form, a capability with an output schema writes each value that it returns, also the value `null`. A failure and a call failure of each capability go to their streams as the table tells.

| Outcome | Standard output | Exit code |
| --- | --- | --- |
| Value | The value, the string as it is for a [document output](#documents), or nothing for a capability with no output schema | 1 for a [negative verdict](../invocation.md#verdicts), otherwise 0 |
| Failure | The failure | 1 |
| `unknown-capability`, or an unknown command | Nothing | 2 |
| `invalid-input`, or a flag that is not valid | Nothing | 3 |
| `unavailable` | Nothing | 4 |
| `internal` | Nothing | 5 |
| `unauthenticated` | Nothing | 6 |
| `forbidden` | Nothing | 7 |
| `rate-limited` | Nothing | 8 |
| `cancelled` | Nothing | 130 |

The exit code for a verdict applies to the full command, each alias and `callCapability`. Each form MUST write the report to standard output. If a command combines pages, a negative verdict on any page gives exit code 1 when all pages are values.

### Documents

A **document output** is an output schema whose values are documents: texts that a program writes to standard output as they are, such as a report, a patch or a configuration file. The output schema of a capability is a document output when these two rules are true:

- **String.** The output schema, or the type that its `$ref` refers to, has `type: "string"`. Each `type` that the two have is `"string"`.
- **Media type.** The output schema, or the type that its `$ref` refers to, has `contentMediaType`. Its value is a string: the media type of the documents, for example `text/plain`. If the two have `contentMediaType`, the one of the output schema applies.

The rules read only `type`, `contentMediaType` and `$ref`. Thus a `type` that is a list, such as `["string", "null"]`, is not a document output. The other members of the schema, such as `anyOf`, change nothing. A string output schema with no `contentMediaType` is not a document output: its value goes out as JSON in the JSON form. `contentMediaType` on a schema that is not a string changes nothing, as in JSON Schema, and `acid-cat check` accepts it.

When a capability with a document output ends with a value, the program MUST write the string to standard output as it is, in each form: with no quotes, no escapes and no line feed after it. An empty string writes nothing. The program decodes nothing: if the output schema has `contentEncoding`, such as `base64`, the program writes the encoded string. A format of the human form does not apply to the value. A failure and a call failure go to their streams as the table tells.

The catalog of the program decides, not the value. The command of the capability, its aliases and `callCapability` write the string as it is, also when the program [forwards](#server) the capability. `listCatalog` gives `mediaType` for the capability, so an agent knows before the call that the output is not JSON. The payload of an event is an object, so a payload schema is never a document output. The other surfaces do not change: through MCP, HTTP and the language surfaces, the value is the JSON string.

### Pages

A **page output** is the output of a capability that gives a collection in pages, with the [pagination convention](../extensions/pagination.md). The command line follows the cursors itself, and writes one value with every item. Thus a script or an agent does not write a loop over `--cursor`. A capability has a page output when these two rules are true:

- **Cursor.** The input schema has a top-level property `cursor`, and the property schema has `type: "string"`.
- **Page.** The output schema has a `properties` member with the properties `items` and `nextCursor`, and the schema of `items` has `type: "array"`.

If the input schema or the output schema has a `$ref`, use the type that it refers to. If a property schema is a `$ref`, use the type that it refers to.

The **limit** of a page output is the top-level property `limit` of the input schema, when its property schema has `type: "integer"`. The **maximum** of the limit is its `maximum`, when that is an integer of 1 or more.

The command of a capability with a page output, its aliases and `callCapability` make these calls:

1. The program calls the capability with the input of the command line, with one change: the value of `limit` in this input is the **total**, the number of items to write, and not the size of a page. Each call gives `limit` the number of items that the total still needs, or the maximum if that is less. With no total, each call gives `limit` the maximum, or no `limit` when the limit has no maximum. When the input of the command line has a `limit` that is not a number, or the capability has no limit, each call keeps the `limit` of the input.
2. When the value of a call has a string `nextCursor`, and the items so far are fewer than the total, the program calls the capability again with the same input and the `cursor` of that `nextCursor`.
3. When the value of a call has no string `nextCursor`, or the items so far reach the total, the program writes one value: the value of the last call, with `items` replaced by the items of every call, in order.

The first call always occurs: `--limit 0` gives the provider the limit 0, and the provider validates it. Each call asks for the items that the total still needs, so the last call ends at the total. With a total that ends the calls before the last page, the value keeps the `nextCursor` of the last call: it tells that the value is only part of the collection, and how to get the rest. `--cursor` gives the cursor of the first call, so the value has every item after that cursor.

A failure or a call failure of any call is the outcome of the command, as [Outcomes](#outcomes) tells: the program writes no item. An interrupt cancels the call in progress, as **Cancellation** in [Commands](#commands) tells. A forwarded capability makes one forwarded call for each page. The other surfaces do not change: through MCP, HTTP, WebMCP and the language surfaces, each call gives one page.

### Filters

A **filter flag** is the flag of the top-level input property `where` of the [filters convention](../extensions/filters.md). The command line reads its values as filters. Thus `aircon readings --where mode=cool,dry --where fan!=auto` gives the input `{ "where": [{ "field": "mode", "op": "=", "values": ["cool", "dry"] }, { "field": "fan", "op": "!=", "values": ["auto"] }] }`. A property `where` gives a filter flag when these rules are true. If a schema is a `$ref`, use the type that it refers to.

- **Array.** The property schema has `type: "array"`, and its `items` schema has `anyOf` or `oneOf`: a list of **filter schemas**.
- **Field.** The `properties` of each filter schema has `field`, with a `const` that is a string, or an `enum` with one string. This string is the name of the field.
- **Values.** The `properties` of each filter schema has `values`, with `type: "array"` and an `items` schema: the **field schema**.

The **filter fields** of the flag are the fields whose field schema is a [filterable scalar](../extensions/filters.md), in the order of the filter schemas. The command line reads no other field.

A filter flag is a repeated flag. If it occurs exactly once, and its value is JSON text of an array, the array is that value, as for each repeated flag. If not, each occurrence gives one filter, in the order of the flags. The program reads the value of each occurrence in this order:

1. The **operator** is the first run of the characters `!`, `<`, `=`, `>` and `~` in the value. The text before it is the field, and the text after it is the list of values.
2. The operator MUST be `=` or `!=`. It gives `op`.
3. The field MUST be a filter field. It gives `field`.
4. The list of values MUST NOT be empty. Each `,` separates two values. Read each value with the scalar type or string `enum` of the field schema (ignoring `null`): for `integer` or `number`, a value is the number that its text gives; for `boolean`, the text `true` or `false` gives `true` or `false`; each other value is its text. The values give `values`, in their order.
5. The field schema MUST accept each value. Each keyword of the field schema applies, such as `type`, `enum`, `minimum`, `maximum`, `pattern` and `maxLength`.

For example, `--where n=3,5` gives `{ "field": "n", "op": "=", "values": [3, 5] }`. A value cannot contain a `,`, and `--where field=null` gives the text `"null"`, not JSON `null`. Give such values as JSON text of the array, or with `callCapability`.

If a value of a filter flag breaks a rule, the input is not valid: the program writes the error to standard error and does not call the capability, and the exit code is 3, as [Outcomes](#outcomes) tells. The error names the field, and the operator or the value that is not valid. For a value that the field schema does not accept, the error also gives the field schema. For example, `--where n>=3`, `--where color=red`, `--where parity=`, `--where parity=blue` and `--where n=200` for a field schema `{ "maximum": 100, "type": "integer" }` are each not valid.

The **filter list** of a command has the line `Filters (--where <field>=<value>,... or <field>!=<value>,...):`, then one line for each filter field: two spaces, the name of the field, `=`, and `<value>`. `<value>` comes from the scalar type or string `enum` of the field schema (ignoring `null`): `<a|b>` for an `enum` of strings (with the non-null strings in the order of the `enum`), `<true|false>` for a `boolean`, and `<integer>`, `<number>` or `<string>` for the other types. For example, the help of `aircon readings` ends with:

```
Filters (--where <field>=<value>,... or <field>!=<value>,...):
  alerts=<filter|frost>
  at=<string>
  celsius=<number>
  fan=<auto|low|medium|high>
  mode=<cool|heat|dry|fan|auto>
  note=<string>
```

A capability with a [page output](#pages) gives the same `where` to each call.

### Attachments

An **attachment input** is a top-level property of an input schema (or the items of a repeated array property) whose schema, after resolving `$ref`, has `type: "string"`, `format: "acidcat-attachment"`, and no `enum`.

- **Usage.** An attachment input shows `<file>` in `usage` (`--name <file>`, `[--name <file>]`, or `--name <file>...` for a repeated array). In a positional argument, it shows `<name>` or `[<name>]`, as for other strings.
- **File binding.** For a capability command or alias (not `callCapability <id> '<json>'`, which passes JSON text directly), each value of an attachment flag binds binary data into an attachment handle before the capability runs:
  - If the value is `-`, the program reads raw binary bytes from standard input (no UTF-8 requirement) and registers an attachment with `name: "stdin"` and `mediaType: "application/octet-stream"`. At most one value in a call can read standard input, counting both [standard input](#standard-input) values and attachment `-` values together.
  - Otherwise, the value is a file path. The program checks that the path is a readable regular file and streams its bytes into an attachment with `name` equal to the file's base name and `mediaType` inferred from the file extension (or `"application/octet-stream"` when unknown). If the file cannot be opened or is not a regular file, the program writes an error to standard error, writes nothing to standard output, does not call the capability, and exits with code 3.
- **Order.** The program checks the command, flags, required flags, non-attachment flag values, and the single-`-` rule before opening any file or reading standard input.
- **Forwarding.** When the command line forwards the capability to an HTTP server whose provider supports attachments, it streams each attachment to `POST {base}/attachments` on that server and passes the returned handle in the forwarded capability call.
- **Lifetime.** Unretained attachments registered for the command are released when the session closes after the call ends.

## Server

The command line can run some capabilities and events in its own process, and [forward](../invocation.md#forwarding) the others to the application on a server. For the capabilities and events that it forwards, the command line is a client of the [HTTP surface](http.md) of the server, at a base URL that the deployment gives.

- The commands, the flags and the usage come from the catalog of the target in the program, as in [Commands](#commands). The program does not read the catalog of the server at run time.
- A forwarded call is `POST {base}/capabilities/{id}`. `listCatalog` gets the availability of each forwarded capability from `GET {base}/capabilities`. A forwarded capability that the server does not list is unavailable.
- `watchEvent` of a forwarded event is `POST {base}/events/{id}`, with the cursor in `Last-Event-ID` and `maxAgeMs` in the query. Each `next` message is one occurrence on standard output. `complete` is the end with exit code 0, and `error` is the end with its call failure.
- The program writes the outcomes of the server as [Outcomes](#outcomes) tells. A call failure from the server has its kind.
- If the server does not answer, the call failure is `unavailable`. If the server gives an answer that the HTTP surface does not give, the call failure is `internal`.
- An interrupt (`SIGINT`) closes the request. The server then cancels the call or the subscription.
- The deployment MAY add headers to each request, for example a token in `Authorization`. The program MUST NOT write these headers to standard output or standard error.
- Each capability and event that the command line forwards MUST be in the target that the server serves.

## Design notes

*This section is not normative.*

Different exit codes let a script or an agent know if "the capability said no" or "the call did not run", without reading text.

One line of JSON for each occurrence lets a script read occurrences one at a time, for example with `jq`, while the subscription continues.

One line of JSON for a result, a failure and the output of `listCatalog` gives an agent or a script less text to read. JSON with an indent is easier for a person to read on a terminal.

A document output lets a command write a file to standard output, such as `acid-cat format catalog.json > formatted.json`, with the exact bytes of the file. The output schema in the catalog decides, and not the value or the code of the program. Thus `listCatalog` tells agents which commands write a document, each core writes the same bytes, and a value never changes the form of the output. `contentMediaType` is the keyword of JSON Schema that tells that a string holds a document of a media type. It is an annotation: it does not change which values are valid. Thus a capability that adds it keeps its values, and each other surface keeps the JSON string. A string output with no `contentMediaType` stays JSON, so a script that reads a string value as JSON keeps working.

A page output gives a script or an agent the whole collection in one value, as a page-by-page client gets it with a loop. The rule reads the catalog, so `limit` and `cursor` keep their meaning on the other surfaces, and each core follows the same cursors. `--limit` caps the total, because a person on a command line asks for a number of items, not for a size of page. The program asks the provider for the maximum page size, so it makes the fewest calls.

The value `-` reads standard input in many command lines, such as `cat -` and `tar -f -`. It adds no flag, so it never takes the name of a flag of an application. Text that is `-` is never valid JSON, so a flag that takes JSON text can take `-` with no change to a command line that works. A plain string can be `-`, for example a path, so a string reads standard input only when its schema says that it carries a document: `contentMediaType` is the same test as for a [document output](#documents), and the author of the catalog chooses it. Thus `aircon report | review submit --text -` gives the capability the same text that the first program wrote. One value at most reads standard input, because a program cannot tell where one value ends and the next begins.

The name of a generic command has an uppercase letter, such as `listCatalog`, because a word of an id or of an alias has none. Thus a catalog can use each word, such as `list` or `watch`, for its own commands and aliases, and a new generic command never breaks a program that works. The name tells what the command does, because a person finds it in `--help` between the commands of the program. `options.cli.generic` gives a program for people its own words, or none, because the author of the catalog knows who uses the program. The setting is in the catalog, and not only in the code of the program. Thus `acid-cat check` tests it, and an agent with the catalog knows the names. A removed command never hides an id: the check gives an error that names the id with no other command.

A default alias gives a program one main operation, such as `build`, with no command word.

A prefix default gives a shared prefix one main operation: with the capabilities `inbox.adopt`, `inbox.reject` and `inbox.list`, the alias `inbox` of `inbox.list` makes `inbox` alone list the entries, and `inbox adopt` stays the command of `inbox.adopt`. Thus the ids need no extra first word, such as `sync` in `sync.inbox.adopt`, to keep the first word free for an alias. A word after a prefix default that names no command is an unknown command, and not the input of the alias. Thus a mistyped command, such as `inbox adpot`, stops with exit code 2.

A group gives a short path to a few related operations, such as `inbox adopt` and `inbox reject`, with no namespace word before them. Its one-word alias, such as `inbox`, is the main operation of the group. A command alias has two words at most, so the first two arguments always tell which alias runs. If the one-word alias takes positional arguments, a mistyped name can be a value. Otherwise an unknown word has exit code 2.

An alias is in the catalog, and not only in the code of the program. Thus `acid-cat check` tests it, `listCatalog` gives it to agents, and each core serves the same aliases. A flag alias, such as `--on`, gives a command line the form of a switch, which the commands of the capabilities cannot have, because each id has two or more segments.

Positional arguments let a command take its main values with no flag names, as `check <catalog>...` or `show ABC-12` do. The catalog declares them, and not the code of the program. Thus `acid-cat check` tests them, `listCatalog` gives their usage to agents, and each core reads them the same way. A property of a positional argument stays a flag, so a script can give each value with its name, and a value that starts with `-` has a form. An argument that starts with `-` and has more than one character is never a positional value, so a mistyped flag stops with an error and does not become a value. A flag that takes a value takes the next argument, also when it starts with `-`, as in most command lines. Thus `--count -5` and `--key --cursor` have one reading, with or without positional arguments. A word after a prefix default is a command, so a prefix default takes no positional arguments: a mistyped command, such as `inbox adpot`, stops with exit code 2 and does not run the alias with the value `adpot`. For the same reason, the default alias takes no positional arguments: with them, each mistyped command would be a value of the default alias.

A filter flag gives a query of a collection the form of a command line: `--where mode=cool,dry` is shorter than the JSON of the filter, and the help tells which fields a filter can use. The command line checks the form of each filter, so a mistyped field or operator stops with exit code 3 before the call. The catalog decides the filters, so each surface serves the same `where`, and an agent through MCP gives the same filters as JSON.

A repeated flag is easier to type than JSON text, and it needs fewer quotes in a shell. A repeated flag also takes JSON text of the whole array. Thus a script can give JSON text to each array flag, with simple items or not.

The two forms have one conflict. A flag that occurs once with the value `["a"]` gives the array `["a"]`, not an array with the one string `["a"]`. To give an array of strings whose only item is JSON text of an array, use `callCapability`, or give the item as JSON text: `--tags '["[\"a\"]"]'`.
