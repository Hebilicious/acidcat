module cliGeneric {
  import cliAliases.* from "./cli-aliases"
  export cliAliases.*

  type NameSetting = NameAbsent | NameFalse | NameNotText | NameText(Text)

  type HelpSetting = HelpAbsent | HelpNotBoolean | HelpBoolean(bool)

  type GenericSetting =
    | GenericAbsent
    | GenericFalse
    | GenericNotObject
    | GenericObject({ callCapability: NameSetting, listCatalog: NameSetting, watchEvent: NameSetting, help: HelpSetting, others: List[Text] })

  type Named = { command: Text, name: List[Text] }

  type GenericResult = { problems: List[AliasProblem], commands: List[Named], help: bool }

  pure val CALL_CAPABILITY: Text = ["c", "a", "l", "l", "C", "a", "p", "a", "b", "i", "l", "i", "t", "y"]
  pure val LIST_CATALOG: Text = ["l", "i", "s", "t", "C", "a", "t", "a", "l", "o", "g"]
  pure val WATCH_EVENT: Text = ["w", "a", "t", "c", "h", "E", "v", "e", "n", "t"]

  pure val DEFAULT_COMMANDS: List[Named] = [CALL_CAPABILITY, LIST_CATALOG, WATCH_EVENT].foldl([], (named, command) => named.append({ command: command, name: [command] }))

  pure def isGenericName(name: Text): bool =
    name.length() > 0 and (LETTERS.contains(name[0]) or name[0] == "_")
      and name.indices().forall(i => LETTERS.contains(name[i]) or DIGITS.contains(name[i]) or name[i] == "_" or name[i] == "-")

  pure def firstWordOf(path: Text): Text =
    path.foldl({ word: [], done: false }, (state, c) =>
      if (state.done or c == " ") { ...state, done: true } else { ...state, word: state.word.append(c) }).word

  pure def firstWords(capabilities: List[Entry], aliases: List[Alias]): List[Text] =
    capabilities.select(entry => entry.inTarget).foldl([], (words, entry) => words.append(firstWordOf(pathOf(entry.id))))
      .concat(aliases.foldl([], (words, alias) => words.append(firstWordOf(alias.name))))

  pure def nameProblems(command: Text, name: Text, taken: List[Text], used: List[Text]): List[AliasProblem] =
    if (not(isGenericName(name))) [{ key: "badName", parts: [("name", name), ("command", command)] }]
    else if (taken.includes(name)) [{ key: "nameTaken", parts: [("name", name), ("command", command)] }]
    else if (used.includes(name)) [{ key: "nameTwice", parts: [("name", name)] }]
    else []

  pure def withoutAlias(entries: List[Entry], kind: AliasKind, aliases: List[Alias]): List[Text] =
    inCodePointOrder(entries.select(entry => entry.inTarget and aliases.select(alias => alias.kind == kind and alias.id == entry.id) == [])
      .foldl([], (ids, entry) => ids.append(entry.id)), id => id)

  pure def isRemoved(commands: List[Named], command: Text): bool = commands.select(each => each.command == command and each.name == []) != []

  pure def idProblems(key: str, ids: List[Text]): List[AliasProblem] = ids.foldl([], (problems, id) => problems.append({ key: key, parts: [("id", id)] }))

  pure def unreachable(capabilities: List[Entry], events: List[Entry], aliases: List[Alias], commands: List[Named]): List[AliasProblem] = {
    val jsonOnly = capabilities.select(entry => entry.input == NoProperties)
    (if (isRemoved(commands, CALL_CAPABILITY)) idProblems("capabilityUnreachable", withoutAlias(jsonOnly, CapabilityAlias, aliases)) else [])
      .concat(if (isRemoved(commands, WATCH_EVENT)) idProblems("eventUnreachable", withoutAlias(events, EventAlias, aliases)) else [])
  }

  pure def genericOf(capabilities: List[Entry], events: List[Entry], accepted: List[Alias], setting: GenericSetting): GenericResult = match setting {
    | GenericAbsent => { problems: [], commands: DEFAULT_COMMANDS, help: true }
    | GenericNotObject => { problems: [{ key: "notObject", parts: [] }], commands: DEFAULT_COMMANDS, help: true }
    | GenericFalse => {
      val commands = DEFAULT_COMMANDS.foldl([], (found, each) => found.append({ ...each, name: [] }))
      { problems: unreachable(capabilities, events, accepted, commands), commands: commands, help: true }
    }
    | GenericObject(generic) => {
      val unknown = generic.others.select(other => not(startsWithXDash(other)))
      val unknownProblems = if (unknown == []) [] else [{ key: "unknownMember", parts: [("members", joinedWith(unknown, MEMBER_SEPARATOR))] }]
      val helpProblems = if (generic.help == HelpNotBoolean) [{ key: "badHelp", parts: [] }] else []
      val taken = firstWords(capabilities, accepted)
      val settings = [(CALL_CAPABILITY, generic.callCapability), (LIST_CATALOG, generic.listCatalog), (WATCH_EVENT, generic.watchEvent)]
      val read = settings.foldl({ problems: unknownProblems.concat(helpProblems), commands: [], used: [] }, (state, each) => {
        val command = each._1
        match each._2 {
          | NameNotText => { ...state, problems: state.problems.append({ key: "badValue", parts: [("command", command)] }), commands: state.commands.append({ command: command, name: [command] }) }
          | NameFalse => { ...state, commands: state.commands.append({ command: command, name: [] }) }
          | NameAbsent => { ...state, problems: state.problems.concat(nameProblems(command, command, taken, state.used)), commands: state.commands.append({ command: command, name: [command] }), used: state.used.append(command) }
          | NameText(name) => { ...state, problems: state.problems.concat(nameProblems(command, name, taken, state.used)), commands: state.commands.append({ command: command, name: [name] }), used: state.used.append(name) }
        }
      })
      {
        problems: read.problems.concat(unreachable(capabilities, events, accepted, read.commands)),
        commands: read.commands,
        help: generic.help != HelpBoolean(false),
      }
    }
  }

  pure val STATUS_GET: Text = ["s", ".", "g"]
  pure val RAW: Text = ["r", ".", "w"]
  pure val CHANGED: Text = ["s", ".", "c"]
  pure val GENERIC_CAPABILITIES: List[Entry] = [{ id: STATUS_GET, inTarget: true, input: NoSchema }, { id: RAW, inTarget: true, input: NoProperties }]
  pure val GENERIC_EVENTS: List[Entry] = [{ id: CHANGED, inTarget: true, input: NoSchema }]
  pure def aliasTo(name: Text, kind: AliasKind, id: Text): Alias = { name: name, kind: kind, id: id, input: NoFixedInput, arguments: [] }
  pure val EACH_ALIAS: List[Alias] = [aliasTo(["a"], CapabilityAlias, RAW), aliasTo(["b", " ", "c"], EventAlias, CHANGED)]

  pure def listNamed(name: Text): GenericSetting =
    GenericObject({ callCapability: NameAbsent, listCatalog: NameText(name), watchEvent: NameAbsent, help: HelpAbsent, others: [] })

  run genericTest = all {
    assert(genericOf(GENERIC_CAPABILITIES, GENERIC_EVENTS, [], GenericAbsent) == { problems: [], commands: DEFAULT_COMMANDS, help: true }),
    assert(genericOf(GENERIC_CAPABILITIES, GENERIC_EVENTS, EACH_ALIAS, GenericFalse).problems == []),
    assert(genericOf(GENERIC_CAPABILITIES, GENERIC_EVENTS, [], GenericFalse).problems ==
      [{ key: "capabilityUnreachable", parts: [("id", RAW)] }, { key: "eventUnreachable", parts: [("id", CHANGED)] }]),
    assert(genericOf(GENERIC_CAPABILITIES, GENERIC_EVENTS, EACH_ALIAS, listNamed(["l", "s"])).commands[1] == { command: LIST_CATALOG, name: [["l", "s"]] }),
    assert(genericOf(GENERIC_CAPABILITIES, GENERIC_EVENTS, EACH_ALIAS, listNamed(["s"])).problems[0].key == "nameTaken"),
    assert(genericOf(GENERIC_CAPABILITIES, GENERIC_EVENTS, EACH_ALIAS, listNamed(["b"])).problems[0].key == "nameTaken"),
    assert(genericOf(GENERIC_CAPABILITIES, GENERIC_EVENTS, EACH_ALIAS, listNamed(["c"])).problems == []),
    assert(genericOf(GENERIC_CAPABILITIES, GENERIC_EVENTS, EACH_ALIAS, listNamed(CALL_CAPABILITY)).problems[0].key == "nameTwice"),
    assert(genericOf(GENERIC_CAPABILITIES, GENERIC_EVENTS, EACH_ALIAS, listNamed(["-", "l"])).problems[0].key == "badName"),
  }
}
