module verdict {
  pure def negative(marked: bool, passed: bool): bool = marked and not(passed)
  run ordinaryValueTest = assert(not(negative(false, false)))
  run failedCheckTest = assert(negative(true, false))
  var cases: List[{ marked: bool, passed: bool, negative: bool }]
  action init = cases' = [false, true].foldl([], (acc, marked) =>
    [false, true].foldl(acc, (rows, passed) => rows.append({
      marked: marked, passed: passed, negative: negative(marked, passed),
    })))
  action step = cases' = cases
}
