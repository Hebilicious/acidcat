module httpRefresh {
  pure def status(id: str, role: str): int =
    if (id == "mixed.public") 200
    else if (id == "mixed.limited") 429
    else if (role == "") 401
    else if (id == "mixed.admin" and role != "admin") 403
    else 200

  type Case = { id: str, initial: str, refreshed: str, retry: bool, hooks: int, statuses: List[int] }
  pure def attempt(id: str, initial: str, refreshed: str, retry: bool): Case = {
    val first = status(id, initial)
    val ask = first == 401
    { id: id, initial: initial, refreshed: refreshed, retry: retry,
      hooks: if (ask) 1 else 0,
      statuses: if (ask and retry) [first, status(id, refreshed)] else [first] }
  }

  run onceTest = assert(attempt("mixed.me", "", "", true).statuses == [401, 401])
  run declineTest = assert(attempt("mixed.me", "", "user", false).statuses == [401])
  run forbiddenTest = assert(attempt("mixed.admin", "user", "admin", true).hooks == 0)

  var cases: List[Case]
  action init = cases' = [
    attempt("mixed.me", "", "user", true),
    attempt("mixed.me", "", "", true),
    attempt("mixed.admin", "", "admin", false),
    attempt("mixed.admin", "", "user", true),
    attempt("mixed.admin", "user", "admin", true),
    attempt("mixed.public", "", "user", true),
    attempt("mixed.limited", "", "user", true)
  ]
  action step = cases' = cases
}
