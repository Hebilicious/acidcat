module inputPropertyAudience {
  pure def visible(restricted: bool, listed: bool): bool = not(restricted) or listed
  run unrestrictedTest = assert(visible(false, false))
  run hiddenTest = assert(not(visible(true, false)))
  var cases: List[{ restricted: bool, listed: bool, visible: bool }]
  action init = cases' = [false, true].foldl([], (acc, r) =>
    [false, true].foldl(acc, (rows, l) => rows.append({
      restricted: r, listed: l, visible: visible(r, l),
    })))
  action step = cases' = cases
}
