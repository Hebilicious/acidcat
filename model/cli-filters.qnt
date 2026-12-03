// The reading of the values of a filter flag (spec/surfaces/cli.md#filters).
module cliFilters {
  import cliOutput.* from "./cli-output"
  export cliOutput.*

  type FilterField = { name: Text, accepts: List[Text] }

  type Filter = { field: Text, op: Text, values: List[Text] }

  type FilterProblem = { key: str, parts: List[(str, Text)] }

  type FilterRead = OneFilter(Filter) | FilterRefused(FilterProblem)

  type FiltersRead = Filters(List[Filter]) | FiltersRefused(FilterProblem)

  pure val OPERATOR_CHARACTERS: List[str] = ["!", "<", "=", ">", "~"]
  pure val ONE_OF: Text = ["="]
  pure val NONE_OF: Text = ["!", "="]
  pure val FIELD_SEPARATOR: Text = [", "]

  pure def isOperator(c: str): bool = OPERATOR_CHARACTERS.includes(c)

  pure def firstFrom(text: Text, start: int, operator: bool): int =
    range(start, text.length()).foldl(text.length(), (found, i) =>
      if (found == text.length() and isOperator(text[i]) == operator) i else found)

  pure def valuesOf(list: Text): List[Text] =
    list.foldl([[]], (values, c) =>
      if (c == ",") values.append([]) else values.replaceAt(values.length() - 1, values[values.length() - 1].append(c)))

  pure def refused(key: str, text: Text, parts: List[(str, Text)]): FilterRead =
    FilterRefused({ key: key, parts: [("filter", text)].concat(parts) })

  pure def readFilter(known: List[FilterField], text: Text): FilterRead = {
    val start = firstFrom(text, 0, true)
    val end = firstFrom(text, start, false)
    val name = text.slice(0, start)
    val op = text.slice(start, end)
    val given = text.slice(end, text.length())
    val found = known.select(each => each.name == name)
    val names = known.foldl([], (soFar, each) => soFar.append(each.name))
    val values = valuesOf(given)
    val bad = if (found == []) [] else values.select(value => not(found[0].accepts.includes(value)))
    if (start == text.length()) refused("noOperator", text, [])
    else if (op != ONE_OF and op != NONE_OF) refused("otherOperator", text, [("operator", op), ("field", name)])
    else if (found == []) refused("unknownField", text, [("field", name), ("fields", joinedWith(names, FIELD_SEPARATOR))])
    else if (given == []) refused("noValue", text, [("field", name)])
    else if (bad != []) refused("refusedValue", text, [("field", name), ("value", bad[0])])
    else OneFilter({ field: name, op: op, values: values })
  }

  pure def readFilters(known: List[FilterField], texts: List[Text]): FiltersRead =
    texts.foldl(Filters([]), (read, text) => match read {
      | FiltersRefused(_) => read
      | Filters(found) => match readFilter(known, text) {
        | OneFilter(one) => Filters(found.append(one))
        | FilterRefused(problem) => FiltersRefused(problem)
      }
    })

  run readFiltersTest = {
    val n = ["n"]
    val p = ["p"]
    val known = [{ name: n, accepts: [["1"], ["2"]] }, { name: p, accepts: [["e"]] }]
    all {
      assert(readFilters(known, []) == Filters([])),
      assert(readFilters(known, [["n", "=", "1", ",", "2"]]) == Filters([{ field: n, op: ONE_OF, values: [["1"], ["2"]] }])),
      assert(readFilters(known, [["p", "!", "=", "e"], ["n", "=", "1"]]) ==
        Filters([{ field: p, op: NONE_OF, values: [["e"]] }, { field: n, op: ONE_OF, values: [["1"]] }])),
      assert(readFilters(known, [["n", "1"]]) == FiltersRefused({ key: "noOperator", parts: [("filter", ["n", "1"])] })),
      assert(readFilters(known, [["n", ">", "=", "1"]]) ==
        FiltersRefused({ key: "otherOperator", parts: [("filter", ["n", ">", "=", "1"]), ("operator", [">", "="]), ("field", n)] })),
      assert(readFilters(known, [["z", "=", "1"]]) ==
        FiltersRefused({ key: "unknownField", parts: [("filter", ["z", "=", "1"]), ("field", ["z"]), ("fields", ["n", ", ", "p"])] })),
      assert(readFilters(known, [["n", "="]]) == FiltersRefused({ key: "noValue", parts: [("filter", ["n", "="]), ("field", n)] })),
      assert(readFilters(known, [["n", "=", "1", ",", "5"]]) ==
        FiltersRefused({ key: "refusedValue", parts: [("filter", ["n", "=", "1", ",", "5"]), ("field", n), ("value", ["5"])] })),
      assert(readFilters(known, [["n", "=", "1", ","]]) ==
        FiltersRefused({ key: "refusedValue", parts: [("filter", ["n", "=", "1", ","]), ("field", n), ("value", [])] })),
      assert(readFilters(known, [["n", "=", "5"], ["z", "=", "1"]]) ==
        FiltersRefused({ key: "refusedValue", parts: [("filter", ["n", "=", "5"]), ("field", n), ("value", ["5"])] })),
      assert(readFilters(known, [["p", "=", "e", "=", "1"]]) ==
        FiltersRefused({ key: "refusedValue", parts: [("filter", ["p", "=", "e", "=", "1"]), ("field", p), ("value", ["e", "=", "1"])] })),
    }
  }
}
