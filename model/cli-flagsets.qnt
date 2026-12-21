// The validation, pre-stdin check, and object reconstruction rules of options.cli.flagSets (spec/surfaces/cli.md#flag-sets).
module cliFlagSets {
  type FlagSetValidation = {
    inTarget: bool,
    propVisible: bool,
    isObjectWithProps: bool,
    hasForbiddenChild: bool,
    hasPrimary: bool,
    primaryInProps: bool,
    primaryRequired: bool,
    primaryIsBool: bool,
    hasCollision: bool,
    inAliasArguments: bool,
  }

  type FlagSetRuntime = {
    topRequired: bool,
    hasRequiredChild: bool,
    requiredChildGiven: bool,
    optionalChildGiven: bool,
    stdinRequested: bool,
  }

  type FlagSetRuntimeResult = {
    outcome: str,
    exitCode: int,
    readsStdin: bool,
    includeProperty: bool,
  }

  pure def validationReason(v: FlagSetValidation): str =
    if (not(v.inTarget)) "not-in-target"
    else if (not(v.propVisible)) "property-missing"
    else if (not(v.isObjectWithProps)) "not-object-with-properties"
    else if (v.hasForbiddenChild) "forbidden-child"
    else if (v.hasPrimary and not(v.primaryInProps)) "primary-missing"
    else if (v.hasPrimary and not(v.primaryRequired)) "primary-not-required"
    else if (v.hasPrimary and v.primaryIsBool) "primary-boolean"
    else if (v.hasCollision) "collision"
    else if (v.inAliasArguments) "alias-argument"
    else "ok"

  pure def isValidFlagSet(v: FlagSetValidation): bool =
    validationReason(v) == "ok"

  pure def evaluateRuntime(r: FlagSetRuntime): FlagSetRuntimeResult = {
    val provided = (r.hasRequiredChild and r.requiredChildGiven) or r.optionalChildGiven
    val missingRequired = r.hasRequiredChild and not(r.requiredChildGiven) and (r.topRequired or provided)
    if (missingRequired) {
      outcome: "missing-required",
      exitCode: 3,
      readsStdin: false,
      includeProperty: false,
    } else if (provided) {
      outcome: "object",
      exitCode: 0,
      readsStdin: r.stdinRequested,
      includeProperty: true,
    } else if (r.topRequired) {
      outcome: "empty-object",
      exitCode: 0,
      readsStdin: r.stdinRequested,
      includeProperty: true,
    } else {
      outcome: "omit",
      exitCode: 0,
      readsStdin: r.stdinRequested,
      includeProperty: false,
    }
  }

  pure val VALID_BASE: FlagSetValidation = {
    inTarget: true,
    propVisible: true,
    isObjectWithProps: true,
    hasForbiddenChild: false,
    hasPrimary: false,
    primaryInProps: false,
    primaryRequired: false,
    primaryIsBool: false,
    hasCollision: false,
    inAliasArguments: false,
  }

  run validationTest = all {
    assert(isValidFlagSet(VALID_BASE)),
    assert(isValidFlagSet({ ...VALID_BASE, hasPrimary: true, primaryInProps: true, primaryRequired: true })),
    assert(validationReason({ ...VALID_BASE, inTarget: false }) == "not-in-target"),
    assert(validationReason({ ...VALID_BASE, propVisible: false }) == "property-missing"),
    assert(validationReason({ ...VALID_BASE, isObjectWithProps: false }) == "not-object-with-properties"),
    assert(validationReason({ ...VALID_BASE, hasForbiddenChild: true }) == "forbidden-child"),
    assert(validationReason({ ...VALID_BASE, hasPrimary: true }) == "primary-missing"),
    assert(validationReason({ ...VALID_BASE, hasPrimary: true, primaryInProps: true }) == "primary-not-required"),
    assert(validationReason({ ...VALID_BASE, hasPrimary: true, primaryInProps: true, primaryRequired: true, primaryIsBool: true }) == "primary-boolean"),
    assert(validationReason({ ...VALID_BASE, hasCollision: true }) == "collision"),
    assert(validationReason({ ...VALID_BASE, inAliasArguments: true }) == "alias-argument"),
  }

  run runtimeTest = all {
    assert(evaluateRuntime({ topRequired: false, hasRequiredChild: true, requiredChildGiven: false, optionalChildGiven: false, stdinRequested: true }) ==
      { outcome: "omit", exitCode: 0, readsStdin: true, includeProperty: false }),
    assert(evaluateRuntime({ topRequired: false, hasRequiredChild: true, requiredChildGiven: false, optionalChildGiven: true, stdinRequested: true }) ==
      { outcome: "missing-required", exitCode: 3, readsStdin: false, includeProperty: false }),
    assert(evaluateRuntime({ topRequired: false, hasRequiredChild: true, requiredChildGiven: true, optionalChildGiven: false, stdinRequested: true }) ==
      { outcome: "object", exitCode: 0, readsStdin: true, includeProperty: true }),
    assert(evaluateRuntime({ topRequired: true, hasRequiredChild: false, requiredChildGiven: false, optionalChildGiven: false, stdinRequested: false }) ==
      { outcome: "empty-object", exitCode: 0, readsStdin: false, includeProperty: true }),
    assert(evaluateRuntime({ topRequired: true, hasRequiredChild: true, requiredChildGiven: false, optionalChildGiven: false, stdinRequested: true }) ==
      { outcome: "missing-required", exitCode: 3, readsStdin: false, includeProperty: false }),
  }
}
