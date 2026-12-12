module accessCases {
  pure val decisions = ["allow", "unauthenticated", "forbidden"]
  pure def requireBoth(a: str, b: str): str = if (a == "allow") b else a
  pure def requireEither(a: str, b: str): str =
    if (a == "allow" or b == "allow") "allow"
    else if (b == "unauthenticated") b else a

  run shortCircuitTest = assert(requireBoth("forbidden", "allow") == "forbidden")
  run alternativeTest = assert(requireEither("forbidden", "unauthenticated") == "unauthenticated")

  var cases: List[{ member: str, editor: str, owner: str, result: str, calls: int }]
  action init = cases' = decisions.foldl([], (acc, m) =>
    decisions.foldl(acc, (members, e) =>
      decisions.foldl(members, (editors, o) => editors.append({
        member: m, editor: e, owner: o,
        result: requireBoth(m, requireEither(e, o)),
        calls: if (m != "allow") 1 else if (e == "allow") 2 else 3,
      }))))
  action step = cases' = cases
}
