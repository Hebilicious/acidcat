// The checks of the aliases of a target, in options.cli of the target (spec/surfaces/cli.md#aliases), and the reading of
// the positional arguments of an alias.
// A name, an id or a property is a list of characters. A problem has the key of its template in ALIAS_MESSAGES, and
// the parts that fill the template, except {where}: the generator writes "target <name>".
module cliAliases {
  import cliOutput.* from "./cli-output"
  export cliOutput.*

  type Member = Absent | Null | NotText | Id(Text)

  type FixedInput = NoFixedInput | FixedNotObject | FixedKeys(List[Text])

  type ArgumentsMember = NoArguments | ArgumentsNotList | ArgumentNames(List[Text])

  type AliasValue =
    | NotObject
    | AliasObject({ capability: Member, event: Member, input: FixedInput, arguments: ArgumentsMember, others: List[Text] })

  // The value of a property as a flag (spec/surfaces/cli.md#commands): one simple value, a switch, a repeated flag, or
  // JSON text.
  type PropertyKind = SimpleValue | SwitchValue | RepeatedValue | JsonText

  type Property = { name: Text, kind: PropertyKind, required: bool }

  type Schema = NoSchema | NoProperties | Properties(List[Property])

  type Entry = { id: Text, inTarget: bool, input: Schema }

  type DefaultSetting = NoDefault | DefaultNotText | DefaultName(Text)

  type AliasSet = AliasesAbsent | AliasesNotObject | AliasMembers(List[(Text, AliasValue)])

  type Settings = NoSettings | SettingsNotObject | SettingsObject({ aliases: AliasSet, default: DefaultSetting })

  type Declared = { cliSurface: bool, settings: Settings }

  type AliasProblem = { key: str, parts: List[(str, Text)] }

  type AliasKind = CapabilityAlias | EventAlias

  type Alias = { name: Text, kind: AliasKind, id: Text, input: FixedInput, arguments: List[Text] }

  type Fallback = NoDefaultAlias | DefaultAlias(Text)

  type Result = { problems: List[AliasProblem], aliases: List[Alias], default: Fallback }

  pure def isWord(word: Text): bool =
    word.length() > 0 and LOWER_LETTERS.contains(word[0]) and word.indices().forall(i =>
      LOWER_LETTERS.contains(word[i]) or DIGITS.contains(word[i]) or (word[i] == "-" and i + 1 < word.length() and word[i + 1] != "-"))

  pure def withoutDashes(name: Text): Text = name.slice(2, name.length())

  pure def wordsOf(name: Text): List[Text] =
    name.foldl([[]], (words, c) =>
      if (c == " ") words.append([]) else words.replaceAt(words.length() - 1, words[words.length() - 1].append(c)))

  pure def isAliasName(name: Text): bool =
    if (startsWithDoubleDash(name)) isWord(withoutDashes(name))
    else wordsOf(name).length() <= 2 and wordsOf(name).foldl(true, (valid, word) => valid and isWord(word))

  pure def leadingWord(name: Text): Text = if (startsWithDoubleDash(name)) name else wordsOf(name)[0]

  pure def isTwoWords(name: Text): bool = not(startsWithDoubleDash(name)) and wordsOf(name).length() == 2

  pure def pathOf(id: Text): Text = id.foldl([], (path, c) => path.append(if (c == ".") " " else c))

  pure def startsWithXDash(name: Text): bool = name.length() >= 2 and name[0] == "x" and name[1] == "-"

  pure def isReserved(name: Text): bool =
    if (startsWithDoubleDash(name)) PROGRAM_FLAGS.includes(name) else CLI_GENERIC_COMMANDS.includes(name)

  pure def entryOf(entries: List[Entry], id: Text): List[Entry] = entries.select(entry => entry.inTarget and entry.id == id)

  pure def propertiesOf(schema: Schema): List[Property] = match schema {
    | Properties(properties) => properties
    | _ => []
  }

  pure def namesOf(properties: List[Property]): List[Text] = properties.foldl([], (names, property) => names.append(property.name))

  pure def problem(key: str, name: Text, parts: List[(str, Text)]): AliasProblem = { key: key, parts: [("name", name)].concat(parts) }

  pure val A_CAPABILITY: Text = ["a capability"]
  pure val AN_EVENT: Text = ["an event"]
  pure val MEMBER_SEPARATOR: Text = [", "]

  type Checked = Rejected(AliasProblem) | Accepted(Alias)

  // A path that continues the words of a name is under it: the name is then a shared prefix.
  pure def isSharedPrefix(name: Text, paths: List[Text]): bool =
    paths.foldl(false, (found, path) => found or (path.length() > name.length() and path.slice(0, name.length()) == name and path[name.length()] == " "))

  pure def fixedKeysOf(input: FixedInput): List[Text] = match input {
    | FixedKeys(names) => names
    | _ => []
  }

  // The first problem of the arguments of an alias in the order of the arguments, or none. For each argument, in this
  // order: not a property, in the fixed input, a second time, a switch or JSON text, repeated before the last
  // argument, optional before a required argument.
  pure def argumentProblems(name: Text, id: Text, fixed: List[Text], arguments: List[Text], properties: List[Property]): List[AliasProblem] =
    arguments.foldl({ found: [], index: 0 }, (state, argument) => {
      val index = state.index
      val property = properties.select(each => each.name == argument)
      val later = properties.select(each => each.required and arguments.slice(index + 1, arguments.length()).includes(each.name))
      val parts = [("argument", argument)]
      val found =
        if (state.found != []) state.found
        else if (property == []) [problem("argumentNotAProperty", name, parts.append(("id", id)))]
        else if (fixed.includes(argument)) [problem("argumentFixed", name, parts)]
        else if (arguments.slice(0, index).includes(argument)) [problem("argumentTwice", name, parts)]
        else if (property[0].kind == SwitchValue or property[0].kind == JsonText) [problem("argumentKind", name, parts)]
        else if (property[0].kind == RepeatedValue and index + 1 < arguments.length()) [problem("repeatedNotLast", name, parts)]
        else if (not(property[0].required) and later != []) [problem("optionalBeforeRequired", name, parts)]
        else []
      { found: found, index: index + 1 }
    }).found

  pure def argumentsProblems(name: Text, id: Text, fixed: List[Text], arguments: ArgumentsMember, schema: Schema, paths: List[Text]): List[AliasProblem] =
    match arguments {
      | NoArguments => []
      | ArgumentsNotList => [problem("argumentsNotList", name, [])]
      | ArgumentNames(names) =>
        if (names == []) []
        else if (startsWithDoubleDash(name)) [problem("flagAliasArguments", name, [])]
        else if (isSharedPrefix(name, paths)) [problem("prefixDefaultArguments", name, [])]
        else match schema {
          | Properties(properties) => argumentProblems(name, id, fixed, names, properties)
          | _ => [problem("argumentsNoProperties", name, [("id", id)])]
        }
    }

  pure def argumentNames(arguments: ArgumentsMember): List[Text] = match arguments {
    | ArgumentNames(names) => names
    | _ => []
  }

  pure def checkAlias(capabilities: List[Entry], events: List[Entry], name: Text, value: AliasValue): Checked = {
    val paths = capabilities.select(entry => entry.inTarget).foldl([], (found, entry) => found.append(pathOf(entry.id)))
    val leading = leadingWord(name)
    if (not(isAliasName(name))) Rejected(problem("badName", name, []))
    else if (isReserved(leading)) Rejected(problem(if (isTwoWords(name)) "reservedFirstWord" else "reservedName", name, []))
    else if (paths.includes(name)) Rejected(problem("commandPath", name, []))
    else match value {
      | NotObject => Rejected(problem("badTarget", name, []))
      | AliasObject(alias) => {
        val chosen = match alias.capability { | Absent => alias.event | Null => alias.event | _ => alias.capability }
        val chosenId = match chosen { | Id(id) => [id] | _ => [] }
        if (chosenId == [] or (alias.capability != Absent and alias.event != Absent)) Rejected(problem("badTarget", name, []))
        else {
          val id = chosenId[0]
          val unknown = alias.others.select(other => not(startsWithXDash(other)))
          val kind = if (alias.event != Absent) EventAlias else CapabilityAlias
          val found = entryOf(if (kind == EventAlias) events else capabilities, id)
          if (unknown != []) Rejected(problem("unknownMember", name, [("members", joinedWith(unknown, MEMBER_SEPARATOR))]))
          else if (found == []) Rejected(problem("notInTarget", name, [("id", id), ("kind", if (kind == EventAlias) AN_EVENT else A_CAPABILITY)]))
          else {
            val schema = found[0].input
            val fixedProblems = match alias.input {
              | NoFixedInput => []
              | FixedNotObject => [problem("inputNotObject", name, [])]
              | FixedKeys(fixedKeys) => match schema {
                | Properties(properties) => {
                  val extra = fixedKeys.select(key => not(namesOf(properties).includes(key)))
                  if (extra != []) [problem("notAProperty", name, [("members", joinedWith(extra, MEMBER_SEPARATOR)), ("id", id)])] else []
                }
                | _ => [problem("noProperties", name, [("id", id)])]
              }
            }
            val problems = fixedProblems.concat(argumentsProblems(name, id, fixedKeysOf(alias.input), alias.arguments, schema, paths))
            if (problems != []) Rejected(problems[0])
            else Accepted({ name: name, kind: kind, id: id, input: alias.input, arguments: argumentNames(alias.arguments) })
          }
        }
      }
    }
  }

  pure def flagsOf(capabilities: List[Entry], events: List[Entry], alias: Alias): List[Text] = {
    val fixed = fixedKeysOf(alias.input)
    val entries = entryOf(if (alias.kind == EventAlias) events else capabilities, alias.id)
    val properties = entries.foldl([], (found, entry) => found.concat(namesOf(propertiesOf(entry.input)))).select(property => not(fixed.includes(property)))
    properties.concat(if (alias.kind == EventAlias) RESUME_FLAGS.foldl([], (words, flag) => words.append(withoutDashes(flag))) else [])
  }

  // A one-word alias with arguments whose group has two-word aliases: a mistyped second word would be a value.
  pure def groupProblems(aliases: List[Alias]): List[AliasProblem] =
    aliases.select(alias => alias.arguments != [] and not(startsWithDoubleDash(alias.name)) and not(isTwoWords(alias.name)) and
      aliases.foldl(false, (found, other) => found or (isTwoWords(other.name) and leadingWord(other.name) == alias.name))
    ).foldl([], (problems, alias) => problems.append(problem("groupArguments", alias.name, [])))

  pure def defaultProblems(capabilities: List[Entry], events: List[Entry], aliases: List[Alias], fallback: Alias): List[AliasProblem] = {
    val flags = flagsOf(capabilities, events, fallback)
    val positional = if (fallback.arguments == []) [] else [problem("defaultArguments", fallback.name, [])]
    val reserved = PROGRAM_FLAGS.select(flag => flags.includes(withoutDashes(flag))).foldl([], (problems, flag) =>
      problems.append({ key: "defaultHasReservedFlag", parts: [("name", fallback.name), ("flag", flag)] }))
    val shadowed = aliases.select(alias => startsWithDoubleDash(alias.name) and flags.includes(withoutDashes(alias.name))).foldl([], (problems, alias) =>
      problems.append({ key: "flagOfDefault", parts: [("name", alias.name), ("default", fallback.name)] }))
    positional.concat(reserved).concat(shadowed)
  }

  pure val NO_RESULT: Result = { problems: [], aliases: [], default: NoDefaultAlias }

  pure def aliasesOf(capabilities: List[Entry], events: List[Entry], declared: Declared): Result = match declared.settings {
    | NoSettings => NO_RESULT
    | SettingsNotObject => { ...NO_RESULT, problems: [{ key: "settingsNotObject", parts: [] }] }
    | SettingsObject(settings) => {
      val surface = if (declared.cliSurface) [] else [{ key: "noCliSurface", parts: [] }]
      val members = match settings.aliases { | AliasMembers(members) => [members] | AliasesAbsent => [[]] | AliasesNotObject => [] }
      if (members == []) { ...NO_RESULT, problems: surface.append({ key: "aliasesNotObject", parts: [] }) }
      else {
        val sorted = inCodePointOrder(members[0], member => member._1)
        val names = sorted.foldl([], (found, member) => found.append(member._1))
        val checked = sorted.foldl({ problems: surface, aliases: [] }, (state, member) => match checkAlias(capabilities, events, member._1, member._2) {
          | Rejected(found) => { ...state, problems: state.problems.append(found) }
          | Accepted(alias) => { ...state, aliases: state.aliases.append(alias) }
        })
        val done = { problems: checked.problems.concat(groupProblems(checked.aliases)), aliases: checked.aliases, default: NoDefaultAlias }
        val badDefault = { ...done, problems: done.problems.append({ key: "badDefault", parts: [] }) }
        match settings.default {
          | NoDefault => done
          | DefaultNotText => badDefault
          | DefaultName(named) =>
            if (startsWithDoubleDash(named) or not(names.includes(named))) badDefault
            else {
              val fallback = checked.aliases.select(alias => alias.name == named)
              if (fallback == []) done
              else {
                ...done,
                problems: done.problems.concat(defaultProblems(capabilities, events, checked.aliases, fallback[0])),
                default: DefaultAlias(named),
              }
            }
        }
      }
    }
  }

  // The positional arguments of an alias, in the order of `arguments` (spec/surfaces/cli.md#aliases). Only the last one
  // can be repeated.
  type Position = { name: Text, repeated: bool }

  // The arguments after the name of an alias with each positional value in the flag form `--name=value`, or the first
  // positional value that has no position.
  type ArgumentsRead = Read(List[Text]) | Unexpected(Text)

  type Role = FlagRole | FlagValueRole | PositionalRole

  pure def startsWithDash(text: Text): bool = text.length() > 0 and text[0] == "-"

  pure def hasEquals(text: Text): bool = text.indices().exists(i => text[i] == "=")

  pure def flagNameOf(flag: Text): Text =
    withoutDashes(flag).foldl({ name: [], done: false }, (state, c) =>
      if (state.done or c == "=") { ...state, done: true } else { ...state, name: state.name.append(c) }).name

  // An argument that starts with `-` is a flag. A flag in `valueFlags` with no `=` takes the next argument as its value.
  // Each other argument is a positional value.
  pure def rolesOf(valueFlags: List[Text], args: List[Text]): List[Role] =
    args.foldl({ roles: [], pending: false }, (state, arg) =>
      if (state.pending) { roles: state.roles.append(FlagValueRole), pending: false }
      else if (startsWithDash(arg)) { roles: state.roles.append(FlagRole), pending: not(hasEquals(arg)) and valueFlags.includes(arg) }
      else { roles: state.roles.append(PositionalRole), pending: false }
    ).roles

  // The positional values fill, in order, the positions whose properties are not given as flags. The last position
  // takes each remaining value when it is repeated.
  pure def readArguments(positions: List[Position], valueFlags: List[Text], args: List[Text]): ArgumentsRead = {
    val roles = rolesOf(valueFlags, args)
    val given = range(0, args.length()).foldl([], (names, index) =>
      if (roles[index] == FlagRole and startsWithDoubleDash(args[index])) names.append(flagNameOf(args[index])) else names)
    val open = positions.select(position => not(given.includes(position.name)))
    val read = range(0, args.length()).foldl({ args: [], next: 0, unexpected: [] }, (state, index) => {
      val arg = args[index]
      if (state.unexpected != []) state
      else if (roles[index] != PositionalRole) { ...state, args: state.args.append(arg) }
      else if (state.next >= open.length()) { ...state, unexpected: [arg] }
      else {
        ...state,
        args: state.args.append(["-", "-"].concat(open[state.next].name).append("=").concat(arg)),
        next: if (open[state.next].repeated) state.next else state.next + 1,
      }
    })
    if (read.unexpected != []) Unexpected(read.unexpected[0]) else Read(read.args)
  }

  pure val READ: Text = ["p", "r", "o", "b", "e", ".", "r", "e", "a", "d"]
  pure val PATH: Text = ["p", "a", "t", "h"]
  pure val HELP: Text = ["h", "e", "l", "p"]
  pure def optionalText(name: Text): Property = { name: name, kind: SimpleValue, required: false }
  pure val TEST_CAPABILITIES: List[Entry] = [{ id: READ, inTarget: true, input: Properties([optionalText(PATH), optionalText(HELP)]) }]

  pure def capabilityAlias(id: Text, input: FixedInput): AliasValue =
    AliasObject({ capability: Id(id), event: Absent, input: input, arguments: NoArguments, others: [] })

  pure def withArguments(id: Text, names: List[Text]): AliasValue =
    AliasObject({ capability: Id(id), event: Absent, input: NoFixedInput, arguments: ArgumentNames(names), others: [] })

  run aliasNamesTest = all {
    assert(isAliasName(["s", "t", "a", "t", "u", "s"])),
    assert(isAliasName(["-", "-", "o", "n", "-", "2"])),
    assert(not(isAliasName(["-", "-"]))),
    assert(not(isAliasName(["a", "-", "-", "b"]))),
    assert(not(isAliasName(["a", "-"]))),
    assert(not(isAliasName(["B"]))),
    assert(not(isAliasName(["-", "x"]))),
    assert(isAliasName(["i", "n", " ", "a", "d", "o", "p", "t"])),
    assert(not(isAliasName(["a", " ", "b", " ", "c"]))),
    assert(not(isAliasName(["a", " ", " ", "b"]))),
    assert(not(isAliasName([" ", "a"]))),
    assert(not(isAliasName(["a", " "]))),
    assert(not(isAliasName(["-", "-", "a", " ", "b"]))),
    assert(leadingWord(["i", "n", " ", "a"]) == ["i", "n"]),
    assert(pathOf(READ) == ["p", "r", "o", "b", "e", " ", "r", "e", "a", "d"]),
  }

  pure def declaredWith(aliases: List[(Text, AliasValue)], fallback: DefaultSetting): Declared =
    { cliSurface: true, settings: SettingsObject({ aliases: AliasMembers(aliases), default: fallback }) }

  run aliasesTest = {
    val status = ["s", "t", "a", "t", "u", "s"]
    all {
      assert(aliasesOf(TEST_CAPABILITIES, [], { cliSurface: true, settings: NoSettings }) == NO_RESULT),
      assert(aliasesOf(TEST_CAPABILITIES, [], declaredWith([(status, capabilityAlias(READ, NoFixedInput))], DefaultName(status))) == {
        problems: [{ key: "defaultHasReservedFlag", parts: [("name", status), ("flag", ["-", "-", "h", "e", "l", "p"])] }],
        aliases: [{ name: status, kind: CapabilityAlias, id: READ, input: NoFixedInput, arguments: [] }],
        default: DefaultAlias(status),
      }),
      assert(aliasesOf(TEST_CAPABILITIES, [], declaredWith([(status, capabilityAlias(READ, FixedKeys([HELP])))], DefaultName(status))).problems == []),
      assert(aliasesOf(TEST_CAPABILITIES, [], declaredWith([(["p", "r", "o", "b", "e"], capabilityAlias(READ, NoFixedInput))], NoDefault)).problems == []),
      assert(aliasesOf(TEST_CAPABILITIES, [], declaredWith([(pathOf(READ), capabilityAlias(READ, NoFixedInput))], NoDefault)).problems ==
        [problem("commandPath", pathOf(READ), [])]),
      assert(aliasesOf(TEST_CAPABILITIES, [], declaredWith([], DefaultName(status))).problems == [{ key: "badDefault", parts: [] }]),
      assert(aliasesOf(TEST_CAPABILITIES, [], declaredWith([(["p", "r", "o", "b", "e", " ", "x"], capabilityAlias(READ, NoFixedInput))], NoDefault)).problems == []),
      assert(aliasesOf(TEST_CAPABILITIES, [], declaredWith([(["l", "i", "s", "t", " ", "x"], capabilityAlias(READ, NoFixedInput))], NoDefault)).problems ==
        [problem("reservedFirstWord", ["l", "i", "s", "t", " ", "x"], [])]),
      assert(aliasesOf(TEST_CAPABILITIES, [], declaredWith([
        (["s", " ", "x"], capabilityAlias(READ, FixedKeys([HELP]))),
        (["s"], capabilityAlias(READ, FixedKeys([HELP]))),
      ], DefaultName(["s", " ", "x"]))) == {
        problems: [],
        aliases: [
          { name: ["s"], kind: CapabilityAlias, id: READ, input: FixedKeys([HELP]), arguments: [] },
          { name: ["s", " ", "x"], kind: CapabilityAlias, id: READ, input: FixedKeys([HELP]), arguments: [] },
        ],
        default: DefaultAlias(["s", " ", "x"]),
      }),
    }
  }

  run argumentsTest = {
    val show = ["s", "h", "o", "w"]
    all {
      assert(aliasesOf(TEST_CAPABILITIES, [], declaredWith([(show, withArguments(READ, [PATH, HELP]))], NoDefault)) == {
        problems: [],
        aliases: [{ name: show, kind: CapabilityAlias, id: READ, input: NoFixedInput, arguments: [PATH, HELP] }],
        default: NoDefaultAlias,
      }),
      assert(aliasesOf(TEST_CAPABILITIES, [], declaredWith([(show, withArguments(READ, [PATH, PATH]))], NoDefault)).problems ==
        [problem("argumentTwice", show, [("argument", PATH)])]),
      assert(aliasesOf(TEST_CAPABILITIES, [], declaredWith([(["p", "r", "o", "b", "e"], withArguments(READ, [PATH]))], NoDefault)).problems ==
        [problem("prefixDefaultArguments", ["p", "r", "o", "b", "e"], [])]),
      assert(aliasesOf(TEST_CAPABILITIES, [], declaredWith([(show, withArguments(READ, [PATH])), (["s", "h", "o", "w", " ", "x"], withArguments(READ, []))], NoDefault)).problems ==
        [problem("groupArguments", show, [])]),
      assert(aliasesOf(TEST_CAPABILITIES, [], declaredWith([(show, withArguments(READ, [PATH]))], DefaultName(show))).problems ==
        [problem("defaultArguments", show, []), { key: "defaultHasReservedFlag", parts: [("name", show), ("flag", ["-", "-", "h", "e", "l", "p"])] }]),
    }
  }

  run readArgumentsTest = {
    val p = ["p"]
    val r = ["r"]
    val positions = [{ name: p, repeated: false }, { name: r, repeated: true }]
    val flagP = ["-", "-", "p"]
    all {
      assert(readArguments(positions, [flagP], [["a"], ["b"], ["c"]]) == Read([["-", "-", "p", "=", "a"], ["-", "-", "r", "=", "b"], ["-", "-", "r", "=", "c"]])),
      assert(readArguments(positions, [flagP], [flagP, ["a"], ["b"]]) == Read([flagP, ["a"], ["-", "-", "r", "=", "b"]])),
      assert(readArguments(positions, [], [flagP, ["a"]]) == Read([flagP, ["-", "-", "r", "=", "a"]])),
      assert(readArguments([{ name: p, repeated: false }], [], [["a"], ["b"]]) == Unexpected(["b"])),
      assert(readArguments([], [], [["-", "x"], ["a"]]) == Unexpected(["a"])),
      assert(readArguments([{ name: p, repeated: false }], [], [["-", "-", "p", "=", "x"], ["a"]]) == Unexpected(["a"])),
    }
  }
}
