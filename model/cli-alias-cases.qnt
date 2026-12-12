module cliAliasCases {
  import cliAliases.* from "./cli-aliases"

  pure val PROBE_READ: Text = ["p", "r", "o", "b", "e", ".", "r", "e", "a", "d"]
  pure val PROBE_RAW: Text = ["p", "r", "o", "b", "e", ".", "r", "a", "w"]
  pure val PROBE_NONE: Text = ["p", "r", "o", "b", "e", ".", "n", "o", "n", "e"]
  pure val HIDDEN_OP: Text = ["h", "i", "d", "d", "e", "n", ".", "o", "p"]
  pure val PROBE_CHANGED: Text = ["p", "r", "o", "b", "e", ".", "c", "h", "a", "n", "g", "e", "d"]
  pure val PROBE_GONE: Text = ["p", "r", "o", "b", "e", ".", "g", "o", "n", "e"]
  pure val PROBE_TICKED: Text = ["p", "r", "o", "b", "e", ".", "t", "i", "c", "k", "e", "d"]

  pure val PATH_PROPERTY: Text = ["p", "a", "t", "h"]
  pure val HELP_PROPERTY: Text = ["h", "e", "l", "p"]
  pure val NOPE: Text = ["n", "o", "p", "e"]
  pure val OTHER: Text = ["o", "t", "h", "e", "r"]
  pure val X_NOTE: Text = ["x", "-", "n", "o", "t", "e"]

  pure val PROBE_COPY: Text = ["p", "r", "o", "b", "e", ".", "c", "o", "p", "y"]
  pure val FROM: Text = ["f", "r", "o", "m"]
  pure val TO: Text = ["t", "o"]
  pure val TAGS: Text = ["t", "a", "g", "s"]
  pure val ALL: Text = ["a", "l", "l"]
  pure val ON: Text = ["o", "n"]
  pure val DATA: Text = ["d", "a", "t", "a"]

  pure def optional(name: Text): Property = { name: name, kind: SimpleValue, required: false }

  pure val CAPABILITIES: List[Entry] = [
    { id: PROBE_READ, inTarget: true, input: Properties([optional(PATH_PROPERTY), optional(HELP_PROPERTY)]) },
    { id: PROBE_COPY, inTarget: true, input: Properties([
      { name: FROM, kind: SimpleValue, required: true },
      optional(TO),
      { name: TAGS, kind: RepeatedValue, required: false },
      { name: ALL, kind: RepeatedValue, required: true },
      { name: ON, kind: SwitchValue, required: false },
      { name: DATA, kind: JsonText, required: false },
    ]) },
    { id: PROBE_RAW, inTarget: true, input: NoProperties },
    { id: PROBE_NONE, inTarget: true, input: NoSchema },
    { id: HIDDEN_OP, inTarget: false, input: NoSchema },
  ]

  pure val EVENTS: List[Entry] = [
    { id: PROBE_CHANGED, inTarget: true, input: Properties([optional(PATH_PROPERTY)]) },
    { id: PROBE_GONE, inTarget: false, input: NoSchema },
    { id: PROBE_TICKED, inTarget: true, input: NoSchema },
  ]

  pure def capabilityValue(id: Text, input: FixedInput): AliasValue = AliasObject({ capability: Id(id), event: Absent, input: input, arguments: NoArguments, others: [] })
  pure def eventValue(id: Text, input: FixedInput): AliasValue = AliasObject({ capability: Absent, event: Id(id), input: input, arguments: NoArguments, others: [] })

  pure val VALUES: List[AliasValue] = [
    capabilityValue(PROBE_READ, NoFixedInput),
    capabilityValue(PROBE_READ, FixedKeys([PATH_PROPERTY])),
    capabilityValue(PROBE_READ, FixedKeys([HELP_PROPERTY])),
    capabilityValue(PROBE_READ, FixedKeys([NOPE])),
    capabilityValue(PROBE_READ, FixedKeys([OTHER, PATH_PROPERTY, NOPE])),
    capabilityValue(PROBE_READ, FixedNotObject),
    capabilityValue(PROBE_RAW, NoFixedInput),
    capabilityValue(PROBE_RAW, FixedKeys([PATH_PROPERTY])),
    capabilityValue(PROBE_NONE, FixedKeys([])),
    capabilityValue(HIDDEN_OP, NoFixedInput),
    capabilityValue(PROBE_CHANGED, NoFixedInput),
    eventValue(PROBE_CHANGED, NoFixedInput),
    eventValue(PROBE_CHANGED, FixedKeys([PATH_PROPERTY])),
    eventValue(PROBE_GONE, NoFixedInput),
    eventValue(PROBE_TICKED, FixedKeys([])),
    eventValue(PROBE_READ, NoFixedInput),
    NotObject,
    AliasObject({ capability: Id(PROBE_READ), event: Id(PROBE_CHANGED), input: NoFixedInput, arguments: NoArguments, others: [] }),
    AliasObject({ capability: Null, event: Id(PROBE_CHANGED), input: NoFixedInput, arguments: NoArguments, others: [] }),
    AliasObject({ capability: Null, event: Absent, input: NoFixedInput, arguments: NoArguments, others: [] }),
    AliasObject({ capability: NotText, event: Absent, input: NoFixedInput, arguments: NoArguments, others: [] }),
    AliasObject({ capability: Absent, event: Absent, input: NoFixedInput, arguments: NoArguments, others: [] }),
    AliasObject({ capability: Id(PROBE_READ), event: Absent, input: NoFixedInput, arguments: NoArguments, others: [X_NOTE] }),
    AliasObject({ capability: Id(PROBE_READ), event: Absent, input: FixedKeys([NOPE]), arguments: NoArguments, others: [OTHER, X_NOTE, NOPE] }),
  ]

  pure val NAMES: List[Text] = [
    ["s"],
    ["l", "i", "s", "t"],
    ["p", "r", "o", "b", "e"],
    ["h", "i", "d", "d", "e", "n"],
    ["a", "-", "1"],
    ["a", "-", "-", "b"],
    ["B"],
    ["-", "x"],
    ["-", "-", "h", "e", "l", "p"],
    ["-", "-", "p", "a", "t", "h"],
    ["-", "-", "c", "u", "r", "s", "o", "r"],
    ["s", " ", "a", "-", "1"],
    ["l", "i", "s", "t", " ", "s"],
    ["p", "r", "o", "b", "e", " ", "s"],
    ["p", "r", "o", "b", "e", " ", "r", "e", "a", "d"],
    ["h", "i", "d", "d", "e", "n", " ", "o", "p"],
    ["a", " ", "b", " ", "c"],
    ["a", " ", " ", "b"],
    [" ", "a"],
    ["a", " "],
    ["s", " ", "B"],
    ["-", "-", "s", " ", "a"],
  ]

  pure val UNDECLARED: Text = ["z", "z"]

  pure def defaultsFor(name: Text): List[DefaultSetting] = [NoDefault, DefaultNotText, DefaultName(name), DefaultName(UNDECLARED)]

  pure def declared(aliases: List[(Text, AliasValue)], fallback: DefaultSetting): Declared =
    { cliSurface: true, settings: SettingsObject({ aliases: AliasMembers(aliases), default: fallback }) }

  pure val ONE_ALIAS: List[Declared] = NAMES.foldl([], (cases, name) => VALUES.foldl(cases, (byValue, value) =>
    defaultsFor(name).foldl(byValue, (more, fallback) => more.append(declared([(name, value)], fallback)))))

  pure val PAIR_NAMES: List[Text] = [["s"], ["t"], ["s", " ", "t"], ["-", "-", "p", "a", "t", "h"], ["-", "-", "c", "u", "r", "s", "o", "r"], ["-", "-", "z", "a", "p"]]

  pure val PAIR_VALUES: List[AliasValue] = [
    capabilityValue(PROBE_READ, NoFixedInput),
    capabilityValue(PROBE_READ, FixedKeys([PATH_PROPERTY])),
    capabilityValue(PROBE_READ, FixedKeys([NOPE])),
    eventValue(PROBE_CHANGED, NoFixedInput),
    eventValue(PROBE_CHANGED, FixedKeys([PATH_PROPERTY])),
    NotObject,
  ]

  pure val TWO_ALIASES: List[Declared] = PAIR_NAMES.foldl([], (cases, second) => PAIR_NAMES.foldl(cases, (byFirst, first) =>
    if (first == second) byFirst
    else PAIR_VALUES.foldl(byFirst, (byValue, firstValue) => PAIR_VALUES.foldl(byValue, (more, secondValue) =>
      more.append(declared([(second, secondValue), (first, firstValue)], DefaultName(second)))))))

  pure val STATUS: Text = ["s", "t", "a", "t", "u", "s"]

  pure val TARGET_CASES: List[Declared] = [true, false].foldl([], (cases, surface) => cases.concat([
    { cliSurface: surface, settings: NoSettings },
    { cliSurface: surface, settings: SettingsNotObject },
    { cliSurface: surface, settings: SettingsObject({ aliases: AliasesAbsent, default: NoDefault }) },
    { cliSurface: surface, settings: SettingsObject({ aliases: AliasesAbsent, default: DefaultName(STATUS) }) },
    { cliSurface: surface, settings: SettingsObject({ aliases: AliasesNotObject, default: DefaultName(STATUS) }) },
    { cliSurface: surface, settings: SettingsObject({ aliases: AliasMembers([(STATUS, capabilityValue(PROBE_RAW, NoFixedInput))]), default: DefaultName(STATUS) }) },
  ]))

  pure def copyValue(input: FixedInput, arguments: ArgumentsMember): AliasValue =
    AliasObject({ capability: Id(PROBE_COPY), event: Absent, input: input, arguments: arguments, others: [] })

  pure def copyWith(names: List[Text]): AliasValue = copyValue(NoFixedInput, ArgumentNames(names))

  pure val ARGUMENT_VALUES: List[AliasValue] = [
    copyWith([FROM]),
    copyWith([FROM, TO]),
    copyWith([FROM, TO, TAGS]),
    copyWith([FROM, ALL]),
    copyWith([TO, TAGS]),
    copyWith([TO, FROM]),
    copyWith([TAGS, FROM]),
    copyWith([NOPE]),
    copyWith([FROM, FROM]),
    copyWith([ON]),
    copyWith([DATA]),
    copyWith([]),
    copyValue(NoFixedInput, ArgumentsNotList),
    copyValue(FixedKeys([FROM]), ArgumentNames([FROM])),
    copyValue(FixedKeys([NOPE]), ArgumentNames([FROM])),
    AliasObject({ capability: Id(PROBE_RAW), event: Absent, input: NoFixedInput, arguments: ArgumentNames([FROM]), others: [] }),
    AliasObject({ capability: Id(PROBE_NONE), event: Absent, input: NoFixedInput, arguments: ArgumentNames([FROM]), others: [] }),
    AliasObject({ capability: Absent, event: Id(PROBE_CHANGED), input: NoFixedInput, arguments: ArgumentNames([PATH_PROPERTY]), others: [] }),
    AliasObject({ capability: Absent, event: Id(PROBE_TICKED), input: NoFixedInput, arguments: ArgumentNames([PATH_PROPERTY]), others: [] }),
  ]

  pure val ARGUMENT_NAMES: List[Text] = [
    ["s"],
    ["p", "r", "o", "b", "e"],
    ["-", "-", "z"],
    ["s", " ", "t"],
    ["p", "r", "o", "b", "e", " ", "x"],
  ]

  pure val WITH_ARGUMENTS: List[Declared] = ARGUMENT_NAMES.foldl([], (cases, name) => ARGUMENT_VALUES.foldl(cases, (byValue, value) =>
    [NoDefault, DefaultName(name)].foldl(byValue, (more, fallback) => more.append(declared([(name, value)], fallback)))))

  pure val S: Text = ["s"]
  pure val S_T: Text = ["s", " ", "t"]

  pure val GROUPS: List[Declared] = [
    declared([(S, copyWith([FROM])), (S_T, capabilityValue(PROBE_READ, NoFixedInput))], NoDefault),
    declared([(S, capabilityValue(PROBE_READ, NoFixedInput)), (S_T, copyWith([FROM]))], NoDefault),
    declared([(S, copyWith([FROM])), (["t"], copyWith([FROM]))], NoDefault),
    declared([(S, copyWith([])), (S_T, capabilityValue(PROBE_READ, NoFixedInput))], NoDefault),
    declared([(S, copyWith([FROM])), (S_T, NotObject)], NoDefault),
    declared([(S, copyValue(NoFixedInput, ArgumentsNotList)), (S_T, capabilityValue(PROBE_READ, NoFixedInput))], NoDefault),
    declared([(S, copyWith([FROM])), (S_T, capabilityValue(PROBE_READ, NoFixedInput))], DefaultName(S)),
  ]

  pure val P: Text = ["p"]
  pure val Q: Text = ["q"]
  pure val R: Text = ["r"]

  pure val POSITION_SETS: List[List[Position]] = [
    [],
    [{ name: P, repeated: false }],
    [{ name: P, repeated: false }, { name: Q, repeated: false }],
    [{ name: P, repeated: false }, { name: R, repeated: true }],
    [{ name: R, repeated: true }],
  ]

  pure val VALUE_FLAGS: List[Text] = [["-", "-", "p"], ["-", "-", "q"], ["-", "-", "r"], ["-", "-", "v"]]

  pure val TOKENS: List[Text] = [
    ["a"],
    ["b"],
    ["-", "-", "p"],
    ["-", "-", "p", "=", "x"],
    ["-", "-", "r"],
    ["-", "-", "s"],
    ["-", "-", "v"],
    ["-", "x"],
    ["-"],
  ]

  pure val ARGUMENT_LISTS: List[List[Text]] = TOKENS.foldl([[]], (lists, first) =>
    TOKENS.foldl(lists.append([first]), (byFirst, second) =>
      TOKENS.foldl(byFirst.append([first, second]), (bySecond, third) => bySecond.append([first, second, third]))))

  var catalog: { capabilities: List[Entry], events: List[Entry] }

  var aliasCases: List[{ declared: Declared, result: Result }]

  var readingCases: List[{ positions: List[Position], valueFlags: List[Text], args: List[Text], read: ArgumentsRead }]

  action init = all {
    catalog' = { capabilities: CAPABILITIES, events: EVENTS },
    aliasCases' = TARGET_CASES.concat(ONE_ALIAS).concat(TWO_ALIASES).concat(WITH_ARGUMENTS).concat(GROUPS).foldl([], (cases, each) =>
      cases.append({ declared: each, result: aliasesOf(CAPABILITIES, EVENTS, each) })),
    readingCases' = POSITION_SETS.foldl([], (cases, positions) => ARGUMENT_LISTS.foldl(cases, (more, args) =>
      more.append({ positions: positions, valueFlags: VALUE_FLAGS, args: args, read: readArguments(positions, VALUE_FLAGS, args) }))),
  }

  action step = all {
    catalog' = catalog,
    aliasCases' = aliasCases,
    readingCases' = readingCases,
  }
}
