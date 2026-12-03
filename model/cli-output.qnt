// Quint has no operations on strings. A text that a rule reads character by character is a list of characters.
// A text that the rules only write, such as a message, is a list of pieces: each piece is a string.
// Quint strings have no escapes. A character in angle brackets is a control character or a Unicode space:
// <TAB> U+0009, <LF> U+000A, <VT> U+000B, <FF> U+000C, <CR> U+000D, <NEL> U+0085 and <BOM> U+FEFF.
module cliOutput {
  import facts.* from "./facts"
  export facts.*

  type Text = List[str]

  type Form = Human | Json

  type Default = AutoDefault | JsonDefault

  type Kind = Switch(Form) | Values(List[(Text, Form)])

  type OutputFlag = { names: List[Text], kind: Kind }

  type Problem =
    | NoName
    | BadName(Text)
    | SameAsOutputFlag(Text)
    | SameAsOther((Text, str))
    | NoValues(Text)

  type Chosen = ByDefault | ByFlag(Form)

  type Outcome =
    | Parsed({ chosen: Chosen, rest: List[Text] })
    | BadValue({ flag: Text, values: List[Text] })

  type Run =
    | Proceeds({ form: Form, rest: List[Text] })
    | Stops({ exitCode: int, flag: Text, values: List[Text] })

  pure val CI_VARIABLE = "CI"

  pure val AGENT_VARIABLES = [
    "AI_AGENT",
    "CLAUDECODE",
    "CODEX_THREAD_ID",
    "CURSOR_AGENT",
    "GEMINI_CLI",
    "OPENCODE",
    "AMP_CURRENT_THREAD_ID",
    "AUGMENT_AGENT",
    "QWEN_CODE_SESSION_ID",
    "PI_CODING_AGENT",
    "CRUSH",
    "COPILOT_AGENT",
  ]

  pure val FALSE_VALUES: List[Text] = [
    [],
    ["0"],
    ["f", "a", "l", "s", "e"],
    ["n", "o"],
    ["o", "f", "f"],
  ]

  pure val RESERVED_FLAGS: List[(Text, str)] = [
    (["-", "-", "h", "e", "l", "p"], "the flag --help"),
    (["-", "-", "v", "e", "r", "s", "i", "o", "n"], "the flag --version"),
    (["-", "-", "c", "u", "r", "s", "o", "r"], "the flag --cursor of watch"),
    (["-", "-", "m", "a", "x", "-", "a", "g", "e", "-", "m", "s"], "the flag --max-age-ms of watch"),
  ]

  pure val END_OF_FLAGS: Text = ["-", "-"]

  pure val TRIM_CHARACTERS: List[str] = [" ", "<TAB>", "<LF>", "<VT>", "<FF>", "<CR>"]

  pure val TRIMMED: Set[str] = TRIM_CHARACTERS.foldl(Set(), (found, c) => found.union(Set(c)))

  pure val UPPER_TO_LOWER = Map(
    "A" -> "a", "B" -> "b", "C" -> "c", "D" -> "d", "E" -> "e", "F" -> "f", "G" -> "g", "H" -> "h", "I" -> "i",
    "J" -> "j", "K" -> "k", "L" -> "l", "M" -> "m", "N" -> "n", "O" -> "o", "P" -> "p", "Q" -> "q", "R" -> "r",
    "S" -> "s", "T" -> "t", "U" -> "u", "V" -> "v", "W" -> "w", "X" -> "x", "Y" -> "y", "Z" -> "z",
  )

  pure val LOWER_LETTERS = UPPER_TO_LOWER.keys().map(upper => UPPER_TO_LOWER.get(upper))

  pure val LETTERS = UPPER_TO_LOWER.keys().union(LOWER_LETTERS)

  pure val DIGITS = Set("0", "1", "2", "3", "4", "5", "6", "7", "8", "9")

  pure def includes(list: List[a], wanted: a): bool = list.foldl(false, (found, each) => found or each == wanted)

  pure def smallest(numbers: Set[int], otherwise: int): int = numbers.fold(otherwise, (least, n) => if (n < least) n else least)

  pure def largest(numbers: Set[int], otherwise: int): int = numbers.fold(otherwise, (most, n) => if (n > most) n else most)

  pure def trim(text: Text): Text = {
    val kept = text.indices().filter(i => not(TRIMMED.contains(text[i])))
    if (kept == Set()) [] else text.slice(smallest(kept, text.length()), largest(kept, 0) + 1)
  }

  pure def lowercase(text: Text): Text =
    text.foldl([], (lower, c) => lower.append(if (UPPER_TO_LOWER.keys().contains(c)) UPPER_TO_LOWER.get(c) else c))

  pure def isTruthy(env: str -> Text, name: str): bool =
    env.keys().contains(name) and not(includes(FALSE_VALUES, lowercase(trim(env.get(name)))))

  pure def autoForm(isTerminal: bool, env: str -> Text): Form =
    if (isTerminal and not(isTruthy(env, CI_VARIABLE)) and not(AGENT_VARIABLES.foldl(false, (found, name) => found or isTruthy(env, name))))
      Human
    else
      Json

  pure def startsWithDoubleDash(text: Text): bool = text.length() >= 2 and text[0] == "-" and text[1] == "-"

  pure def isLongName(name: Text): bool =
    name.length() >= 3 and startsWithDoubleDash(name) and LOWER_LETTERS.contains(name[2])
      and name.indices().forall(i => i < 2 or LOWER_LETTERS.contains(name[i]) or DIGITS.contains(name[i]) or name[i] == "-")
      and name.indices().forall(i => i < 2 or name[i] != "-" or (i + 1 < name.length() and name[i + 1] != "-"))

  pure def isShortName(name: Text): bool =
    name.length() == 2 and name[0] == "-" and (LETTERS.contains(name[1]) or DIGITS.contains(name[1]))

  pure def isName(name: Text): bool = isLongName(name) or isShortName(name)

  type Taken = Free | TakenBy(str)

  pure def takenBy(others: List[(Text, str)], name: Text): Taken =
    others.foldl(Free, (found, other) => match found {
      | Free => if (other._1 == name) TakenBy(other._2) else Free
      | TakenBy(what) => TakenBy(what)
    })

  pure def valueNames(values: List[(Text, Form)]): List[Text] = values.foldl([], (names, value) => names.append(value._1))

  pure def outputProblems(flags: List[OutputFlag], others: List[(Text, str)]): List[Problem] = {
    val checked = flags.foldl({ problems: [], seen: Set() }, (state, flag) => {
      val withNoName = if (flag.names.length() == 0) { ...state, problems: state.problems.append(NoName) } else state
      val named = flag.names.foldl(withNoName, (inner, name) =>
        if (not(isName(name)))
          { ...inner, problems: inner.problems.append(BadName(name)) }
        else {
          val duplicate = if (inner.seen.contains(name)) [SameAsOutputFlag(name)] else []
          val clash = match takenBy(others, name) {
            | Free => []
            | TakenBy(what) => [SameAsOther((name, what))]
          }
          { problems: inner.problems.concat(duplicate).concat(clash), seen: inner.seen.union(Set(name)) }
        }
      )
      match flag.kind {
        | Values(values) =>
          if (flag.names.length() > 0 and values.length() == 0) { ...named, problems: named.problems.append(NoValues(flag.names[0])) } else named
        | Switch(_) => named
      }
    })
    checked.problems
  }

  type InlineValue = NoInline | InlineGiven(Text)

  pure def split(arg: Text): { name: Text, inline: InlineValue } = {
    val equals = arg.indices().filter(i => arg[i] == "=")
    if (startsWithDoubleDash(arg) and equals != Set()) {
      val at = smallest(equals, arg.length())
      { name: arg.slice(0, at), inline: InlineGiven(arg.slice(at + 1, arg.length())) }
    } else {
      { name: arg, inline: NoInline }
    }
  }

  type FlagMatch = NoFlag | FlagFound(Kind)

  pure def flagNamed(flags: List[OutputFlag], name: Text): FlagMatch =
    flags.foldl(NoFlag, (found, flag) => match found {
      | NoFlag => if (includes(flag.names, name)) FlagFound(flag.kind) else NoFlag
      | FlagFound(kind) => FlagFound(kind)
    })

  type ValueMatch = NoValue | ValueFound(Form)

  pure def formOfValue(values: List[(Text, Form)], value: Text): ValueMatch =
    values.foldl(NoValue, (found, each) => match found {
      | NoValue => if (each._1 == value) ValueFound(each._2) else NoValue
      | ValueFound(form) => ValueFound(form)
    })

  type Awaiting = NotAwaiting | AwaitingValue({ flag: Text, values: List[(Text, Form)] })

  type Failure = NoFailure | Failed({ flag: Text, values: List[Text] })

  type Reading = { rest: List[Text], chosen: Chosen, stopped: bool, awaiting: Awaiting, failure: Failure }

  pure def take(reading: Reading, flag: Text, values: List[(Text, Form)], value: Text): Reading =
    match formOfValue(values, value) {
      | ValueFound(form) => { ...reading, chosen: ByFlag(form), awaiting: NotAwaiting }
      | NoValue => { ...reading, awaiting: NotAwaiting, failure: Failed({ flag: flag, values: valueNames(values) }) }
    }

  pure def read(flags: List[OutputFlag], reading: Reading, arg: Text): Reading =
    if (reading.failure != NoFailure) reading
    else if (reading.stopped) { ...reading, rest: reading.rest.append(arg) }
    else match reading.awaiting {
      | AwaitingValue(pending) => take(reading, pending.flag, pending.values, arg)
      | NotAwaiting =>
        if (arg == END_OF_FLAGS)
          { ...reading, rest: reading.rest.append(arg), stopped: true }
        else {
          val parts = split(arg)
          match flagNamed(flags, parts.name) {
            | NoFlag => { ...reading, rest: reading.rest.append(arg) }
            | FlagFound(kind) => match kind {
              | Switch(form) => match parts.inline {
                | NoInline => { ...reading, chosen: ByFlag(form) }
                | InlineGiven(_) => { ...reading, rest: reading.rest.append(arg) }
              }
              | Values(values) => match parts.inline {
                | InlineGiven(value) => take(reading, parts.name, values, value)
                | NoInline => { ...reading, awaiting: AwaitingValue({ flag: parts.name, values: values }) }
              }
            }
          }
        }
    }

  // Package runners, such as `pnpm` and `npx`, pass a `--` before the arguments of the program.
  pure def programArguments(args: List[Text]): List[Text] =
    if (args.length() > 0 and args[0] == END_OF_FLAGS) args.slice(1, args.length()) else args

  pure def outputChoice(flags: List[OutputFlag], args: List[Text]): Outcome =
    readOutputFlags(flags, programArguments(args))

  pure def readOutputFlags(flags: List[OutputFlag], args: List[Text]): Outcome = {
    val start = { rest: [], chosen: ByDefault, stopped: false, awaiting: NotAwaiting, failure: NoFailure }
    val reading = args.foldl(start, (state, arg) => read(flags, state, arg))
    match reading.failure {
      | Failed(failure) => BadValue(failure)
      | NoFailure => match reading.awaiting {
        | AwaitingValue(pending) => BadValue({ flag: pending.flag, values: valueNames(pending.values) })
        | NotAwaiting => Parsed({ chosen: reading.chosen, rest: reading.rest })
      }
    }
  }

  pure def decide(fallback: Default, isTerminal: bool, env: str -> Text, outcome: Outcome): Run =
    match outcome {
      | BadValue(failure) => Stops({ exitCode: INVALID_INPUT_EXIT_CODE, flag: failure.flag, values: failure.values })
      | Parsed(parsed) => match parsed.chosen {
        | ByFlag(form) => Proceeds({ form: form, rest: parsed.rest })
        | ByDefault => Proceeds({ form: if (fallback == AutoDefault) autoForm(isTerminal, env) else Json, rest: parsed.rest })
      }
    }

  type CallEnd = EndsWithValue | EndsWithFailure | EndsWithCallFailure

  type TypeMember = NoType | OneType(str) | TypeList(List[str])

  type MediaTypeMember = NoMediaType | MediaType(str) | MediaTypeNotText

  type Members = { typeOf: TypeMember, mediaType: MediaTypeMember, hasContentEncoding: bool }

  type Referred = NoReference | RefersTo(Members)

  type OutputSchema = NoOutputSchema | Given({ own: Members, referred: Referred })

  type OutputKind = NoOutput | DocumentOutput(str) | OtherOutput

  type Written = WritesNothing | WritesInForm | WritesDocument

  pure def parts(own: Members, referred: Referred): List[Members] = match referred {
    | NoReference => [own]
    | RefersTo(members) => [own, members]
  }

  pure def isString(schemas: List[Members]): bool = {
    val typed = schemas.select(members => members.typeOf != NoType)
    typed.length() > 0 and typed.foldl(true, (every, members) => every and members.typeOf == OneType("string"))
  }

  pure def firstMediaType(schemas: List[Members]): MediaTypeMember =
    schemas.foldl(NoMediaType, (found, members) => if (found == NoMediaType) members.mediaType else found)

  pure def outputKind(schema: OutputSchema): OutputKind = match schema {
    | NoOutputSchema => NoOutput
    | Given(given) => {
      val schemas = parts(given.own, given.referred)
      match firstMediaType(schemas) {
        | MediaType(mediaType) => if (isString(schemas)) DocumentOutput(mediaType) else OtherOutput
        | NoMediaType => OtherOutput
        | MediaTypeNotText => OtherOutput
      }
    }
  }

  pure def written(kind: OutputKind, end: CallEnd): Written = match end {
    | EndsWithValue => match kind {
      | NoOutput => WritesNothing
      | DocumentOutput(_) => WritesDocument
      | OtherOutput => WritesInForm
    }
    | EndsWithFailure => WritesInForm
    | EndsWithCallFailure => WritesInForm
  }

  type PropertySchema = SwitchProperty | ChoiceProperty | NumberProperty | RepeatedProperty | TypedProperty({ own: Members, referred: Referred })

  type StandardInput = NotRead | ReadsDocument | ReadsJson

  pure def flagType(own: Members, referred: Referred): TypeMember = match referred {
    | NoReference => own.typeOf
    | RefersTo(members) => members.typeOf
  }

  pure def standardInput(property: PropertySchema): StandardInput = match property {
    | TypedProperty(given) =>
      if (flagType(given.own, given.referred) != OneType("string")) ReadsJson
      else match outputKind(Given(given)) {
        | DocumentOutput(_) => ReadsDocument
        | NoOutput => NotRead
        | OtherOutput => NotRead
      }
    | SwitchProperty => NotRead
    | ChoiceProperty => NotRead
    | NumberProperty => NotRead
    | RepeatedProperty => NotRead
  }

  type MaximumMember = NoMaximum | Maximum(int) | MaximumNotInteger

  type PropertyMembers = { typeOf: TypeMember, maximum: MaximumMember }

  type PropertyReferred = NoPropertyReference | PropertyRefersTo(PropertyMembers)

  type TopProperty = NoProperty | HasProperty({ own: PropertyMembers, referred: PropertyReferred })

  type PageInput = { cursor: TopProperty, limit: TopProperty }

  type PageShape = { items: TopProperty, hasNextCursor: bool }

  type ShapeReferred = NoShapeReference | ShapeRefersTo(PageShape)

  type PageOutputSchema = NoPageOutputSchema | PageOutputGiven({ own: PageShape, referred: ShapeReferred })

  type LimitRule = NoLimit | AnyLimit | LimitUpTo(int)

  type Paging = NotPaged | Paged(LimitRule)

  type Wanted = NoCap | Cap(int) | GivenLimit

  type LimitSent = KeepsLimit | SendsLimit(int)

  type NextCursor = NextText | NextNull | NoNext

  type PageStep = LastPage | NextPage(LimitSent)

  pure def resolvedProperty(property: { own: PropertyMembers, referred: PropertyReferred }): PropertyMembers = match property.referred {
    | NoPropertyReference => property.own
    | PropertyRefersTo(members) => members
  }

  pure def hasType(property: TopProperty, name: str): bool = match property {
    | NoProperty => false
    | HasProperty(given) => resolvedProperty(given).typeOf == OneType(name)
  }

  pure def limitRule(limit: TopProperty): LimitRule = match limit {
    | NoProperty => NoLimit
    | HasProperty(given) => {
      val members = resolvedProperty(given)
      if (members.typeOf != OneType("integer")) NoLimit
      else match members.maximum {
        | Maximum(most) => if (most >= 1) LimitUpTo(most) else AnyLimit
        | NoMaximum => AnyLimit
        | MaximumNotInteger => AnyLimit
      }
    }
  }

  pure def paging(input: PageInput, output: PageOutputSchema): Paging = match output {
    | NoPageOutputSchema => NotPaged
    | PageOutputGiven(given) => {
      val shape = match given.referred {
        | NoShapeReference => given.own
        | ShapeRefersTo(referred) => referred
      }
      if (hasType(input.cursor, "string") and hasType(shape.items, "array") and shape.hasNextCursor) Paged(limitRule(input.limit)) else NotPaged
    }
  }

  pure def pageLimit(rule: LimitRule, wanted: Wanted, gathered: int): LimitSent = match wanted {
    | NoCap => match rule {
      | LimitUpTo(most) => SendsLimit(most)
      | AnyLimit => KeepsLimit
      | NoLimit => KeepsLimit
    }
    | Cap(total) => match rule {
      | LimitUpTo(most) => SendsLimit(if (total - gathered < most) total - gathered else most)
      | AnyLimit => SendsLimit(total - gathered)
      | NoLimit => KeepsLimit
    }
    | GivenLimit => KeepsLimit
  }

  pure def isReached(rule: LimitRule, wanted: Wanted, gathered: int): bool = match wanted {
    | Cap(total) => rule != NoLimit and gathered >= total
    | NoCap => false
    | GivenLimit => false
  }

  pure def afterPage(rule: LimitRule, wanted: Wanted, gathered: int, cursor: NextCursor): PageStep =
    if (cursor != NextText or isReached(rule, wanted, gathered)) LastPage else NextPage(pageLimit(rule, wanted, gathered))

  pure val LIST_SEPARATOR: Text = [", "]
  pure val OR_WORD: Text = ["or"]
  pure val AND_WORD: Text = ["and"]
  pure val NAME_SEPARATOR: Text = [", "]
  pure val VALUE_SEPARATOR: Text = ["|"]

  pure def joinedWith(items: List[Text], separator: Text): Text =
    items.foldl({ text: [], first: true }, (joined, each) =>
      { text: if (joined.first) each else joined.text.concat(separator).concat(each), first: false }
    ).text

  pure def joined(items: List[Text], word: Text): Text =
    if (items.length() < 2) joinedWith(items, [])
    else joinedWith(items.slice(0, items.length() - 1), LIST_SEPARATOR).concat([" "]).concat(word).concat([" "]).concat(items[items.length() - 1])

  // The characters of the domains, in the order of their code points.
  pure val CHARACTER_ORDER: List[str] = [
    "-", ".", "0", "1", "2", "3", "4", "5", "6", "7", "8", "9",
    "A", "B", "C", "D", "E", "F", "G", "H", "I", "J", "K", "L", "M", "N", "O", "P", "Q", "R", "S", "T", "U", "V", "W", "X", "Y", "Z",
    "_",
    "a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k", "l", "m", "n", "o", "p", "q", "r", "s", "t", "u", "v", "w", "x", "y", "z",
  ]

  pure def codePoint(c: str): int = CHARACTER_ORDER.indices().fold(-1, (found, i) => if (CHARACTER_ORDER[i] == c) i else found)

  pure def before(a: Text, b: Text): bool = {
    val differ = a.indices().filter(i => i < b.length() and a[i] != b[i])
    if (differ == Set()) a.length() < b.length()
    else {
      val at = smallest(differ, a.length())
      codePoint(a[at]) < codePoint(b[at])
    }
  }

  pure def inCodePointOrder(items: List[a], key: a => Text): List[a] =
    items.foldl([], (sorted, each) => {
      val at = smallest(sorted.indices().filter(i => before(key(each), key(sorted[i]))), sorted.length())
      sorted.slice(0, at).append(each).concat(sorted.slice(at, sorted.length()))
    })

  pure def noNameMessage: Text = ["An output flag has no name."]

  pure def badNameMessage(name: Text): Text =
    ["The output flag "].concat(name).concat([" is not a valid name. Give --<word> or -<letter or digit>."])

  pure def sameAsOutputFlagMessage(name: Text): Text =
    ["The output flag "].concat(name).concat([" has the same name as another output flag."])

  pure def sameAsOtherMessage(name: Text, other: Text): Text =
    ["The output flag "].concat(name).concat([" has the same name as "]).concat(other).concat(["."])

  pure def noValuesMessage(name: Text): Text = ["The output flag "].concat(name).concat([" has no values."])

  pure def badValueMessage(name: Text, values: Text): Text = ["The option "].concat(name).concat([" must be "]).concat(values).concat(["."])

  pure def switchHelp(names: Text, form: Text): Text = names.concat(["  Write "]).concat(form).concat(["."])

  pure def valuesHelp(names: Text, values: Text, meanings: Text): Text =
    names.concat([" <"]).concat(values).concat([">  The form of the output: "]).concat(meanings).concat(["."])

  pure def meaning(value: Text, form: Text): Text = value.concat([" is "]).concat(form)

  pure val TWO_STANDARD_INPUTS_MESSAGE: Text = ["Only one value can come from standard input."]

  pure val STANDARD_INPUT_NOT_TEXT_MESSAGE: Text = ["Standard input is not UTF-8 text."]

  pure def formName(form: Form): Text = match form {
    | Human => ["the human form"]
    | Json => ["JSON"]
  }

  pure val MESSAGES = {
    noName: noNameMessage,
    badName: badNameMessage(["{name}"]),
    sameAsOutputFlag: sameAsOutputFlagMessage(["{name}"]),
    sameAsOther: sameAsOtherMessage(["{name}"], ["{other}"]),
    noValues: noValuesMessage(["{name}"]),
    badValue: badValueMessage(["{name}"], ["{values}"]),
    switchHelp: switchHelp(["{names}"], ["{form}"]),
    valuesHelp: valuesHelp(["{names}"], ["{values}"], ["{meanings}"]),
    meaning: meaning(["{value}"], ["{form}"]),
    twoStandardInputs: TWO_STANDARD_INPUTS_MESSAGE,
    standardInputNotText: STANDARD_INPUT_NOT_TEXT_MESSAGE,
  }

  pure def problemMessage(problem: Problem): Text = match problem {
    | NoName => noNameMessage
    | BadName(name) => badNameMessage(name)
    | SameAsOutputFlag(name) => sameAsOutputFlagMessage(name)
    | SameAsOther(clash) => sameAsOtherMessage(clash._1, [clash._2])
    | NoValues(name) => noValuesMessage(name)
  }

  pure def badValueText(flag: Text, values: List[Text]): Text = badValueMessage(flag, joined(inCodePointOrder(values, v => v), OR_WORD))

  pure def outcomeMessage(outcome: Outcome): Text = match outcome {
    | BadValue(failure) => badValueText(failure.flag, failure.values)
    | Parsed(_) => []
  }

  pure def runMessage(outcome: Run): Text = match outcome {
    | Stops(stop) => badValueText(stop.flag, stop.values)
    | Proceeds(_) => []
  }

  pure def helpLine(flag: OutputFlag): Text = {
    val names = joinedWith(flag.names, NAME_SEPARATOR)
    match flag.kind {
      | Switch(form) => switchHelp(names, formName(form))
      | Values(values) => {
        val sorted = inCodePointOrder(values, value => value._1)
        val meanings = sorted.foldl([], (texts, value) => texts.append(meaning(value._1, formName(value._2))))
        valuesHelp(names, joinedWith(valueNames(sorted), VALUE_SEPARATOR), joined(meanings, AND_WORD))
      }
    }
  }

  pure val JSON_FLAG: Text = ["-", "-", "j", "s", "o", "n"]
  pure val FORMAT_FLAG: Text = ["-", "-", "f", "o", "r", "m", "a", "t"]
  pure val F_FLAG: Text = ["-", "f"]
  pure val TEXT: Text = ["t", "e", "x", "t"]
  pure val JSON: Text = ["j", "s", "o", "n"]
  pure val FLAGS = [
    { names: [JSON_FLAG], kind: Switch(Json) },
    { names: [FORMAT_FLAG, F_FLAG], kind: Values([(TEXT, Human), (JSON, Json)]) },
  ]

  run autoFormTest = all {
    assert(autoForm(true, Map()) == Human),
    assert(autoForm(false, Map()) == Json),
    assert(autoForm(true, Map("CLAUDECODE" -> ["1"])) == Json),
    assert(autoForm(true, Map("CLAUDECODE" -> [" ", "O", "f", "F"])) == Human),
    assert(autoForm(true, Map("CI" -> ["t", "r", "u", "e"])) == Json),
    assert(autoForm(true, Map("CI" -> [])) == Human),
  }

  run namesTest = all {
    assert(isName(JSON_FLAG)),
    assert(isName(["-", "-", "n", "o", "-", "c", "o", "l", "o", "r", "2"])),
    assert(isName(["-", "H"])),
    assert(not(isName(["-", "-", "n", "o", "-"]))),
    assert(not(isName(["-", "-", "a", "-", "-", "b"]))),
    assert(not(isName(["-", "-", "1", "a"]))),
    assert(not(isName(["-", "a", "b"]))),
    assert(not(isName(["j", "s", "o", "n"]))),
    assert(not(isName(END_OF_FLAGS))),
  }

  run problemsTest = all {
    assert(outputProblems(FLAGS, RESERVED_FLAGS) == []),
    assert(outputProblems([{ names: [], kind: Values([]) }], []) == [NoName]),
    assert(outputProblems([{ names: [JSON], kind: Values([]) }], []) == [BadName(JSON), NoValues(JSON)]),
    assert(outputProblems([{ names: [JSON_FLAG, JSON_FLAG], kind: Switch(Json) }], [(JSON_FLAG, "the flag alias --json")])
      == [SameAsOther((JSON_FLAG, "the flag alias --json")), SameAsOutputFlag(JSON_FLAG), SameAsOther((JSON_FLAG, "the flag alias --json"))]),
  }

  run choiceTest = all {
    val x = ["x"]
    all {
      assert(outputChoice(FLAGS, [x, JSON_FLAG, x]) == Parsed({ chosen: ByFlag(Json), rest: [x, x] })),
      assert(outputChoice(FLAGS, [F_FLAG, TEXT, JSON_FLAG]) == Parsed({ chosen: ByFlag(Json), rest: [] })),
      assert(outputChoice(FLAGS, [JSON_FLAG, ["-", "-", "f", "o", "r", "m", "a", "t", "=", "t", "e", "x", "t"]]) == Parsed({ chosen: ByFlag(Human), rest: [] })),
      assert(outputChoice(FLAGS, [JSON_FLAG, END_OF_FLAGS, F_FLAG]) == Parsed({ chosen: ByFlag(Json), rest: [END_OF_FLAGS, F_FLAG] })),
      assert(outputChoice(FLAGS, [END_OF_FLAGS, JSON_FLAG, x]) == Parsed({ chosen: ByFlag(Json), rest: [x] })),
      assert(outputChoice(FLAGS, [END_OF_FLAGS, END_OF_FLAGS, JSON_FLAG]) == Parsed({ chosen: ByDefault, rest: [END_OF_FLAGS, JSON_FLAG] })),
      assert(outputChoice(FLAGS, [END_OF_FLAGS]) == Parsed({ chosen: ByDefault, rest: [] })),
      assert(outputChoice(FLAGS, [["-", "-", "j", "s", "o", "n", "=", "1"]]) == Parsed({ chosen: ByDefault, rest: [["-", "-", "j", "s", "o", "n", "=", "1"]] })),
      assert(outputChoice(FLAGS, [F_FLAG]) == BadValue({ flag: F_FLAG, values: [TEXT, JSON] })),
      assert(outputChoice(FLAGS, [F_FLAG, x, JSON_FLAG]) == BadValue({ flag: F_FLAG, values: [TEXT, JSON] })),
      assert(outputChoice(FLAGS, [["-", "f", "=", "t", "e", "x", "t"]]) == Parsed({ chosen: ByDefault, rest: [["-", "f", "=", "t", "e", "x", "t"]] })),
    }
  }

  run decideTest = all {
    assert(decide(JsonDefault, true, Map(), outputChoice(FLAGS, [])) == Proceeds({ form: Json, rest: [] })),
    assert(decide(AutoDefault, true, Map(), outputChoice(FLAGS, [])) == Proceeds({ form: Human, rest: [] })),
    assert(decide(AutoDefault, true, Map(), outputChoice(FLAGS, [F_FLAG])) == Stops({ exitCode: 3, flag: F_FLAG, values: [TEXT, JSON] })),
  }

  run writtenTest = {
    val text = { typeOf: OneType("string"), mediaType: MediaType("text/plain"), hasContentEncoding: false }
    val plain = { typeOf: OneType("string"), mediaType: NoMediaType, hasContentEncoding: false }
    val bare = { typeOf: NoType, mediaType: NoMediaType, hasContentEncoding: false }
    def own(members) = Given({ own: members, referred: NoReference })
    def referring(members, referred) = Given({ own: members, referred: RefersTo(referred) })
    all {
      assert(written(outputKind(NoOutputSchema), EndsWithValue) == WritesNothing),
      assert(written(outputKind(own(plain)), EndsWithValue) == WritesInForm),
      assert(written(outputKind(own(text)), EndsWithValue) == WritesDocument),
      assert(written(outputKind(own(text)), EndsWithFailure) == WritesInForm),
      assert(written(outputKind(NoOutputSchema), EndsWithCallFailure) == WritesInForm),
      assert(outputKind(own({ ...text, hasContentEncoding: true })) == DocumentOutput("text/plain")),
      assert(outputKind(own({ ...text, typeOf: TypeList(["string", "null"]) })) == OtherOutput),
      assert(outputKind(own({ ...text, typeOf: NoType })) == OtherOutput),
      assert(outputKind(own({ ...text, mediaType: MediaTypeNotText })) == OtherOutput),
      assert(outputKind(referring({ ...bare, mediaType: MediaType("text/csv") }, plain)) == DocumentOutput("text/csv")),
      assert(outputKind(referring(bare, text)) == DocumentOutput("text/plain")),
      assert(outputKind(referring({ ...bare, mediaType: MediaType("text/csv") }, text)) == DocumentOutput("text/csv")),
      assert(outputKind(referring({ ...text, typeOf: TypeList(["string", "null"]) }, plain)) == OtherOutput),
      assert(outputKind(referring({ ...bare, mediaType: MediaTypeNotText }, text)) == OtherOutput),
    }
  }

  run standardInputTest = {
    val text = { typeOf: OneType("string"), mediaType: MediaType("text/plain"), hasContentEncoding: false }
    val plain = { typeOf: OneType("string"), mediaType: NoMediaType, hasContentEncoding: false }
    val bare = { typeOf: NoType, mediaType: NoMediaType, hasContentEncoding: false }
    val object = { typeOf: OneType("object"), mediaType: NoMediaType, hasContentEncoding: false }
    def own(members) = TypedProperty({ own: members, referred: NoReference })
    def referring(members, referred) = TypedProperty({ own: members, referred: RefersTo(referred) })
    all {
      assert(standardInput(own(text)) == ReadsDocument),
      assert(standardInput(own(plain)) == NotRead),
      assert(standardInput(own(object)) == ReadsJson),
      assert(standardInput(own(bare)) == ReadsJson),
      assert(standardInput(own({ ...text, typeOf: TypeList(["string", "null"]) })) == ReadsJson),
      assert(standardInput(referring({ ...bare, mediaType: MediaType("text/csv") }, plain)) == ReadsDocument),
      assert(standardInput(referring(bare, text)) == ReadsDocument),
      assert(standardInput(referring(text, bare)) == ReadsJson),
      assert(standardInput(RepeatedProperty) == NotRead),
      assert(standardInput(ChoiceProperty) == NotRead),
    }
  }

  run pagesTest = {
    val text = { typeOf: OneType("string"), maximum: NoMaximum }
    val array = { typeOf: OneType("array"), maximum: NoMaximum }
    val tenAtMost = { typeOf: OneType("integer"), maximum: Maximum(10) }
    def own(members) = HasProperty({ own: members, referred: NoPropertyReference })
    val page = { items: own(array), hasNextCursor: true }
    val input = { cursor: own(text), limit: own(tenAtMost) }
    all {
      assert(paging(input, PageOutputGiven({ own: page, referred: NoShapeReference })) == Paged(LimitUpTo(10))),
      assert(paging({ ...input, limit: NoProperty }, PageOutputGiven({ own: page, referred: NoShapeReference })) == Paged(NoLimit)),
      assert(paging(input, PageOutputGiven({ own: { ...page, hasNextCursor: false }, referred: ShapeRefersTo(page) })) == Paged(LimitUpTo(10))),
      assert(paging(input, PageOutputGiven({ own: page, referred: ShapeRefersTo({ ...page, hasNextCursor: false }) })) == NotPaged),
      assert(paging({ ...input, cursor: HasProperty({ own: text, referred: PropertyRefersTo(array) }) }, PageOutputGiven({ own: page, referred: NoShapeReference })) == NotPaged),
      assert(paging(input, NoPageOutputSchema) == NotPaged),
      assert(limitRule(own({ typeOf: OneType("integer"), maximum: Maximum(0) })) == AnyLimit),
      assert(pageLimit(LimitUpTo(10), NoCap, 0) == SendsLimit(10)),
      assert(pageLimit(LimitUpTo(10), Cap(13), 10) == SendsLimit(3)),
      assert(pageLimit(LimitUpTo(10), Cap(0), 0) == SendsLimit(0)),
      assert(pageLimit(AnyLimit, NoCap, 0) == KeepsLimit),
      assert(afterPage(LimitUpTo(10), Cap(13), 10, NextText) == NextPage(SendsLimit(3))),
      assert(afterPage(LimitUpTo(10), Cap(13), 13, NextText) == LastPage),
      assert(afterPage(LimitUpTo(10), NoCap, 10, NextNull) == LastPage),
      assert(afterPage(NoLimit, Cap(5), 10, NextText) == NextPage(KeepsLimit)),
    }
  }

  run reservedFlagsTest = assert(RESERVED_FLAGS.foldl([], (names, flag) => names.append(flag._1)) == PROGRAM_FLAGS.concat(RESUME_FLAGS))

  run trimTest = all {
    assert(trim(["<TAB>", " ", "o", "f", "f", "<CR>", "<LF>", "<VT>", "<FF>"]) == ["o", "f", "f"]),
    assert(trim(["<BOM>", "0"]) == ["<BOM>", "0"]),
    assert(trim(["<NEL>", "0"]) == ["<NEL>", "0"]),
    assert(trim(["<LF>"]) == []),
  }

  run joinedTest = all {
    assert(joined([], OR_WORD) == []),
    assert(joined([["a"]], OR_WORD) == ["a"]),
    assert(joined([["a"], ["b"]], OR_WORD) == ["a", " ", "or", " ", "b"]),
    assert(joined([["a"], ["b"], ["c"]], AND_WORD) == ["a", ", ", "b", " ", "and", " ", "c"]),
  }

  run orderTest =
    assert(inCodePointOrder([["b"], ["a", "b"], ["a"], ["B"], ["1", "0"], ["9"]], v => v) == [["1", "0"], ["9"], ["B"], ["a"], ["a", "b"], ["b"]])

  run messageTest = all {
    assert(outcomeMessage(outputChoice(FLAGS, [F_FLAG])) == ["The option ", "-", "f", " must be ", "j", "s", "o", "n", " ", "or", " ", "t", "e", "x", "t", "."]),
    assert(helpLine(FLAGS[1]) == helpLine({ names: [FORMAT_FLAG, F_FLAG], kind: Values([(JSON, Json), (TEXT, Human)]) })),
  }
}
