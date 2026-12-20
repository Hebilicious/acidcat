module cliFlagSetsCases {
  import cliFlagSets.* from "./cli-flagsets"

  pure val VALIDATION_INPUTS: List[FlagSetValidation] = [
    VALID_BASE,
    { ...VALID_BASE, hasPrimary: true, primaryInProps: true, primaryRequired: true },
    { ...VALID_BASE, inTarget: false },
    { ...VALID_BASE, propVisible: false },
    { ...VALID_BASE, isObjectWithProps: false },
    { ...VALID_BASE, hasForbiddenChild: true },
    { ...VALID_BASE, hasPrimary: true },
    { ...VALID_BASE, hasPrimary: true, primaryInProps: true },
    { ...VALID_BASE, hasPrimary: true, primaryInProps: true, primaryRequired: true, primaryIsBool: true },
    { ...VALID_BASE, hasCollision: true },
    { ...VALID_BASE, inAliasArguments: true },
  ]

  pure val RUNTIME_INPUTS: List[FlagSetRuntime] =
    [false, true].foldl([], (a, topRequired) =>
      [false, true].foldl(a, (b, hasRequiredChild) =>
        [false, true].foldl(b, (c, requiredChildGiven) =>
          [false, true].foldl(c, (d, optionalChildGiven) =>
            [false, true].foldl(d, (out, stdinRequested) =>
              out.append({
                topRequired: topRequired,
                hasRequiredChild: hasRequiredChild,
                requiredChildGiven: requiredChildGiven,
                optionalChildGiven: optionalChildGiven,
                stdinRequested: stdinRequested,
              }))))))

  var validationCases: List[{ input: FlagSetValidation, valid: bool, reason: str }]
  var runtimeCases: List[{ input: FlagSetRuntime, result: FlagSetRuntimeResult }]

  action init = all {
    validationCases' = VALIDATION_INPUTS.foldl([], (acc, input) =>
      acc.append({ input: input, valid: isValidFlagSet(input), reason: validationReason(input) })),
    runtimeCases' = RUNTIME_INPUTS.foldl([], (acc, input) =>
      acc.append({ input: input, result: evaluateRuntime(input) })),
  }

  action step = all {
    validationCases' = validationCases,
    runtimeCases' = runtimeCases,
  }
}
