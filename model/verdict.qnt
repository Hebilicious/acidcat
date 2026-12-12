module verdict {
  pure def exitCode(negative: bool): int = if (negative) 1 else 0
  run ordinaryValueTest = assert(exitCode(false) == 0)
  run failedCheckTest = assert(exitCode(true) == 1)
  var cases: List[{ negative: bool, exitCode: int, isError: bool }]
  action init = cases' = [false, true].foldl([], (rows, negative) => rows.append({
    negative: negative, exitCode: exitCode(negative), isError: negative,
  }))
  action step = cases' = cases
}
