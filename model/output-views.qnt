module outputViews {
  pure def choose(request: str, first: bool, second: bool): str =
    if (request == "json") "full"
    else if (request == "auto")
      (if (first) "first" else if (second) "second" else "full")
    else if ((request == "first" and first) or (request == "second" and second)) request
    else "error"

  run preferredTest = assert(choose("auto", true, true) == "first")
  run fallbackTest = assert(choose("auto", false, false) == "full")
  run explicitTest = assert(choose("first", false, true) == "error")
  run jsonTest = assert(choose("json", true, true) == "full")

  var cases: List[{ request: str, first: bool, second: bool, selected: str }]
  action init = cases' = ["auto", "json", "first", "second", "unknown"].foldl([], (acc, request) =>
    [true, false].foldl(acc, (rows, first) =>
      [true, false].foldl(rows, (out, second) => out.append({
        request: request, first: first, second: second, selected: choose(request, first, second),
      }))))
  action step = cases' = cases
}
