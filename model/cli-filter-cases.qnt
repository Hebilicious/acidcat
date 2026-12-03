module cliFilterCases {
  import cliFilters.* from "./cli-filters"

  pure val FIELDS: List[FilterField] = [
    { name: ["b"], accepts: [["t", "r", "u", "e"]] },
    { name: ["n"], accepts: [["1"]] },
    { name: ["p"], accepts: [["e"]] },
    { name: ["s"], accepts: [[], ["1"], ["5"], ["e"]] },
  ]

  pure val FIELD_PARTS: List[Text] = [[], ["b"], ["n"], ["p"], ["s"], ["z"]]

  pure val OPERATOR_PARTS: List[Text] = [[], ["="], ["!", "="], ["=", "="], ["<"], ["!"]]

  pure val VALUE_PARTS: List[Text] = [
    [],
    ["1"],
    ["5"],
    ["e"],
    ["a", "b"],
    ["t", "r", "u", "e"],
    ["1", ",", "5"],
    ["e", ",", "1"],
    ["1", ","],
    ["e", "=", "1"],
  ]

  pure val ONE_FILTER: List[List[Text]] = FIELD_PARTS.foldl([], (lists, name) =>
    OPERATOR_PARTS.foldl(lists, (byName, op) =>
      VALUE_PARTS.foldl(byName, (byOp, values) => byOp.append([name.concat(op).concat(values)]))))

  pure val SOME_FILTERS: List[Text] = [["p", "=", "e"], ["n", "=", "5"], ["z", "=", "1"], ["n", "!", "=", "1"]]

  pure val TWO_FILTERS: List[List[Text]] = SOME_FILTERS.foldl([], (lists, first) =>
    SOME_FILTERS.foldl(lists, (byFirst, second) => byFirst.append([first, second])))

  var filterFields: List[FilterField]

  var filterCases: List[{ texts: List[Text], read: FiltersRead }]

  action init = all {
    filterFields' = FIELDS,
    filterCases' = [[]].concat(ONE_FILTER).concat(TWO_FILTERS).foldl([], (cases, texts) =>
      cases.append({ texts: texts, read: readFilters(FIELDS, texts) })),
  }

  action step = all {
    filterFields' = filterFields,
    filterCases' = filterCases,
  }
}
