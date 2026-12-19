# Agent instructions

This repository contains the AcidCat specification and its packages. Read [README.md](README.md), [spec/README.md](spec/README.md) and [packages/README.md](packages/README.md) first.

The `.local/` directory contains private notes. It is not part of the repository. Never copy its contents, or the names in it, into a tracked file.

## Principles

- **One catalog, many targets.** The catalog is the contract. Each surface serves it to the clients of a target. The catalog is checked at build time. Implementations do not read it at run time.
- **No way around the catalog.** When a feature of a program does not fit the catalog, change AcidCat until it fits. Never keep or add a way around the catalog.
- **Language-neutral.** The specification does not depend on a language. The TypeScript packages are a reference implementation, not the product. Describe them as one implementation among possible others. A core in another language follows the specification and passes `acid-cat conform`.
- **Simple and permissive.** Require only what clients must rely on. Recommend the rest.
- **No drift between cores.** Each core has the same features, in its own style. A change that adds or changes a feature of one core changes every core in the same pull request or stack, with tests and with the example of each core. A request for one core is a request for every core. Never propose, plan or leave a feature in one core only, and never ask whether the other cores need it.
- **Serve each kind of user fully.** When users want different things, give each group a complete package in their own style. Do not make one package that is a compromise. For example: one core in Effect, and one core in plain TypeScript.
- **Precise vocabulary.** Use the terms in [spec/README.md](spec/README.md#vocabulary) with exactly those meanings. Add a term there before you use it.
- **Clear names.** Each package has the name `acid-cat`, `@acid-cat/…` or `acid-cat-…`. The name tells what the package is.
- **One canonical form.** All tools and libraries write a catalog in [canonical form](spec/catalog.md#canonical-form). A change to this form changes all catalog libraries, the Pkl module, the command line and the test files in the same commit.

## Writing style

- The repository is standalone. Write each document so that a new reader understands it without other context.
- Describe what is true now. Do not write history, changes, or plans for a person ("now", "no longer", "the user decided"). Put plans in a "Roadmap" section.
- Use Simplified Technical English (ASD-STE100): short sentences, one topic in each sentence, active voice, simple words, and the same word for the same thing.
- Use RFC 2119 words only for requirements.
- Do not write "we", "our" or "us". Address the reader, or tell what is true: "Use Pkl", not "We recommend Pkl".
- Keep library names (Effect, XState, Vue) out of the core specification. They can be in surfaces and in packages.

## Plan

Each core MUST pass `acid-cat conform`. Each core runs it in its tests.

When a design decision is made for something that does not exist yet, build it. Do not only record it. At the end of each piece of work, tell what was asked and is not done, and why.

## Rules

- Each package is a Moon project with a `test` task. List it in `.moon/workspace.yml`. Add each TypeScript package to `pnpm-workspace.yaml`.
- Each Node dependency comes from the `catalog:` in `pnpm-workspace.yaml`. Never put a version in a `package.json`.
- proto installs the tools (`.prototools`). Moon runs the operations.
- spec-ts holds only the data and pure functions of the specification. Runtime code, such as servers and I/O, goes in the cores.
- After a change to `packages/`, `schemas/` or `examples/`, run `moon run examples`, then `moon run verify`. Commit the JSON files that change.
- Prefer a source for each catalog (`*.acidcat.json`): a Pkl module, or the code that writes it. When a catalog has a source, never change its JSON by hand: change the source, and write the JSON again. Write JSON by hand only when there is a reason, for example the test inputs of the tools that read JSON catalogs, such as the catalogs that `acid-cat check` must reject.
- A rule or a fact that more than one core shares lives in [`model/`](model/README.md). Change the model first, run `moon run model:generate`, then change each core until its case test passes. Never change a generated file by hand.
- Never trick the linter or any other check. Fix the error. If you cannot fix it, report it.
- TypeScript passes `moon run lint`: no type assertions (only `as const`), no non-null assertions, no `any`, no `@ts-ignore`, and `@ts-expect-error` only for a negative type test. Never turn a check off: do not add `oxlint-disable` comments, and do not change `.oxlintrc.json` or `tsconfig.base.json` to make code pass. Check data that is not trusted at run time, and make the types flow from it. A type guard checks at run time everything that its type claims.
- Write a comment only for what the code cannot say, such as the behavior of a runtime or a protocol. Before review, run [`no-comments`](.agents/skills/no-comments/SKILL.md) on the change.
- A capability description says what it does, and an event description says what happens and when, in one sentence. It does not repeat the audience, the schemas or the failures.
- Fix the cause of a problem, not its symptom.
- Never raise a performance or size budget in a test to make a change pass. Fix what caused the growth, or ask the user before changing the budget.
- Commits have no AI attribution.
- Each published package has the license file of the repository, and a task in `moon run verify` that builds or packages it the way that its registry receives it.
- A feature reaches every surface of the examples: each API in `examples/` uses it, with a test. Do not list a surface as not done because no one named it.
- The skill [`skills/acid-cat`](skills/acid-cat/SKILL.md) tells agents how to build with AcidCat. When a change adds or changes a rule of the catalog, a core, a surface or a command of `acid-cat`, change the skill in the same pull request. `gh skill publish --dry-run .` validates it.
- When a change adds or changes a feature that a user of AcidCat sees, update each document that describes that feature, in the same pull request: the root [README.md](README.md) (its overview of the surfaces, the packages and the roadmap), the README of each package that the change touches, the README of each example that uses the feature, the pages of the site that describe the feature (`site/content/docs/` and `site/content/examples/`; find them with `grep -rn` on the names that the change adds or changes), and the skill. A new feature that the root README does not mention is not done. Keep each entry in the root README (`Features` and `Roadmap`) to one short sentence with links to the specification, package README, or example.
- When a feature changes a surface or a core, search `site/content/index.vue` and `site/src/` as well as the docs. Update the homepage text, figures, examples and Markdown for agents. Use the same data for each list of surfaces or cores.
- Before review of a site change, open the built site at desktop and phone widths. Select the affected tabs and check that their text fits. Follow affected links in “On this page” and check that the first click leaves the heading below the fixed header. Never hand off a site change without a deploy preview of the latest commit. Open the preview, verify the change and include its URL in the handoff. After the merge, verify the change on [the deployed site](https://acidcat.hebilicious.workers.dev/).
- Release by merging the Kazix release pull request (`kazix-release/main`). Do not change a version or a `CHANGELOG.md` by hand. See [Publishing](packages/README.md#publishing).

## Testing

- **One owner per guarantee.** Each guarantee has one check that owns it. Do not add a second test for a path that an existing check already owns.
- **Write a shared check once.** A shared check runs on every implementation through a boundary that does not depend on the language: a protocol surface (`acid-cat conform`), the catalog JSON, a model in [`model/`](model/README.md), or a shared driver. Every public protocol surface feature MUST add its check in `acid-cat conform` so external implementations are verified too; reserve private [`packages/core-suite`](packages/core-suite/README.md) for contributor-only language-surface, cross-language interop, and broken-fixture harnesses, never as a substitute for `acid-cat conform`.
- **Check stateful protocols against TLA+ lifecycle models.** Every protocol surface in `acid-cat conform` that runs sessions, calls, subscriptions, leases, or webhooks MUST record traces checked with `everystate` against [`model/lifecycle/`](model/README.md#lifecycle-models). When a new stateful protocol adds lifecycle rules that existing models do not cover, extend an existing model or add a new TLA+ lifecycle model with its broken variants in the same pull request or stack.
- **Keep the explorer current.** When a change adds or changes a cross-core CLI outcome, surface operation, lifecycle rule, or catalog rule, update [`explore/`](explore/README.md) in the same pull request or stack so the Ephyra explorer exercises it.
- **Own tests cover only AcidCat code that exists in one implementation.** A package's own tests cover only code that no shared check reaches, such as startup failures, parser rules, or a core's own language bindings. Never test third-party or platform code, and never repeat a behavior that a shared check owns. Each API in `examples/` tests its own mount and use of the application.
- **Model-based testing is for TypeScript-only stateful internals.** Use XState and `@xstate/test` selectively for stateful code that no cross-core check reaches, such as client pools, internal socket or subscription buffers, and virtual-clock timers. Put pure state-machine definitions in `<domain>.model.ts` and their drivers and tests in `<domain>.test.ts`. Keep cross-core protocol rules in [`model/`](model/README.md) and `acid-cat conform`, and do not duplicate a TLA+ lifecycle model in XState.
- **A deletion is proven, one assertion at a time.** Every pull request that deletes a test assertion includes a [Deletion record](#deletion-record) in the pull request body.
- **A bug found has one permanent owner.** Promote each found bug into the shared check that owns its guarantee. Do not keep a second regression copy.

### Deletion record

Put a `## Deletion record` section with a table in the pull request body whenever a pull request deletes a test assertion. Add one row for each deleted assertion, with these four columns:

| Column | Content |
| --- | --- |
| **Rule** | The specification rule or guarantee that the deleted assertion checked. |
| **Entry point** | The boundary or surface through which the check exercises the behavior. |
| **Staying assertion** | The exact owning check and assertion that remains. |
| **Fault detected** | One specific fault that the staying assertion catches through the same entry point. |

## Verification

Verify each change against what it must do. Do not hunt for edge cases until a reviewer finds nothing: a new reviewer always finds a new edge case, and each fix adds code that the next reviewer attacks.

1. **Acceptance checks first.** Before you write code, write down what done means as checks that run: conform checks, tests, or commands with the output that they must give. Each check comes from what the user asked for, or from a rule of the specification. Check each expected output in an acceptance check against the specification before you give it to an implementer or a verifier. Two checks apply to each change: the change adds no duplication, and a change that deletes a test assertion has a complete [Deletion record](#deletion-record) whose staying assertions fail on the named faults.
2. **Design before code.** For a change that crosses a function boundary or more than one core, sketch at least two designs that differ in their shape, not in details. Choose the design that each core can serve in its own style with the least code. A design that makes a core fight its own library is the wrong design.
3. **Verify against the checks.** An agent that did not write the code runs the change as a user would, on the parent commit and on the head, and gives `PASS`, `PASS+NOTES` or `FAIL` for each check. Check that the linter reads all changed code it should check. Report any bypass as `FAIL`. Green CI is not a verdict.
4. **An adversarial pass, only when the change needs it.** This step is optional. Not every change needs this level of review: the verifier of step 3 is enough for most changes. Each loop of review finds less than the loop before it, so do not add review loops on top of review loops. When you run it, give the diff, the specification and what the user asked for to a panel of two or three different models, in parallel and one time. Each reviewer tries to break the change. A finding has the command that it ran, the output, and how that output breaks what the user asked for. Leave out style, and risks that need a future change. When two models find the same failure, it is likely real.
5. **Triage each finding.** Fix it, or dismiss it with a reason. Dismiss a finding that needs an unusual setup that no user is likely to have. A finding that needs a new rule in the specification must name the client that relies on that rule ("Simple and permissive"). Then check only the diff of the fixes, one time.
6. **Attack the premise.** When two fixes rest on the same premise, stop. Write the premise down, and test it before you write another fix. Often the design is wrong, not the code.
7. **Encode what repeats.** When the same manual step or the same fix comes back, make a script, a test, a lint rule or a Moon task do it. When you find a fix that stops a problem from coming back, make it in its own pull request, as a layer of the stack of the work, and list it in the hand-off. Do not end with it as a suggestion.
8. **Hand off.** Before the hand-off, run [`razor`](.agents/skills/razor/SKILL.md) on the whole change. Then hand off the pull request with the result of each check, each finding, what you fixed or dismissed and why, and the `razor` counts. List each document that the change updates, and the search you ran over the README files, `site/content/` and `skills/` to find them, or say why none needed it.

Give each round of work to a new subagent, with the full scope in its brief: what the user asked for, the acceptance checks, the earlier findings, and the branch. Give the verifier every verification failure encountered during implementation, even if a later run passed. The verifier must report these failures. Include them in the hand-off. State what failed and how it was resolved or why it remains open. Do not add work to a subagent that already returned.

## Branches and pull requests

- Never work directly on `main`. GitHub blocks pushes to `main`. Changes go in through a pull request that is merged with a squash merge.
- Each issue or task gets its own branch and its own worktree in `.worktrees/<branch>`. Create it from `main` with `git worktree add .worktrees/<branch> -b <branch> main`, and do all the work in that worktree. Keep the main worktree as you found it.
- When you start a subagent, tell it which branch and worktree it uses: the parent's, or a new one that you name. The subagent does not choose.
- Commit titles and pull request titles are semantic: `type(scope): subject`, for example `fix(catalog): reject duplicate ids`. The types are `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore` and `revert`. The scope is required. Add `!` after the scope for a breaking change. The `semantic` check (`scripts/check-semantic.sh`) enforces this. The pull request title becomes the commit subject on `main`. See [Publishing](packages/README.md#the-release-pull-request).
- Push the branch and open a pull request against `main` with `gh pr create --base main --head <branch>`. The body of a pull request for an issue ends with the line `Refs: <issue id>`, as the skill [`quadratique`](.agents/skills/quadratique/SKILL.md) tells.
- When a change is too large for one pull request, use `gh stack` (see `.agents/skills/gh-stack`): one branch and one pull request for each layer, in one worktree. Use it when the work splits into layers that a reviewer can read one at a time.
- When a feature spans multiple cores, split it into CI-green stack layers so each pull request stays reviewable on its own: (1) specification, shared `model/` facts, and the TypeScript cores (`spec-ts`, `shared-ts`, `core-ts`, `core-effect`), (2) `core-go`, (3) `core-rust`, and (4) `acid-cat conform`, `core-suite`, `examples/`, documentation, site, and skill (keeping new `conform` assertions in the final layer so every intermediate pull request stays CI-green across all cores).
- A branch that starts from another unmerged branch is a layer of a stack: use `gh stack`. Never open a pull request to `main` that holds the commits of another open pull request.
- Before you hand off a pull request, verify it as [Verification](#verification) tells.
- A human reviews each pull request. Hand off the pull request URL. Merge only after the human accepts the work, or when the human explicitly says to merge without review.
- Each session owns its own branch. Do not push to, rebase or merge a branch that another session owns.
- The session that merges a branch makes CI pass on it. Rebase on `main`, fix what fails, and merge only when every required check is green. Never skip or weaken a check to make it pass.
- To bring a branch up to date with `main`, rebase it and push it with `--force-with-lease`. Do not use `gh pr update-branch`: it adds a merge commit, and the `semantic` check rejects the title of that commit. Push only when `git status` shows no rebase in progress.
- Merge a stack with `gh stack merge <top pull request> --yes --squash`. GitHub does not merge one pull request of a stack by itself, and does not change its base.
- "Merge" means the work is on `main` both locally and on `origin`: merge the pull request and pull `main`. It is one step: never stop halfway, and never ask whether to do the second half. `main` and `origin/main` are always the same commit: check before reporting a merge as done, and if you find them apart, pull.
- After the merge, remove the worktree with `git worktree remove .worktrees/<branch>`.

We use Quadratique for issues: every task is an issue there. Use the `quadratique` skill (`.agents/skills/quadratique/SKILL.md`) for anything about tasks.
