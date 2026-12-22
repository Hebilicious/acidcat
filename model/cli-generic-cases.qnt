module cliGenericCases {
  import cliGeneric.* from "./cli-generic"

  pure val PROBE_READ: Text = ["p", "r", "o", "b", "e", ".", "r", "e", "a", "d"]
  pure val PROBE_RAW: Text = ["p", "r", "o", "b", "e", ".", "r", "a", "w"]
  pure val PROBE_BARE: Text = ["p", "r", "o", "b", "e", ".", "b", "a", "r", "e"]
  pure val HIDDEN_RAW: Text = ["h", "i", "d", "d", "e", "n", ".", "r", "a", "w"]
  pure val PROBE_CHANGED: Text = ["p", "r", "o", "b", "e", ".", "c", "h", "a", "n", "g", "e", "d"]
  pure val HIDDEN_CHANGED: Text = ["h", "i", "d", "d", "e", "n", ".", "c", "h", "a", "n", "g", "e", "d"]

  pure val CAPABILITIES: List[Entry] = [
    { id: PROBE_READ, inTarget: true, input: Properties([{ name: ["p", "a", "t", "h"], kind: SimpleValue, required: false }]) },
    { id: PROBE_RAW, inTarget: true, input: NoProperties },
    { id: PROBE_BARE, inTarget: true, input: NoSchema },
    { id: HIDDEN_RAW, inTarget: false, input: NoProperties },
  ]

  pure val EVENTS: List[Entry] = [
    { id: PROBE_CHANGED, inTarget: true, input: NoSchema },
    { id: HIDDEN_CHANGED, inTarget: false, input: NoSchema },
  ]

  pure def aliased(member: Text, kind: AliasKind, id: Text): (Text, AliasValue) =
    if (kind == EventAlias) (member, AliasObject({ capability: Absent, event: Id(id), input: NoFixedInput, arguments: NoArguments, others: [] }))
    else (member, AliasObject({ capability: Id(id), event: Absent, input: NoFixedInput, arguments: NoArguments, others: [] }))

  pure val RAW_ALIAS = aliased(["r", "a", "w"], CapabilityAlias, PROBE_RAW)
  pure val EVENT_ALIAS = aliased(["f", "o", " ", "l"], EventAlias, PROBE_CHANGED)
  pure val FLAG_ALIAS = aliased(["-", "-", "z"], EventAlias, PROBE_CHANGED)

  pure val ALIAS_SETS: List[List[(Text, AliasValue)]] = [[], [RAW_ALIAS], [EVENT_ALIAS], [RAW_ALIAS, EVENT_ALIAS], [RAW_ALIAS, FLAG_ALIAS]]

  pure val NAMES: List[Text] = [
    ["l", "s"],
    ["_", "l"],
    ["L", "-", "2", "_"],
    ["p", "r", "o", "b", "e"],
    ["h", "i", "d", "d", "e", "n"],
    ["r", "a", "w"],
    ["f", "o"],
    ["l"],
    WATCH_EVENT,
    ["2", "l"],
    ["-", "-", "l"],
    ["l", " ", "s"],
    [],
  ]

  pure val OTHER: Text = ["w", "a", "t", "c", "h"]
  pure val X_NOTE: Text = ["x", "-", "n"]

  pure def named(callCapability: NameSetting, listCatalog: NameSetting, watchEvent: NameSetting): GenericSetting =
    GenericObject({ callCapability: callCapability, listCatalog: listCatalog, watchEvent: watchEvent, help: HelpAbsent, others: [] })

  pure def withHelp(help: HelpSetting, others: List[Text]): GenericSetting =
    GenericObject({ callCapability: NameAbsent, listCatalog: NameAbsent, watchEvent: NameAbsent, help: help, others: others })

  pure val REMOVALS: List[GenericSetting] = [
    GenericFalse,
    named(NameFalse, NameAbsent, NameAbsent),
    named(NameAbsent, NameAbsent, NameFalse),
    named(NameFalse, NameFalse, NameFalse),
  ]

  pure val SETTINGS: List[GenericSetting] = [
    GenericAbsent,
    GenericNotObject,
    withHelp(HelpAbsent, []),
    withHelp(HelpBoolean(true), []),
    withHelp(HelpBoolean(false), []),
    withHelp(HelpNotBoolean, []),
    withHelp(HelpAbsent, [X_NOTE]),
    withHelp(HelpNotBoolean, [OTHER, X_NOTE]),
    named(NameAbsent, NameFalse, NameAbsent),
    named(NameNotText, NameNotText, NameNotText),
    named(NameText(["a"]), NameText(["a"]), NameText(["a"])),
    named(NameText(["a"]), NameFalse, NameText(["b"])),
    named(NameText(LIST_CATALOG), NameText(CALL_CAPABILITY), NameAbsent),
    named(NameAbsent, NameFalse, NameText(LIST_CATALOG)),
  ].concat(NAMES.foldl([], (settings, name) => settings.append(named(NameAbsent, NameText(name), NameAbsent))))

  pure def casesOf(members: List[(Text, AliasValue)], settings: List[GenericSetting]): List[{ aliases: List[(Text, AliasValue)], generic: GenericSetting, result: GenericResult }] = {
    val accepted = aliasesOf(CAPABILITIES, EVENTS, { cliSurface: true, settings: SettingsObject({ aliases: AliasMembers(members), default: NoDefault }) }).aliases
    settings.foldl([], (cases, setting) => cases.append({ aliases: members, generic: setting, result: genericOf(CAPABILITIES, EVENTS, accepted, setting) }))
  }

  var catalog: { capabilities: List[Entry], events: List[Entry] }

  var genericCases: List[{ aliases: List[(Text, AliasValue)], generic: GenericSetting, result: GenericResult }]

  action init = all {
    catalog' = { capabilities: CAPABILITIES, events: EVENTS },
    genericCases' = ALIAS_SETS.foldl(casesOf([RAW_ALIAS, EVENT_ALIAS], SETTINGS), (cases, members) => cases.concat(casesOf(members, REMOVALS))),
  }

  action step = all {
    catalog' = catalog,
    genericCases' = genericCases,
  }
}
