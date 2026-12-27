# Spec reference

The spec format, the generated code and the code built on it. The procedure
is [AGENTS.md](AGENTS.md); the stages of
`pnpm check` are [below](#stages-of-pnpm-check).

Paths under `packages/vibestack/`, `examples/`, `template/`, and `selftest/` name
files of the [vibestack repository](https://github.com/SlopDotCash/vibestack), which
the installed package does not ship. There, "the order example" is
`examples/order/spec/index.md` and "the tracker example" is
`examples/dashboard/spec/tracker.md`. In the starter template (`template/`),
`template/spec/index.md` links to `template/spec/app/index.md`, the hello world in
`template/apps/app` (`template/apps/app/README.md`) — scaffolded to `spec/index.md`,
`spec/app/index.md`, and `apps/app` in a project created by `create-vibestack`.

## Stages of `pnpm check`

| Stage | Checks | Skipped when |
|---|---|---|
| `model` | each spec parses, and its Quint typechecks | never |
| `always` | `always` rules and laws hold on simulated traces; `leadsTo` rules on fair runs | the spec is not a valid model |
| `sometimes` | each `sometimes` goal is reached, and each event happens in some simulated state | the model is invalid, or simulation stopped at an `always` failure |
| `replay` | the generated TypeScript agrees with Quint on the simulated traces | as `sometimes` |
| `types` | the `vibelang` compiler checks `src/`, the tests and `gen/` | a stage above failed; without a `tsconfig.json` it passes as skipped only when there is no `src/` or `test/` |
| `proof` | Dafny proves each unit's obligations, or `spec/lock.json` records them as simulated only | a stage above `types` failed; it runs beside `types` |
| `tests` | the package's [tests](AGENTS.md#tests) pass, each cites a story or rule the spec has and reaches past `gen/`, and its drivers import `gen/` as types only | a stage above failed |
| `traces` | the application, through its drivers, `driver:` programs and recorded traces, agrees with the spec ([Conformance](#conformance)) | a stage above failed |
| `explore` | Bombadil explores the package's page, served by its `start` or `dev` script, and the properties of `test/bombadil.ts`, or Bombadil's defaults, hold in every state it reaches ([Exploring the page](#exploring-the-page)) | a stage above failed; a `-` line on a platform Bombadil has no executable for |
| `review` | every story, rule and contract changed since `spec/lock.json` was recorded; without sign-off a check that passes everything else records it ([Review](#review)) | never |
| `prototype` | Studio notes are resolved and prototype and interface [story links](#story-links) resolve to the model, source and journeys | no notes, prototype pages or bindings |

Types and proofs start once every model is valid, and run while the simulations do; they are reported only if every simulation passed, and otherwise finish unreported before the check returns. Tests, traces and explore wait for all three.

### Story links

One story has one address, the project-relative spec path and its exact `##`
heading. A project with a custom spec directory uses that directory. Put the
address in the prototype and the rendered interface, including HTML served
by the application. In JSX, use a literal or a string literal in braces. For a
control, `data-quint` names a definition introduced in a rule of that story.

```html
<button data-story='spec/index.md, "Story: Check out"' data-quint="submit">Submit order</button>
```

Each HTML page under `prototype/` needs at least one real element with
`data-story`. Comments, script text, metadata, hidden inputs, literal
`display: none` and statically disabled JSX branches do not count. When a
story has both a prototype and a rendered interface, the two must link the
same set of Quint actions. A cited JSX interface or configured exploration
page needs a matching control. Studio opens the linked story from a prototype and shows
the prototype on the story card. Stories in a specs-only owner can use the markup before a shell
exists. Owners implementing that story need a source citation and an active
journey. Keep prototype notes until their edits have been applied. Pending
notes and broken bindings block review recording.

On a marked JSX control, keep `data-quint` in sync with the event you send.
The check compares it with a single literal `type` in a direct `send(event)`,
`dispatch(event)` or `callRpc(role, event)` in an inline handler or JSX
spread. A computed payload, helper or multi-step handler needs a journey
that observes the outcome. Exercise the prototype and the running application
independently, finding each control by accessible name and its exact bindings.

Use `// spec/index.md, "Story: Check out"` in TypeScript, VibeLang, Solidity,
Swift and Kotlin. The exact `###` heading
also works. If several stories use the same rule heading, qualify it with the
story title and ` / `, as in `spec/index.md, "Story: Check out / Payment is bounded"`.
A test title can carry a citation. A string literal used as sample data cannot.
Keep shared headers for journeys that really share a requirement. Place other
citations immediately before or inside their own test.

Run `pnpm exec vibestack qa trace --json` to inspect the graph, or filter its
output with `--story`. The full project is validated even for filtered output.
`qa trace` also checks source and test links on stories without markup. A story
with neither link appears separately. Inspect it against the product scope.
The template and reference examples require a source link and an active
journey for every story. `check --only prototype` runs the markup
checks after model generation. A full `check` also runs the configured proof,
replay, type, test and exploration stages.

In trace JSON each rule carries a requirement `id`, a semantic `hash`,
`references` and `assumptions`. Follow a binding's `requirement` to that
rule. A statically recognized event appears as `dispatch`. Direct rule
citations carry the same requirement ID. A story citation covers the
story as a whole and leaves that field absent.

A successful trace validates links. Its `summary.passing` counts linked
stories with a current automated pass. Read `stories[].qa` for the status,
reason, fingerprint and, when available, the receipt's time, result, branch
and manual flag. `cached` means the automated pass matches this fingerprint.
For `new`, `stale` or `failed` run `qa run --changed` and trace again.
For `uncovered` inspect the missing journey. Trace uses the same branch
fallback as the planner and reads inputs without changing the cache. A
malformed result cannot certify a story.

Each linked test must run. A skipped row of a linked table or parameterized
test leaves the story without a pass even if another row succeeds. Read the
case name in the failure and run it in the environment it needs. If QA
cannot resolve a computed Vitest setup path, it reruns the affected
journeys. Use literal paths inside the project. Rerun `qa run --changed`
and confirm the pass with `qa trace --json`.

`qa plan --json` distinguishes citing `testFiles` from `journeyFiles` with
active registrations. `supportFiles` such as drivers and exploration scripts
are tracked separately. The module's local drivers and recorded traces appear
under `driverFiles` and `traceFiles`. File and line citations identify the code
to update. The selected tests depend on linked prototype and interface files,
source, resolvable local imports at every depth, rules and configuration. `qa run --changed`
checks current results and rechecks the inputs before recording a passing
receipt. A manual record cannot stand in for running an automated test. A
valid address establishes traceability. Only execution can check a handler's
behavior, and model proof covers the obligations reported by the prover.

## Writing a spec

`pnpm exec spec new [<path>]` writes a starter spec that passes every stage but
`review` (`pnpm exec spec --help`).

`check` reads every `spec/**/*.md`, including child directories. A spec may
link to another with `[Payments](./payments/)` or
`[Currency](../shared/currency.md)`. Links organize the spec. `Use` sentences bring
in definitions. An empty index or one containing only navigation links is
valid.

The generated module name is
the path relative to `spec/`, without `.md` or a trailing `/index`, with
slashes replaced by `__`: `spec/index.md` becomes `gen/index.ts`,
`spec/billing/index.md` becomes `gen/billing.ts`, and
`spec/billing/payments.md` becomes `gen/billing__payments.ts`. In a monorepo, `spec/billing/`
belongs to the package `apps/billing` or `packages/billing`, which gets these
modules in its own `gen/` under the same names
([One spec tree](#one-spec-tree)).

````markdown
# Order checkout                         <- title, free text

## Story: Check out                      <- a story

> As a shopper, I want to …              <- the story's text

### Only a non-empty draft can be submitted      <- a rule: one checkable sentence

Submitting freezes the order.            <- the rule's prose, optional

```rules
Check canSubmit(o of Order) when o.status is Draft and o.units is greater than 0.
Compute submit(o of Order) returning Order using { copy of o, status set to Pending }.
```
````

| Line | Means |
|---|---|
| `## …` | a story, or any group of rules. Its text runs to its first `###` |
| `### …` | a rule, keyed `<story> / <heading>` |
| `` ```rules `` | controlled declarations for types, values, checks and functions |
| `` ```quint `` | legacy declarations during migration |
| `` ```formal `` | controlled English that supplies the rule’s definitions |
| any other fence | prose; `##` and `###` inside it are not headings |
| `####`, bold, anything else | prose of the rule or story above |

A fence is three or more backticks or tildes. It closes only on a line of
the same character, at least as long, with nothing after it, so a fence of
four backticks can hold a ```` ```quint ```` example. A fence is Quint when
the first word of its info string is `quint`.

### Writing a rule in controlled English

A `rules` block can describe a complete machine. Keep a declaration on
one line or indent its continuation, including any extra parameter lines
in a `Check` or `Compute` signature. End the declaration with a period.
The compiler keeps every line in place, generates Quint in memory and
passes that model through the usual type, simulation and proof checks.
The rule heading remains its review key. Use one source language per heading.

```rules
Choice Status is one of Draft or Pending.
Record Order has status of Status, units of integer.
Value initial of Order equals { status set to Draft, units set to 0 }.
Check canSubmit(o of Order) when o.status is Draft and o.units is greater than 0.
Compute submit(o of Order) returning Order using
  { copy of o, status set to Pending }.
Check alwaysNonnegative(o of Order) when o.units is at least 0.
```

Use `Kind SecretName means string.` for an alias and `Given reply of
(integer) gives string.` for an opaque function. `Use all of words from
"./words".` imports definitions. `Use tally as T from "./tally".` binds
an alias. Write `T's value` for a qualified name. Use `Let next be …` on
an indented line for a local binding. `Note …` on a separate line documents
the declaration. Quoted strings preserve punctuation and operator words.
A rule can call helpers, select fields, use `List[Name]`, append, fold and
match. The collection and type rules below still apply. Arithmetic uses
`plus`, `minus`, `times`, `divided by` and `modulo`. Use parentheses to make
the order explicit. The existing `always`, `step`, `law`, `sometimes` and
`leadsTo` name conventions select what the checker runs.

Write `x is equal to not(y)` for equality to a negation. The shorter
`x is not(y)` means inequality. In a parameter or field declaration,
`copy of Order` names a value called `copy` of type `Order`. Inside a
record update, `copy of o` copies the fields of `o`.

For a legacy file run `pnpm exec vibestack english spec/index.md`.
It prints a translated copy only after each translated block lowers to
its original lines exactly. Keep the source until you have checked
the copy. For unsupported layouts or syntax, keep the legacy fence under
that heading. Reference [the migration steps](README.md#check-an-older-project-before-upgrading)
before changing installed versions.

A `formal` block owns one action and its guard. Choose it for explicit
field coverage, the refusal policy and clause-level projection. Give it
a permanent ID even when its heading changes. Put types, invariants,
temporal properties and other actions under separate headings.
Free prose still explains why the rule exists.

| Clause | Version 1 | Version 2 |
| --- | --- | --- |
| identity | permanent ID | permanent ID |
| action | record and enum actor | record including List fields, optional enum actor |
| field | unit and bounds, enum or bool | Unsupported |
| input | unit and bounds, enum or bool | int, str, bool or named type |
| guard | unit-aware scalar predicate | predicate, some or no on a list, explicit pure calls |
| update | old-state scalar assignment | old-state assignment or ordered append |
| frame | explicit partition | explicit partition |
| output | none or one value | none |
| refusal | unchanged, no output | unchanged, no output |

For an `Order` record with an enum `Status`, three integer fields, and a
`Role` enum containing `Shopper`, a payment rule can read as follows.

```formal
Rule checkout.payment version 1.
Action pay changes Order as o with actor by of Role.
Field status uses Status.
Field units uses units from 0 to 60.
Field due uses cents from 0 to 300.
Field paid uses cents from 0 to 300.
Input amount uses cents from -9007199254740991 to 9007199254740991.
Allow exactly when by is Shopper and old.status is Pending and amount is greater than 0 cents and amount is at most old.due minus old.paid.
Set paid to old.paid plus amount.
Set status to if old.paid plus amount is old.due then Paid else Pending.
Keep units, due.
Emit nothing.
On refusal keep all and emit nothing.
```

Version 1 reads one sentence per line. Declare every field of the local
record and each input in argument order. The actor comes last as `by`.
Use a local enum, `bool`, or a named integer unit and inclusive bounds
within the safe integer range. The guard requires those bounds and the
predicate after `Allow exactly when`. Use `old.field` for the state before
the action. Each `Set` reads that same state. Name every untouched field
in `Keep`, or use `Keep none.` when every field changes.

Comparisons accept `is`, `is not`, `is less than`, `is at most`,
`is greater than` and `is at least`. Use `plus` and `minus` within one
unit, `if … then … else …` for a choice, and parentheses when combining
`and` with `or`. Attach a unit to every integer literal. An accepted
action can `Emit nothing.` or emit one typed value, for example
`Emit amount.` For this example, declare a named receipt record
`Record Receipt has state of Order, out of List[integer].` in the surrounding
rules so the generators can name the result. The final sentence specifies refusal for the checked
dispatch path. It leaves state unchanged and emits no output.

The compiler resolves names locally, preserves sentence locations in
the generated Quint, and runs the same type, simulation and proof checks
as for a handwritten rule. The review ledger still tracks the story and
heading. A migration or a rename needs review. Existing proof obligations
remain separate. Regeneration uses the accepted source offline.

#### Record actions in version 2

Choose version 2 for a checked record action that needs named inputs,
list queries or an ordered append. Keep a payment rule with units and
inclusive bounds in version 1. The versions have different input domains.
Changing the version number alone does not translate a rule.

For a client with an ordered list of pending edits, a local `view` and an
imported `opAllowed` predicate, a rule can read as follows.

```formal
Rule collaboration.queue version 2.
Action queue changes Client as c.
Input op uses Op.
Allow exactly when call opAllowed(call view(old), input.op).
Set made to old.made plus 1.
Append to pending { seq: old.made plus 1, op: input.op }.
Keep confirmed, seen, online, refusals.
Emit nothing.
On refusal keep all and emit nothing.
```

The local record declares each field using a simple type name or
`List[Name]`. Each input names `int`, `str`, `bool` or a checked type such
as the `Op` sum. An actor, when present, uses `with actor by of Role`
and comes last. Only inputs mentioned by the guard and the state appear
in its signature. Write `old` for the original record, `old.field` for a
field and `input.name` for an input. Integer literals are safe integers
without units. Use the comparisons and grouping above, `if … then … else …`,
`length of`, or a record literal. A `call` names a checked pure helper.
Define helpers in a separate `rules` block. Aliased calls and local helper calls
in modules with opaque functions are outside this grammar.

For an ordered request log, write `no entry in old.log satisfies
(entry.client is input.client and entry.seq is input.seq)` to admit a
fresh key. Use `some` to require a match instead. Give the item a fresh
name and use one scope at a time. Every assignment and append reads the
old state, so the edit above gets the new sequence number exactly once.
Set, append to or keep each field once. A fresh request can append a
negative verdict. A disabled duplicate keeps the whole state. Neither
case emits an output.

Keep effects, opaque assumptions, sample bounds, temporal rules and
fairness declarations in their existing sources. A checked action can
be read back with its ID, declared parameters and frame. Other Quint and
free prose need a separate review. `Bind LemmaScript` requires version 1.

On a failed proof, the related action clauses show the English and
generated Quint locations of its updates, preserved fields and output.
These locations identify the action under review. The reported proof
obligation says which assertion failed. An opaque function and its
assumed laws are listed separately from proved obligations. A temporal
check uses bounded simulation under the named fairness conditions.
Reaching a guard or showing a refusal requires a matching event or
evaluation on a replayable trace.

### Drafting a rule from English

Start with a local record and initial state. Give a new rule its
own heading and write the requirement in prose. For example, an entrance
with a lock could have this spec.

````markdown
# Entrance
## Domain
### State
```rules
Record Gate has locked of boolean, visits of integer.
Value initial of Gate equals { locked set to false, visits set to 0 }.
```

## Story: Enter
### Admission

Allow entry exactly when the gate is unlocked. Count one more visit
on entry and leave the lock unchanged.
````

Select the exact story and rule headings in a file under `spec/`.

```sh
pnpm exec vibestack propose spec/index.md 'Story: Enter / Admission' --request
```

Review the request first. It includes the selected prose and the file's
supported record and enum dictionary. Pipe replacement wording on stdin to
use it instead of the saved prose. Pick a heading with no fenced content.
Use `--local <model:tag>` or `--offline reply.json` as described below.
An offline reply contains the request digest and a `proposal` with
`sentences`, `mappings`, `questions` and `assumptions`. Each sentence is
one complete controlled line. A mapping connects one requirement index
to clause IDs. If the author needs clarification they can return empty
sentence and mapping lists with their questions.

The draft can use local types and the two grammars above. Write helpers
and their calls separately. The compiler inserts the draft in a temporary
copy, checks it with Quint, reads the typed expressions back into canonical
English and lowers that reading again. The result must match the same
action and Quint. Inspect the mappings and assumptions. For saved wording
with no open questions or assumptions, the command returns a confirmation.
Repeat the same command with `--apply <confirmation>` to insert the checked
`formal` block under that rule. The command checks the source and the exact
reading again. It leaves the original requirement and approvals intact.
A different local reply needs another review. To reuse a fixed reply, use
`--offline` for both inspection and application. Replacement text on stdin
must match the saved wording to apply. Run `pnpm check` after saving.
A draft alone provides no evidence about reachable states.

### Reviewing a proposal

Write a controlled block directly to work offline. To explore a change
to an existing version 1 block, open the rule in Studio and choose **Review a proposal**.
The CLI accepts edits for both versions. Studio shows version 2 as a
read-only comparison.
Enter the wording you want and optionally name the allowed components.
Leave both sources empty to see a request for offline review. Select a
locally installed Ollama model by its full tag to ask that model, or paste
a reply. The CLI uses the same request, parser and case checks.

From the order project, try a smaller last payment.

```sh
words='Allow payment exactly when the actor is Shopper and status is Pending and the amount is greater than 0 cents and less than due minus paid.'
printf '%s' "$words" | pnpm exec vibestack propose spec/index.md checkout.payment --components Button,Input --request
```

The request includes an opaque digest, an allowed dictionary, numbered
requirements and a JSON schema. For an offline reply put the digest in
`request` and an object following that schema in `proposal`. Replace
`--request` with `--offline reply.json` and pass the same input. For a
local model use `--local <model:tag>` instead. The CLI connects to
127.0.0.1 on port 11434 by default. Set `--port` to change that port.
Choose a trusted local server. Exclude personal information and secrets.
Only the selected rule, typed terms, named components and requirements
are sent along with formatting instructions. The provider gets no tools.

A version 1 example lists all fields, inputs and `by` in `given`. A version
2 example uses `given.old` for the complete record, `given.input` for the
named inputs and `given.by` for the actor. Omit absent slots. Each case
predicts `allowed`. Use at most 24 cases, lists of up to 64 items, safe
integers and simple strings of up to 256 characters. Use only `""` or
`"sample"` for secret strings. The schema describes supported records,
enums and tagged cases. Unsupported types stop the request. Examples
exercise the original helpers and the guard's own parameters. Edits must
preserve the signature and use only helpers already in the action.

The reviewer sees source ranges, exact proposed sentences, a canonical
reading, questions, stated assumptions, the source digest, model identity
and examples evaluated by Quint. An example concerns that rule in
isolation. Its state may be unreachable. A question, a necessity without
a sufficient condition, or a change without a distinguishing example
stays unresolved. Each changed guard needs a case where permission changes.
Each changed update or output needs a case allowed by both readings where
that field or output changes. Malformed data, invented symbols, stale replies and
incorrect case predictions fail. In wording checks, “not greater than” and
“no more than” mean “at most”, while “not less than” and “no fewer than”
mean “at least”. A bare numeric limit must match the whole quantity, so
“at least 3” cannot match “at least 3 plus 1”. These checks cannot resolve
every subject or scope of a negation. Check every normative phrase yourself.
Even a complete phrase mapping cannot establish what a person intended.
Inspecting a proposal leaves the source and its acceptance unchanged.
The ordinary build, checks and review ledger never call a model.

To review a saved change with its dependencies, use the same inputs with
`review` in place of `propose`. Start with a fresh `--request`. Its digest
also covers the saved spec tree, approval ledger, bound declarations and
story controls. Look at each changed clause and witness in the returned
JSON. A suggested contract annotation is advisory. Run the separate
contract check to evaluate it. Review output can include the original
wording and source clauses. Keep it local and out of logs.

A changed base stops the edit. With `--offline reply.json --rebase`, inspect
the comparison against the saved source, then replace the request digest
in your reply and inspect again. To apply the change, repeat the inspection
with `--apply` and the exact `confirmation` digest you reviewed. Only the
selected English rule changes. Run `pnpm check` and review the
outcome. Reject or cancel with `--reject` or `--cancel` alone. These stateless
decisions leave files intact. Interrupt a running provider request with
Ctrl+C. Compare an action of either version with its typed projection
without invoking a model or editing the spec.

```sh
pnpm exec vibestack review spec/index.md checkout.payment --project
```

A matching projection checks the canonical guard, updates, frame and
output against the compiled action. Clause IDs connect the source lines to
the generated declarations. Keep the source with the model. Quint integers
alone cannot recover unit names. The rule ID, refusal policy and wording
also need source information. Several English sentences can describe the
same action, so the original free prose cannot be reconstructed from
the model. The reviewer decides whether the formal rule captures the intent.

### Comparing a typed contract with a rule

Run `pnpm exec vibestack contract examples/order 'checkout.payment#guard.right.right' 'src/ledger.ts#balance' --json` from the repository root after generating the example. The selector starts at the rule's authorization predicate. Each `left` or `right` selects an operand. This example selects the state expression for the outstanding balance. The function returns precisely that value. Its three postconditions alone admit other answers, so comparison reports a weaker contract and exits unsuccessfully. The JSON records the source lines, resolved clauses, dependency fingerprint, proof results and any demonstrated difference.

For an ongoing check, write `Bind LemmaScript src/ledger.ts#paymentAllowed equals guard.` on its own line in the controlled rule's prose. Use the actual verified file and pure function. The function takes the state, the inputs in declaration order and the actor. A state-only subexpression takes just the state. Use `refines` for the one-way guarantee. The implementation must accept every legal call and guarantee the specified result on that domain. Equality also requires the reverse implications. Both modes require a proof of the body, a concrete input satisfying the preconditions and a compatible result. A missing or duplicate binding target fails the check.

The command uses the initial state and in-domain arguments by default. Supply `--given` with a JSON object containing every state field and argument to exercise a particular boundary. Use `--baseline` with a previous JSON result to catch changed dependencies such as a different invariant under the same name, or missing clauses. A generated edit fails comparison until regeneration. A supported change to a guard equality yields two candidate edits for review. Neither file changes. Recheck after choosing the intended meaning.

The reversible subset covers pure single-return declarations, resolved enum cases, booleans, whole numbers, fields, comparisons, logic and addition or subtraction. A contract may call the generated invariant and the body may call the checked guard. Ghost code, loops, termination measures and unsupported terms require separate verification. Opaque laws remain assumptions. An inconclusive proof cannot establish equality.

The body check also requires intermediate additions, subtractions and
negations to stay in the JavaScript safe integer range on the invariant
domain. This includes the selected expression, the body's calls to its
guard and contract clauses evaluated with the body's answer. A
short-circuit condition can keep arithmetic out of an unexecuted branch.
A proof about mathematical integers alone would miss a rounded sum
whose later subtraction appears to cancel it. This check covers the
selected interface. Verify the invariant and other helpers separately.
A concrete input for the proof shows that the domain is inhabited.
Use a replayed path from the initial state to establish reachability.

### What goes in the Quint blocks

Only types, imports, `pure val`, `pure def` and the `const` of an opaque
function. There is no `var`, no `action`, and no `init` or `step`: the state
machine around your definitions is generated. The role of a definition comes
from its name and signature:

| You write | It is | Generated from it |
|---|---|---|
| `type Order = { … }`, `type Status = A \| B` | the vocabulary | `interface Order`, `type Status = "A" \| "B"` |
| `pure val initial: Order = …` | the initial state; its type is *the state type*. A spec without one is a library | `initial`, `parseState`, and a proof that it satisfies every `always` rule |
| `pure def pay(o: Order, amount: int): Order` | a transition: any `pure def` whose first parameter is the state and that returns the state | `pay(o, amount)`, an `Event` variant `{ type: "pay", amount }`, a case in `step`, `enabled` and `parseEvent`, and proofs that it preserves every rule |
| `pure def canPay(o: Order, amount: int): bool` | the guard of `pay`; takes the state and any subset of its other parameters, matched by name and type | `canPay`, used by `enabled` and `step`. What is proved about `pay` is proved for the cases the guard allows. A guard may call its own transition to look at the result |
| `pure def alwaysPaidWithinDue(o: Order): bool` | a rule that holds in every reachable state | a conjunct of `inv`; simulated and proved |
| `pure def stepNeverGoesBack(before: Order, after: Order): bool` | a rule about every single step | a postcondition on every transition; simulated and proved |
| `pure def stepAuthorized(before: Order, via: str, after: Order): bool` | a step rule that also sees the transition name | a postcondition on every transition |
| `pure def sometimesPaid(o: Order): bool` | a state that must be reachable | a reachability check with a witness trace |
| `pure def refinesL(s: Switch): L::Lamp` | the spec [refines](#refinement) the machine imported as `L` | an obligation on every transition and on `initial`; simulated and proved |
| `pure def leadsToPaid(o: Order, later: Order): bool` | a liveness rule: from every reachable state `o`, every fair run reaches a state `later` that it relates to `o` (`o` itself counts) | a search of simulated traces for a fair run that breaks it ("Liveness", below) |
| `pure def lawTotalIsNotNegative(xs: List[int]): bool` | a law: true for every value of its parameters | a function proved to return `true`, and sampled by the simulator |
| `const hash: (str) => int` | an opaque function: a type and no body. The laws in its rule are assumed of it | see [Opaque functions](#opaque-functions) |
| `type NoteId = str` | a name for a string or an integer | `type NoteId`, which a bare string is and gives, and which no other named string is: in what an event carries, a `SessionId` is not sent for a `NoteId` |
| `pure def isOpen(p: Phase): bool = p == Draft or p == Open` | a predicate on one plain sum | `isOpen`; and, where it holds of some variants and not of others, the type of those, `OpenPhase` (the predicate's name without `is`, then the sum's). In the Effect adapter `isOpen(p)` narrows `p` to it |
| `pure def validGeometry(g: Geometry): bool` | a check: a predicate named `valid…` on one value of a type that is not a plain sum | `validGeometry`, a type guard to `ValidGeometry`, the values it holds of, which no other value passes for ([Checked values](#checked-values)) |
| `pure val holdRoute: Endpoint = { …, machine: reflected }` | an instance of a kind the spec imports | a constant of `gen/<name>.ts`, once it meets every rule of its kind ([Kinds and instances](#kinds-and-instances)) |
| `type SecretCard = str` | a secret: a type named `Secret…` | `type SecretCard`, a brand the program can hold but not read; `check` keeps its values out of every other place ([Secrets](#secrets)) |
| `pure def declassifyLast4(c: SecretCard): str` | the one way out for a secret | a function that takes the brand and returns a public value; review names it |
| `pure val idValues = Set(1, 2, 3)` | what the simulator tries for a parameter named `id`. It must be a set whose elements match the parameter type; any supported Quint is allowed in it | nothing: it never reaches TypeScript |
| `pure val weight_pay = 5` | how often the simulator tries `pay`: a whole number from 1 to 100, times as often as an event of weight 1 (the default). For deep interleavings, such as a message lost, repeated and reordered | nothing |
| `pure val eval_witness_sometimesPaid = (("authorize", 8), ("pay", 8), "finish")` | an example path from `initial` to the named `sometimes` rule | nothing |
| `pure val eval_witness_canPay = (("authorize", 8), ("pay", 8))` | an example path from `initial` whose final transition is guarded by `canPay` | nothing |
| `pure val eval_refuse_canElapse = { elapsed: -1 }` | concrete arguments for a transition guard to refuse in `initial` | nothing |
| `pure val fair_pay = "weak"` or `"strong"` | an assumption for `leadsTo` rules: a fair run does not put `pay` off for ever while its guard keeps allowing it (`"weak"`), or while it allows it again and again (`"strong"`) | nothing |
| `pure val within_leadsToPaid = 3` | a bound for a `leadsTo` rule: every run meets it within 3 events, from 1 to 100 | a search of simulated traces for a run that does not ("Liveness", below) |
| any other `pure val` or `pure def` | a constant or helper | the same constant or function |

Give a `eval_witness_<rule>` for a goal that needs a rare sequence or specific values.
Write each step as a transition name followed by its arguments in
declaration order. A step with no arguments is just its name. For one step,
write that step alone. In a model with senders, add the sender last for a
transition that does not take `by`.

Quint typechecks the arguments and runs the original transitions and their
guards, checking state and step rules until the path reaches the goal or
breaks a rule. A broken rule fails the check. The usual search runs if the
example stops short of the goal.

An `eval_witness_<guard>` uses the same transition syntax. A completed path
shows each fired transition's guard allowed it.

A transition parameter named `by` identifies its sender. It is supplied
separately as `enabled(current, event, by)`
and `step(current, event, by)`; it never comes from `parseEvent`. The shell
must validate the authenticated sender before supplying it. Once any
transition takes `by`, `step`, `enabled` and `Machine.send` take a sender for
every event, and `Machine.send` and `apply` take only one the host's sign-in
made ([Proofs, receipts and senders](#proofs-receipts-and-senders)). In the
generated Dafny it is `by_`, as a proof file's lemma headers spell it.

A helper that takes the state first and returns the state would be taken for
a transition. Give it the state as its second parameter, or return something
smaller.

A transition may return a named record `{ state: State, out: List[Effect] }`.
In that module,
`step` returns that record; state-only transitions and rejected events return
an empty `out`. A step rule may take a final parameter named `out` to inspect
the effects, after the resulting state. The simulator compares those effects
with the generated TypeScript, and the proof checks each such step rule.

Refused, each with a message saying why: the names the generated code, its
harness, the Effect adapter, JavaScript and Quint use for themselves, and
near-misses of the conventions above such as `alwayspaid` or `CanPay`.

### Using one spec from another

Import paths resolve relative to the spec that contains them. For example,
`import currency.* from "../shared/currency"` uses a sibling area's library,
and `import payments as P from "./payments"` uses `payments/index.md`.

- **`import kernel.* from "./kernel"`** takes a library's names as they are.
  A library is a spec with no `initial`: definitions and laws, or a
  *component* such as an account with `canWithdraw` and `withdraw` and no
  state of its own (`selftest/fixtures/account.md` in the vibestack repository,
  used by `bank.md`).
- **`import lamp as L from "./lamp"`** takes any spec under a name, a state
  machine included. A room can then hold two `L::Lamp`s in its state, start
  them from `L::initial`, move them with `L::toggle`, require
  `L::alwaysFlipsAreCounted` of each, and add rules about the pair that
  neither lamp could state (`selftest/fixtures/room.md` in the vibestack
  repository).
- **`import net as N from "./net"`** takes a spec that ships with the tools,
  from their `std/` directory, when the importing spec's directory has no
  `net.md` or `net/index.md`. It is simulated and proved with the specs that
  import it, never reviewed.
  `packages/vibestack/src/std/net.md` is a network that loses, repeats and
  reorders. `selftest/fixtures/ping.md` uses it.

Imports cannot form a circle; navigation links may point back to a parent.

### One spec tree

The repository has one spec tree, at its root, and one check of it.

| Path | Is |
|---|---|
| `spec/index.md` | the product's requirements: an introduction, and a link to each area |
| `spec/<name>/` | the requirements of the package `apps/<name>` or `packages/<name>`, its *owner*, when there is one with no `spec/` of its own. Nothing else says so: the name does |
| `spec/<name>/` with no such package | an area of the root project; its modules stay in the root's `gen/` |
| a package with its own `spec/` | a project of its own, checked on its own: Studio, each example |

`pnpm check` at the root parses, simulates, proves and reviews the whole tree
once, against the one ledger `spec/lock.json`, and does for each owner what
it does for the root's own `src/` and `test/`:

- **`gen/`.** The modules of the owner's specs, and of every spec they
  import, are also written to `<owner>/gen/` under the names they have in the
  root's: `spec/app/index.md` is `apps/app/gen/app.ts`, with
  `app.effect.vibe` and `app.conformance.ts` (its driver's types); `spec/app/cart.md` is
  `app__cart.ts`; a library `spec/shared/money.md` it imports is
  `shared__money.ts`. A package imports only from its own `gen/`. `pnpm gen`
  and `pnpm check` write it too (and `pnpm install` in repositories whose
  `prepare` script runs `spec gen --install`).
- **Stages.** `types`, `tests` and `traces` run in the owner's directory, on
  its `tsconfig.json`, `test` script, `test/drivers/`, `test/traces/` and
  `driver:` scripts;
  its `//@` files under `src/` are proved and their contracts reviewed.
- **Citations** in an owner's code are written from the root, as everywhere:
  `// spec/app/index.md, "A rule"`.

An owner has no `check`, `gen` or `accept` script: the root's are its own.

For an independent owner build, `pnpm gen --owner <name>` reads every spec
in `spec/<name>/` and follows its imports and links to check references, and
writes the same `gen/` artifact that whole-tree generation writes for that
owner.

Projects with non-formal directories under `spec/`, custom package paths,
or multi-target owners configure them in `vibestack.json`
([README.md, "Configuration"](README.md#configuration)):

- **`spec.exclude`**: subdirectories relative to `spec/` ignored by formal
  parsing, generation, simulation, proofs, and review. Markdown links pointing
  into an excluded directory are treated as informational prose links rather
  than broken formal references.
- **`spec.owners`** maps each area to a directory string or an object with
  a `dir` field. The directory is relative to the project root. Use `"."`
  or `"./"` for the root. Vibestack merges these owners with
  `package.json#specOwners`. For example, an area with a Solidity contract
  and a TypeScript driver can use the following owner.

  ```json
  {
    "dir": "contracts",
    "lang": "solidity",
    "targets": ["solidity", "ts"],
    "stages": { "types": "forge", "tests": "forge", "explore": "skip" },
    "drivers": { "vault": { "command": "node observe.ts", "timeoutMs": 15000, "cache": true } }
  }
  ```

  Choose `"vibelang"`, `"ts"`, `"solidity"`, `"swift"`, `"kotlin"` or
  `"specs-only"` for `lang`. For owners with no explicit language,
  `foundry.toml` identifies Solidity, `Package.swift` identifies Swift,
  and `build.gradle.kts` or `build.gradle` identifies Kotlin. A companion
  `package.json` does not override those manifests. List additional outputs
  in `targets`. Use `faces.effect`, `faces.store` and `faces.react` to select
  TypeScript adapters.
  `runtime` selects `"effect"` (default) or `"plain"` for TypeScript owners
  (emitting `gen/<m>.kinds.ts` whenever `everything__plugin` `EveryEndpoint` /
  `EveryMount` instances are present).
  `stages.types` accepts `"auto"`, `"vibelang"`, `"tsc"`, `"forge"`,
  `"swift"`, `"kotlin"`, `"gradle"` or `"skip"`. For `stages.tests`,
  choose `"auto"`, `"vitest"`, `"forge"`, `"swift"`, `"kotlin"`,
  `"gradle"`, `"custom"` or `"skip"`. `stages.format` accepts `"auto"`
  or `"skip"`. A frozen check refuses outstanding review ledger changes.
  `vibestack check --only <stage|owner>` runs a focused subset of stages or
  owners without modifying `spec/lock.json`. A check with `--skip-tests`
  also leaves the review ledger unchanged. A focused success or skipped
  test run directs the agent to run the full check. The `--frozen` check
  still detects ledger drift when CI runs the test suite separately.
  For custom tests set `stages.tests` to `"custom"` and provide a
  `testCommand`. For a separate implementation check, set `stages.verify`
  to `"custom"` and provide a `verifyCommand`. These commands run in the
  owner directory. Verification defaults to `"none"`.
- **`defaults`**, **`explore`**, **`studio`**, **`drivers`**, **`spec.dir`**,
  **`mode`**, **`cacheDir`**, **`stages`**: set default
  `lang`/`runtime`/`faces`/`stages`, configure non-Node Bombadil browser
  exploration (`explore: { command, url, page, spec, readyPath }`), configure
  Studio's `dev`/`build`/`check` commands for polyglot repos, register root
  conformance drivers, or override the spec root, legacy mode (`"vibelang"`,
  `"typescript"`, or `"specs-only"`), cache directory, or stage runners
  (`types`, `tests`, `explore`, `verify`, `format`).
- **Open-set targets and target version locking (`packages/create-vibestack`)**:
  `create-vibestack --target <name>` resolves `npm:<pkg>` kits first, then any
  dynamically discovered directory under `targets/<name>/` (with a manifest),
  then built-in skeletons. Directory targets and `npm:<pkg>` kits keep their own
  verified `vibestack` pin (from `package.json` or `pnpm-workspace.yaml`
  `catalog.vibestack`) when `--vibestack-version` is omitted, and `--mode`
  merges into an existing `vibestack.json` without clobbering `spec.owners` or
  `defaults`.

### Opaque functions

`const f: (A, B) => R`, on one line under a rule, declares a function with no
body: a hash, a check the spec does not model, a model's judgement. What the
spec knows of it is the laws in the same rule; they are assumed, not proved,
and review shows them with it. A law about `f` in another rule is proved as
any law is. `selftest/fixtures/badge.md` in the vibestack repository is the
example.

- **Simulated** as a table chosen for each trace: for each argument the
  simulator tries (the values of its type), a result from the values of `R`,
  or from `fValues` if the spec defines it. A trace starts only with a table
  on which every law of `f` holds for every value tried, so a rule that holds
  only for some tables is broken in simulation.
- **Proved** with `f` uninterpreted (`function {:axiom} f` in the Dafny) and
  each of its laws as a lemma `<law>_ensures(args)` that a proof file calls.
- **In TypeScript** the program gives it before anything calls it:
  `opaque.f = hashName`, from `gen/<name>.ts`. Nothing proves that what the
  program gives satisfies the laws: prove that in `src/` with a `//@` contract.

### Secrets

A type whose name starts with `Secret` (`type SecretCard = str`, or a record)
is secret. `model` refuses a spec in which a secret value can reach a place
whose type is not secret; its message names the place. A value computed from
a secret, or chosen by a condition on one, is secret too, through calls to
helpers as well. Rules only check, so they may read secrets freely.

The one way out is a definition named `declassify…`: what it returns is
public. Review names a rule that defines one whenever it is new or changed;
confirm that what it lets out may be public. `selftest/fixtures/card.md` in
the vibestack repository is the example, and `examples/assistant` keeps a
saved card out of speech this way.

A secret the outside world must receive whole, such as a key for an
`Authorization` header or a signer, goes out through a definition named
`declassifyTo<Sink>`, which names that one sink:
`pure def declassifyToAuthorization(k: SecretApiKey): str = k`. What it
returns is public only to the model. Only a module named `*.egress.ts` or
`*.egress.vibe`, which review reads as it reads a `*.auth.*` module, may name
one, and there what it returns, directly or through a `const`, goes into the
argument of the call that sends it, inside a template, a record or a list if
it must; the lint (`machine/egress`) holds it to that, and review reads that
the call is its sink.

In `gen/<name>.ts` a secret is a brand, `Secret<"<module>.<Type>", <what it
holds>>` of `gen/_machine.ts`. The program holds it, keeps it in a state and
sends it in an event, but the compiler refuses to read it as what it holds.
`Schemas.SecretCard` decodes a `string` into the brand and encodes the brand
into itself, never into a `string`, so the shell takes a secret in through
it: `try Schema.decodeUnknownEffect(Schemas.SecretCard)(typed)`. The lint
(`machine/casts`) refuses an `as`, or a type guard, that names a secret type
outside `gen/`; where the file has the program's types, as a TypeScript
module of `vibestackConfig` does, it also refuses an `as` of a value, or to a
type, that holds a secret in a field or a list, and such a value in a
template, beside a `+`, given to `console`, `Console`, `Effect.log…`, a log's
or a span's annotation or attributes, `Effect.die…`, `Cause.die` or
`Exit.die`, `String` or a built-in error such as `Error` (as its message or
its `cause`, with or without `new`), whether called or handed on as a
function (`Effect.tap(Effect.log)`, `.map(String)`), made a defect by
`Effect.orDie`, or made text by its `join`, `toString` or `toLocaleString`.
A function handed on in a pipe is judged by the value it is given, never by
a failure or a service the effect carries. A `.vibe` file has no such types:
there the lint follows, by what the code says, a name declared with a type
its generated module declares `Secret<…>` (or a part of one bound in a
pattern or a rest), a field a state's interface declares with one, a name
bound to one by a declaration never assigned again, a value decoded through
`Schemas.Secret…`, and a list or a record of one, into the same places.
Anything else that takes `unknown`, such as
`JSON.stringify`, takes a secret as its text: keep the state that holds one
where it belongs.

### Checked values

A predicate named `valid<Name>` that takes one value and returns a `bool`,
where the value's type cannot be listed as a plain sum's can (a record, a
number, a string, a list, a sum whose variants carry data), names the values
it holds of. `validGeometry(g: Geometry)` names `ValidGeometry`, a brand in
`gen/<name>.ts`. It is still a `Geometry` to code that wants one, and
read-only (a list apart), but no `Geometry` passes for it. Two things alone
make one: the generated `validGeometry`, a type guard (`g is
ValidGeometry`), and `Schemas.ValidGeometry` of the adapter, which decodes a
fresh `Geometry` and refuses one the predicate does not hold of. Code that
must not take an unchecked value asks for the brand, as a service whose
terminal must not be resized beyond what it shows asks for a
`ValidGeometry`, and then cannot skip the spec's own predicate:

```ts
declare function resize(session: string, to: ValidGeometry): void
if (validGeometry(wanted)) resize(session, wanted) // resize(session, wanted) alone does not compile
```

On a plain sum the predicate's subset says the same in variants (`isOpen`
above). The predicate is checked when it runs, never proved of the program:
what the brand adds is that no path to it skips the predicate, but for `any`
and a merge TypeScript types as an intersection: `Object.assign({}, g, { cols: 0 })`,
or a generic `<A, B>(a: A, b: B) => ({ ...a, ...b })`, keeps the brand of
what it copied, as it keeps a proof's, and neither the compiler nor the lint
sees it. The values a predicate rarely holds of are seldom drawn at random,
so the generated property tests draw none for its Schema, which is the
type's own tested Schema and the predicate.

### Kinds and instances

A *kind* is an abstraction an application defines once, such as a route of its
HTTP interface or an action of its agent, together with what every use of it
must get right about the machine it drives. An *instance* is one use of it.
Both live in specs, so they are type-checked, reviewed and cited like any rule,
and gen checks every instance against its kind before it generates anything.

| Where | What | Example |
|---|---|---|
| `spec/kinds/<kind>.md`, or the tools' `std/kinds/<kind>.md` | the kind: a library spec with a record type and its rules | `packages/vibestack/src/std/kinds/endpoint.md` in the vibestack repository |
| the spec of the machine it binds, under a rule of its own | the instance: `pure val <name>: <Type> = { …, machine: reflected }`, after `import <kind>.* from "./kinds/<kind>"` | `holdRoute` in `examples/order/spec/index.md` |
| `src/kinds/<kind>.vibe` | the kind's lowering: the one function that turns an instance into what the program runs | `route()` in `examples/order/src/kinds/endpoint.vibe` |

A kind's rules are named as the other rules are, by what they do:

| Rule | Is |
|---|---|
| `pure def wf<Rule>(x: K): Set[…]` | what is wrong with one instance, as a set of problems; empty where there is none. A `bool` is allowed, `true` where it holds |
| `pure def wfAll<Rule>(xs: List[K]): Set[…]` | what is wrong with every instance declaration of `K` in the project taken together, including declarations with equal values |
| `pure def derived<Name>(x: K): T` | a field gen adds to each instance, `name`, computed from it |

`std/machine.md` says what a machine is to a kind. An instance names its own
machine as `reflected`, which gen writes for the spec that holds it.
`senderName(Staff)` is `"Staff"`.

- **A kind is not translated.** Quint evaluates its rules on the instances, so
  a kind may use Quint a spec may not, such as tuples and sets of records. A
  kind is never simulated or proved, and nothing of it is generated but its
  module beside the specs that import it.
- **An instance is checked, then generated.** Gen writes
  `gen/<name>.reflect.qnt`: each instance on its own line of the spec, beside
  `reflected` and `senderName`. It type-checks that module and evaluates every
  rule of every instance, then every `wfAll` rule on the project's instances.
  A problem fails the `model` stage at the instance's line. Nothing of that
  spec is then written, and its last modules stay.
- **What the program reads.** `gen/<name>.ts` exports each valid instance as
  a constant (`holdRoute: HoldRoute`) and `instances`, every instance of the
  spec by its type's name (`instances.Endpoint`). The Effect adapter exports
  each bound for the kind's lowering, as `Bound<HoldRoute, Input, Event, "index">`
  of `gen/_machine.ts`, whose comment says what it holds. A lowering in another
  package, which may not import that package's runtime, files that package's
  receipts through it: it takes the bound by its shape, never naming another
  package's `Receipt`, and the receipts as what its `receipt` and `debt`
  return, so that a receipt written as a plain object, filed from another
  machine's proof or by another package's runtime does not fit.
  `Bound<I, In, Ev>`, with any machine's name, still takes the bounds of its
  own package.
- **Review.** An instance relies on every rule of its kind, so a change to any
  of them re-opens the review of every instance of it, as `model changed
  through` it. A kind from `std/` is never reviewed itself.
- **Names.** Quint reserves `List`, `action` and `module`; each machine's
  adapter reserves `Machine` and `machine`, so a kind names its own reference
  to one otherwise (`MachineRef`).
- **A kind of the tools, or the project's own.** `import endpoint.* from
  "./kinds/endpoint"` takes `spec/kinds/endpoint.md` where the project has
  one, else the tools' `packages/vibestack/src/std/kinds/endpoint.md`. A kind a
  second application needs moves there; each application still writes its own
  lowering. Built-in kinds shipped under `packages/vibestack/src/std/` include:
  - `packages/vibestack/src/std/kinds/endpoint.md` — HTTP routes (`Endpoint`),
    checked for step existence and sender admission.
  - `packages/vibestack/src/std/kinds/nativeBridge.md` — native bridge calls
    (`NativeCall`, `Platform`, `Permission`), imported via
    `import nativeBridge.* from "./kinds/nativeBridge"`, checking step
    existence (`wfDrives`), sender admission (`wfSenderAdmitted`), non-empty
    target platforms (`wfPlatformsNonEmpty`), and distinct `(plugin, method)`
    pairs (`wfAllDistinct`) for Capacitor bridges.
  - `packages/vibestack/src/std/everything/plugin.md` (`everything__plugin`) —
    `everything.dev` plugin oRPC procedures and UI mounts (`EveryEndpoint`,
    `EveryMount`, `AuthPolicy`), imported via
    `import plugin.* from "./everything/plugin"` (demonstrated end to end in
    `examples/everything-dev`), verifying step coverage (`wfEndpointDrives`),
    Better Auth policy admission (`wfEndpointAuthAdmitted`), and unique
    procedure/route paths (`wfAllProceduresDistinct`, `wfAllRoutesDistinct`).

### Refinement

A spec refines a machine it imports under a name by defining
`refines<Alias>`, which maps its state onto that machine's
(`selftest/fixtures/switch.md` refines `lamp.md` in the vibestack
repository):

```rules
Use lamp as L from "./lamp".
Compute refinesL(s of Switch) returning L's Lamp using { mode set to if (s.lit) L's On else L's Off, flips set to s.presses }.
Compute refinesActionL(via of string) returning string using if (via is "press") "toggle" else "".
```

- `refinesL(initial)` must be `L::initial`.
- Every transition must either leave `refinesL` of the state unchanged, or be
  the transition of `L` with the same name (or the abstract transition returned
  by the optional `refinesAction<Alias>(via: str): str`, where `""` denotes a
  stutter step), allowed by its guard, on `refinesL` of the state before. That
  transition's parameters are taken from this one's by name, as a guard's are.
  A transition that `L` has no namesake or action mapping for must leave
  `refinesL` unchanged.
- Simulation checks both on every step, and each is an obligation of the
  proof. Every reachable state then maps onto a reachable state of `L`, so
  every rule of `L` holds of `refinesL` of it, as far as `L`'s own unit
  proved it: the proof line lists what of `L` is simulated only.
- **Lockstep equivalence and mutation checks:** `pnpm exec vibestack compare
  <specA> <specB> [--equiv <expr|file>] [--no-sim] [--no-prove] [--json]`
  checks lockstep V1-vs-V2 behavioral equivalence across two spec files or git
  refs (`HEAD~1:spec/index.md`) via Quint product simulation and direct Dafny
  proof. A successful exit requires matching transitions and domains, a completed
  simulation and a proof of both initial invariants, preservation, guard
  agreement, stuttering on refusal, related next states and ordered outputs.
  `proved` alone passes. `structure`, `unsupported`, `skipped`, `sampled`,
  `conditional` (a custom relation), `unknown` and `conflicting` fail closed.
  A `witness` includes the concrete choices and both state sequences. Failure
  to prove a clause alone gives `unknown`. A bounded `leadsTo` report records
  the search depth, fairness, choice domains and deadlines separately.
  `pnpm exec vibestack mutate <spec> [--samples <n>] [--no-invariants]
  [--json]` drops each top-level `and` conjunct of `can*` guards and `always*`
  invariants one at a time. A `killed` guard has a violating trace. A `killed`
  invariant has a state distinguishing the predicates, which might be unreachable.
  `survived` reports the tested bound or proved implication. Ill-formed mutants
  are `invalid`. Missing evidence or a failed solver is `unknown`.

### Supported Quint

| In a spec | In TypeScript | Notes |
|---|---|---|
| `int`, `bool`, `str` | `number`, `boolean`, `string` | |
| records | interfaces | Nest as deep as you like |
| `type Status = Draft \| Paid` | `"Draft" \| "Paid"` | |
| `type Parcel = Packed({ weight: int }) \| Lost` | `{ tag: "Packed"; weight: number } \| { tag: "Lost" }` | Read with `match p { \| Packed(x) => … \| _ => … }` |
| `List[T]` | `T[]` | `List(…)`, `append`, `concat`, `length`, `nth`, `nthOr`, `removeAt`, `head`, `tail`, `select`, `foldl`, and `every`, `some`, `includes`, `listMap` |
| `Set[T]` of simple values | `T[]` that never holds a value twice | `Set(…)`, `union`, `intersect`, `exclude`, `filter`, `map`, `forall`, `exists`, `contains`, `in`, `subseteq`, `size` |
| `K -> T` | `Record<K, T>` | Keys are integers, strings or plain variants; `Map()`, `put`, `get`, `getOr`, `m.keys().contains(k)` |

Also: `+ - * / %`, comparisons, `and or not implies iff`, `if … else`, record
construction, spread update and field access, calls to your own definitions,
and `val` bindings at the top of a definition.

- **`==` and `includes` compare records, lists, maps and variants by structure.**
- **Numbers and bounded integer widths (`std/num.md`).** Plain Quint `int`
  maps to JavaScript `number` (`SafeInt`, safe range `-(2^53 - 1)` to
  `2^53 - 1`), and generated TypeScript arithmetic refuses results outside the
  safe range with `RangeError`. For fixed-width or arbitrary-precision integers
  shared with a TypeScript driver, import
  `packages/vibestack/src/std/num.md` (`import num.* from "./num"`): `SafeInt`,
  `I64`, `U64`, `I128`, `U128`, `I256`, `U256`, and `BigInt`, along with their
  inclusive `MIN_*`/`MAX_*` bounds, range predicates (`isI64`, `isU64`, …,
  `isU256`), and monotonicity laws. Any integer wider than 53 bits (`I64`,
  `U64`, `I128`, `U128`, `I256`, `U256`, `BigInt`) uses `bigint` in TypeScript
  and exact base-10 decimal strings on the JSON wire. Preserve those strings
  in drivers to avoid losing precision in `encodeState` and `parseState`.
- **`xs.nthOr(i, fallback)` and `m.getOr(k, fallback)` are total lookups.**
  `xs.removeAt(i)` removes one position, or leaves the list unchanged when
  the position is outside it.
- **Guard every partial operation in the definition that uses it.** An index
  outside a list, a missing map key and a zero divisor stop the simulator and
  cannot be proved safe. Test first and give a default, as `problemAt` does
  in the tracker example. For a map the form is exactly
  `if (m.keys().contains(k)) m.get(k) else 0`.
- **`/` and `%` go towards zero**, as in Quint: `-7 / 2` is `-3` and `-7 % 2`
  is `-1`. Generated TypeScript and the direct Dafny proofs use this convention.
- **There are no loops and no recursion.** To repeat something until done,
  fold over a list that is long enough, as `ancestors` does in the tracker
  example. What needs a real loop is written by hand in `src/` and proved
  there.
- **Use a set when duplicates are impossible in the real thing** and a list
  when they are not.
- **A map is a lookup table.** It cannot be listed or iterated; keep a list of
  keys beside it, or use a list of records with a key field. Generated TypeScript stores maps in `Object.create(null)` objects
  and serializes raw string keys on the JSON wire (`$`-free, with
  `Object.hasOwn` lookups), avoiding prototype collisions without mutating key
  names. The generated Effect `stored`
  machine reads states saved by 0.3.4 and earlier, whose string map keys
  each carry one extra `$`. Its new writes identify the stored format.
  For states saved by a custom adapter in the older format, pass the
  parsed JSON to `parseLegacyState` when updating the storage reader.
  `parseState` accepts the current wire format and preserves literal `$` keys.
- **`every`, `some`, `includes` and `listMap` are not Quint.** They are
  rewritten into `foldl` before Quint reads the spec.
- **The simulator tries small values**: integers −1…6, both booleans, three
  strings, every variant of a plain sum type, and short lists and sets of
  those. Define `<param>Values` to choose. The sets of an imported spec apply
  too; the spec's own win.

### Writing good rules

- `always` rules alone are satisfied by a system that does nothing. Add a
  `sometimes` rule for each kind of state a story is meant to make possible.
- `check` lists guards it never saw refuse their event: such a guard often
  only restates an `always` rule, which is fine when it protects `enabled`
  from outside input, or refuses only beyond the simulator's 20 events.
- `always` rules must hold *inductively*: from any state that satisfies all of
  them, every transition must lead to a state that satisfies all of them. If
  simulation passes but `proof` fails on a transition, a fact about which
  states are reachable is unstated. In the order example, "Drafts and
  cancelled orders hold no money" is such a fact: delete it and no simulated
  trace fails, but `submit` can no longer be proved to leave a balance.
- Keep simulation bounds out of guards. A guard such as "stop after day 6"
  ends up in the generated code. Bound the simulator with `<param>Values`.
- Compute something once with a `val` when a rule uses it several times;
  repeated folds are what make simulation slow.

### Liveness

A `leadsTo` rule says something happens, not only that nothing bad does:
`leadsToPaid(o, later) = o.status == Pending implies later.status == Paid`.
Its runs are the simulated traces of the `always` stage, each continued for
ever in one of two ways: it stops at a state, or it returns to a state it
had reached before and repeats the loop. Either is *fair* unless it puts off
a fair event: one declared `fair_<event>`, `"weak"` if the event's guard
allows it in every state of the loop (or in the state it stops at),
`"strong"` if in any. A fair run breaks the rule when some state on it is
followed by none the rule relates it to.

- Without a `fair_` declaration nothing has to happen, so a run may stop
  anywhere: declare fair the events the property waits on, the system's own
  steps and the deliveries the environment promises, and no others.
- An event lost and sent again forever loops; only `"strong"` fairness of
  the delivery rules that out (`selftest/fixtures/ping.md`).
- "Allows" is for the values the simulator tries (`<param>Values`).
- `within_<rule> = n` also asks that the rule be met within `n` events of
  any state, whatever events they are: a run that takes `n` without meeting
  it breaks the rule, fair or not. Events of the environment count too, so a
  bound holds only where nothing can delay the answer without limit.
- A loop needs a state reached twice. A counter that only grows rules loops
  out, and then only runs that stop are checked: the stage says how many
  loops it found. Nothing proves a `leadsTo` rule.

### Review

`spec/lock.json` holds a fingerprint of everything reconciled; `review`
lists what differs.

Who records it is the project's `signOff` setting ([README,
Configuration](README.md#configuration)). Off, the default, every `check`
records what moved once nothing else fails, and lists it, in full, under
`review` as passing rows: the diff of `spec/lock.json` and of the specs is the
record. On, each item fails `review` until a person reads it and runs `pnpm
accept`, which checks again before it records anything. `check --frozen`,
for CI to run, records nothing and fails `review` wherever a check would
change `spec/lock.json`, so the ledger on the branch is the one its author's
check wrote.

| What | Fingerprint of |
|---|---|
| document | title, introduction and links before the first story, whitespace collapsed |
| story | its text, whitespace collapsed |
| rule | 1. its prose, whitespace collapsed<br>2. its Quint<br>3. the Quint of every rule it relies on |
| contract | its TypeScript `//@` lines and the declarations they belong to |

```mermaid
flowchart LR
  A["rule A"] -- "mentions Order" --> B["rule B<br/>defines Order"]
  B -- "mentions Status" --> C["rule C<br/>defines Status"]
```

A rule relies on every rule whose Quint defines a name (definition, type or
variant) that its own Quint mentions, transitively and across imports. Above,
editing C's Quint makes A and B `model changed through Status (…C)`; a rule in
another spec is named `spec/<file>: <rule>`. A renamed heading is one rule
removed and one new.

Commit `spec/lock.json` with the specs.

When an accepted simulated-only obligation proves or is removed, `review`
lists its obsolete exception. Recording the spec and contract reviews removes
obsolete exceptions. Only `pnpm accept unproved` can add exceptions, with
sign-off or without.

The review is recorded whole or not at all.

## Using the generated code

`gen/<name>.ts` exports your types, constants and functions under the names
you gave them and, for a state machine, `Event`, `parseEvent`, `parseState`,
`enabled`, `step` and `inv`, each with a doc comment saying what it does.

- Import with the `.ts` extension, as Node requires:
  `import { type Event, enabled, step } from "../gen/index.ts";`
- **Pass everything that arrives from outside through `parseEvent` or
  `parseState`.** The proofs assume whole numbers and plain data. Both return
  a fresh copy, so nothing the caller keeps can change it afterwards.
- Calling a transition directly (`pay(o, 5)`) is only meaningful when its
  guard holds. Application code goes through `apply`, or a `Machine` in memory
  (`machine()`), kept in a store (`stored(key)`) or kept by the shell
  (`machineOver(load, keep)`), from the canonical Effect adapter
  `gen/<name>.effect.ts` (with a thin `gen/<name>.effect.vibe` shim emitted for
  `lang: "vibelang"` owners, and `gen/<name>.store.ts` with a zero-Effect
  `useSyncExternalStore`-compatible store, `storeDriver`, and auto-generated
  `describeStoreProperties` checks from `vibestack/testing/plain-properties`
  for `runtime: "plain"` TS owners).
  `gen/<name>.effect.ts` exports `Schemas`, Standard Schema v1 helpers,
  `export namespace Machine { export type Shape = ... }`, and `/** @throws {never} */`
  annotations so both plain TypeScript and VibeLang share one adapter. A React
  component goes through `useMachine` or `useMachineSelector` of
  `gen/<name>.react.ts`.
- **Solidity.** The generator writes a contract interface under `src/gen/`,
  a conformance base and a replay test under `test/gen/`. Use explicit
  integer widths from `std/num.md` in the interface. Supply prebuilt Foundry
  to compile and test the contract with `forge build` and `forge test`.
  The ordinary test stage excludes the generated `test_replayQuintTraces()`
  entry point. Supply at least one independent passing test. Replay deploys
  the contract in `src/<Name>.sol` with no constructor arguments. For other
  constructors, extend `<Name>ReplayTest` in `test/<Name>ReplayHarness.t.sol`
  and override `_deployReplayTarget()` to return a fresh instance. Each trace
  must include its initial state and the arguments of every event. Replay
  compares `stateSnapshot()` before the first event and after each event.
  An absent target, missing field or absent replay test fails the check.
- **Swift and Kotlin.** The generator writes bridge files in the owner's
  `gen/` directory. Exercise the bridge with Swift or Kotlin tests and
  check the real shell with an independent driver. Vibestack checks
  these sources and Solidity with its target-specific policy linter
  (`packages/vibestack/src/lint-polyglot.ts`).
- `gen/` is rebuilt by `pnpm gen` and `pnpm check` (and by
  `pnpm install` in repositories whose `prepare` script runs `spec gen --install`
  when every spec is valid). For non-TS owners, `check` also
  writes an ephemeral TypeScript oracle under `<cacheDir>/oracle/<module>.ts`
  so `traces` conformance and Studio `/api/sim` work uniformly in every target.

### Verifying an implementation

The `proof` stage checks the Quint model in Dafny. Replay checks a finite
set of observations against compiled code. Exercise the actual application
with a driver that reads its state and effects after dispatch. Include
accepted requests and refusals.

Generated modules expose `adapter_rules` with the spec path and the exact
headings for transitions, guards and declared schemas. The reports from
`check` in the conformance module and `runModel` in `vibestack/testing`
include `rules` with a row per linked event. Read `accepted` and `refused`
separately. They describe the paths exercised with the supplied driver or
adapter. An independent state assertion connects a path to the application.

Generated schema tests name the source rule when available. For plain
stores, `describeStoreProperties` uses declared event fields to try sample
values. The invariant walk reports a skip if no valid, enabled step was
exercised. Supply reachable `sampleEvents` and, where needed, `sampleSenders`
to test cases that require specific inputs. Generated properties, shell
journeys and proofs give separate evidence.

Run `vibestack check --only verify` for the selected owners' custom checks.
It fails if every selected owner has verification disabled, a configured
command is missing or the command fails. Review the command's own evidence
to see which claims it establishes.

Before upgrading, verify and extract the target CLI outside the project.
Run `node /path/to/package/dist/preflight.js /path/to/project --json` before
any install. Stop unless it exits zero with `compatible: true`. Follow the
migration table and rollback steps in the extracted package README. Keep
the source, lockfiles, counterexamples and proof records. Compare the checks
it used with the replacements. A passing Foundry replay alone cannot
establish a symbolic proof or static audit from a retired verifier.

### Proofs, receipts and senders

The Effect adapter of a state machine says three things `step` cannot, in
types that `gen/_machine.ts` declares and no other module can write down.
Generation copies vibestack's `machine.ts` into each package's `gen/` as
`_machine.ts`, so a package imports no other package for it and publishes it
with its `gen/`:

| Type | Says | Made only by |
|---|---|---|
| `Accepted<"<module>", E>` | the machine accepted the event `E`: its guard allowed it and its transition ran | `apply`, `send` and `receive` of `gen/<name>.effect.vibe`, which return the new state as that proof |
| `Receipt<"<module>", Effect, Step>` | an effect happened, for the accepted event of the transition `Step`, which it carries; or, with `Step` null, for an effect the spec does not model, which is a debt | `fileReceipt(module, effect, proof)`; `fileDebt(module, effect)` |
| `Sender<By>` | who sent an event, a value of the spec's sender type, as the host's sign-in established it | `authenticated(by)`, in a module named `*.auth.ts` or `*.auth.vibe` |

`<module>` is the generated module's name: `index`, `billing__payments`.

- **A proof is the state `send` returned, that very object.** `send` is
  generic in the event, so `send({ type: "hold" }, by)` returns an
  `Order & Accepted<"index", { type: "hold" }>`: still an `Order` to code that
  wants one. `fileReceipt("index", "notice", held)` then has the type
  `Receipt<"index", "notice", "hold">`, and a function that wants the receipt
  of `pay` refuses it. A copy of a proof, by a spread or through JSON, is not
  the proof and does not have its type.
- **A state that is a number, a boolean or a string carries no proof**, and
  comes back as it is. Keep the state in a record where a receipt is wanted.
- **A sender is made in one place.** `apply`, `send` and `receive` take the
  sender as `Sender<…>`, which only `authenticated` returns: call it in one
  module, named `*.auth.ts` or `*.auth.vibe`, from a session, a token or the
  service an event came through, never from what the caller sent. Review
  reads that module to see how the program knows who is asking.
  `parseSender` and `decodeSender` return the bare sender type, for replaying
  a stored log through `step`; what they return is not a `Sender`.
- **A sender is one the guard can admit.** Where the sender type is a plain
  sum, `gen/<name>.ts` exports `admits`: for each transition, the senders
  that its guard's conditions on `by` alone do not refuse, read off the guard's
  top-level `and`. `canHold(o, by) = by == Staff and o.status == Pending`
  gives `hold: ["Staff"]`, and `send({ type: "hold" }, by)` then takes a
  `Sender<"Staff">` and no other. A condition that also reads the state or
  another parameter, such as `by == Owner or o.open`, refuses nobody in the
  table, since some state may satisfy it: `admits` says who can never send an
  event, and `enabled` still decides who may now. A sender known only when
  the program runs, read from a session or a stored log, is one of any, and
  goes with its event through `receive`, which takes every signed-in sender.
  Write what depends on the sender alone as its own conjunct, or as a
  definition of `by` alone (`mayDrive(by) and …`), for the table to see it.
  `SentBy<Event, typeof admits, "Person">` of `gen/_machine.ts` is the events
  one sender can send, and `Bare<…>` the names of those that carry nothing
  more.
- **The lint holds what types cannot.** `vibestackConfig` of
  `vibestack/eslint`, or `machineRules(files)` in a config written by hand,
  applies the `machine/*` rules; each one's message says what it refuses.
  `vibestackConfig` also runs `vibestack/version` on `eslint.config.*` to
  require the latest minor/point release (run preflight before upgrading) and
  warn on a newer major release (configurable via `versionCheck`).
- **A proof or a sender belongs to its package.** Each package's copy of the
  runtime is its own, so a proof or a sender made through one package's
  `gen/` does not fit another's types, and `fileReceipt` throws on another's
  proof. A kind's lowering in another package files through the instance's
  `Bound` ([Kinds and instances](#kinds-and-instances)).
- **`Schemas.<Type>`** of the adapter is an Effect Schema for each type the
  spec declares and for `Event`, typed by the generated type, to decode,
  encode or generate one without restating it. A state must also satisfy
  every `always` rule, which only `decodeState` checks. The tests of the
  package whose area the spec is run a generated property test of each, its
  owner's or the root's for a spec of no owner; another package's copy of the
  adapter, as the root's of an owner's, is not tested again
  ([CONTRIBUTING.md](CONTRIBUTING.md#which-test-for-what)).

### Conformance

The `traces` stage runs the real application against each state machine's
spec, in the package whose code it is, with the events the simulator found.
When the simulator evaluated a guard without taking its transition, the
planner can also try the event if the guard supplied every argument,
including the sender when required. The planner tries missing transitions
from new states reached by a saved journey within the depth limit. It
reserves space for distinct refusals before repeating a refusal in another
state. Only a run through the driver counts toward accepted or refused coverage.
`gen/<name>.ts` is the oracle; the application is reached three ways:

| | Is | Runs |
|---|---|---|
| `test/drivers/<name>.ts` | exports `driver` and, if it chooses, `options`, typed by `gen/<name>.conformance.ts`; imports `gen/` as types only | in a Node of its own that runs VibeLang: the saved counterexamples, a journey to each `sometimes` rule, deterministic model-based paths covering reachable modes and accepted/refused transitions, malformed inputs, then random walks |
| `test/traces/<name>.jsonl` | recorded lines: `{state}` starts, `{event, by?, state?, out?, receipts?}` steps; at least one state observed | compared line by line |
| `vibestack.json` `drivers.<name>` or `driver:<name>` script | an independent driver (for example a TypeScript client for Anvil) speaking JSONL v2 (`{"op":"reset"}`, `{"op":"dispatch","event":...,"by"?:...}`, `{"op":"raw","raw":...}` -> `{"accepted":bool,"state":...,"out"?:...,"receipts"?:...}`) | on saved counterexamples, journeys, deterministic model-based paths, optional raw-input probes (`probeRaw`), and random walks; disagreements shrink and save to `test/counterexamples/<name>/`, and passing runs cache when `cache: true` |

`<name>` is the module's name in the root's `gen/`, and the paths are the
package's own: an owner of `spec/app/cart.md` writes
`test/drivers/app__cart.ts` on `gen/app__cart.conformance.ts`, records
`test/traces/app__cart.jsonl` or names its script `driver:app__cart`, all in
`apps/app`. `examples/order/test/drivers/index.ts` is a worked
driver; `effectDriver` from `vibestack/testing` builds one from a `Layer` (also
`vibestack/testing/conformance`, which loads no test runner, for a project on a
Vitest that `@effect/vitest` does not support).
Run conformance standalone with `pnpm exec spec conformance [<module>] [--nightly]`.

A `Driver`'s members and its `options` are documented where they are typed,
in `gen/_conformance.ts`.
Each dispatch or receive completes when its promise and the driver's optional
`settled(key)` finish. A driver with queued writes must drain them there.
Observe committed state for **every key** and output and receipts for the
request, in order, including duplicates. A malformed input leaves all keys
unchanged and emits nothing. A decoded business refusal follows the model's
step, including its allowed audit output or protocol changes. An empty list
counts as observed. A missing observer or zero events does not. Set
`options.effects` to `"required"` to require actual output comparisons.
External JSONL programs can return `states` with the state of every key.
Runs without it report the gap on multi-key requests.

The walks use the fixed normal or nightly profile
([budgets](CONTRIBUTING.md#seeds-and-budgets)).

- **A disagreement is saved.** A journey or walk that disagrees is shrunk
  and written to `test/counterexamples/<name>/<hash>.json`, which every
  later run replays first. Decide which side is wrong, fix it, and commit the
  file: it is a regression test.
- **A shell that keeps state gets a driver.** When the package's `src/`
  imports `apply` from `gen/<name>.effect.vibe`, it keeps the machine's
  state itself, and `check` writes a `test/drivers/<name>.ts` to fill in.
  A shell on the generated `machine()` needs none.

#### Receipts in traces

A receipt says an effect happened for an event the machine accepted, and
carries that event ([Proofs, receipts and
senders](#proofs-receipts-and-senders)); `traces` compares the receipts the
application files with what the spec did with each event it was sent. Each
must be of the machine checked, and either a debt or the receipt of the
event just sent, which the spec accepted: a receipt for an event the spec
refuses, from the proof of an earlier event unlike this one (a receipt
carries the event, not when it was sent), or of another machine departs
from the spec. Where a driver's `options.receipts` names the effects of a
transition, as `{ hold: ["notice"] }`, every event of it the spec accepts
files exactly those receipts in the stated order, once each, so a mutating path that files
none, or files one twice, departs too. A debt is never
compared with the spec, which does not model it, and what a receipt claims
happened in the world, as an email sent, is the application's word.

### Exploring the page

The `explore` stage drives a package's page in a real browser with
[Bombadil](https://github.com/antithesishq/bombadil): it clicks, types,
scrolls and reloads at random, and checks properties in every state it
reaches. A package has a page when it has an `index.html` at its top or
under `src/`.

- **Served by the package itself.** `check` runs its `start` script, or
  `dev` when that is not the studio, and explores the first
  `http://localhost` or `127.0.0.1` address it prints, once it answers over
  HTTP. A `localhost` address is explored at whichever of `127.0.0.1` and
  `[::1]` answers first, so another process on the same port does not take
  the page's place.
- **For non-Node owners.** Projects without a `package.json` configure
  `explore` in `vibestack.json`
  with `{ "command": "...", "url": "http://127.0.0.1:...", "page": "path/to/index.html", "spec": "tests/bombadil.ts", "readyPath": "/health" }`
  (`command` prints its listening URL when `url` is omitted; `page` locates the
  HTML entry for change hashing; `spec` locates the Bombadil property module;
  `readyPath` polls readiness before launching Chromium). A page with neither a
  start/dev script nor `explore.command`/`explore.url` fails.
- **In Chromium.** Playwright's Chromium (`pnpm exec vibestack doctor
  --install` installs it), or the browser `CHROME` names. Bombadil runs on Linux x64 and
  arm64 and on Apple silicon; elsewhere the stage prints a `-` line and CI
  explores the page.
- **For a fixed time, from no seed.** The fixed profile's seconds, Chrome's
  start included ([budgets](CONTRIBUTING.md#seeds-and-budgets)). The
  actions are random, so two runs explore differently.
- **`test/bombadil.ts` says what must hold.** It is an ES module Bombadil
  bundles itself. Re-export `@antithesishq/bombadil/browser/defaults` (no
  uncaught exception or unhandled rejection, no console error, no HTTP
  error), and export a property for each rule the page must keep, citing
  it as a test does. The types come from `@antithesishq/bombadil`, which
  `vibestack init` adds. `template/apps/app/test/bombadil.ts` is a worked one.
- **A broken property is saved.** The run is kept in
  `test/__traces__/bombadil`, and later runs replay it first; the stage's
  message says how to inspect it and what became of it. A bug worth keeping
  fixed becomes a step of the journey it broke.
- **A pass is remembered** until what the page reads changes, or the
  installed Bombadil and the packages it loads, or the script: the package's
  files but its tests and their configuration, drivers, traces,
  counterexamples, contracts, proofs and `spec/`; each file and directory its
  code or scripts name by a path, inside the project or a workspace package
  the page reads; what each workspace package its code
  imports, or its scripts run, exports, or, where it exports nothing, what
  it holds that git does not ignore or that its code names; and the generated modules it imports,
  or all of them where its code names none. A page that runs the tools, as
  Studio's does, reads the code of them all. The nightly check always
  explores afresh.

## Large applications

- **One spec per area**, each a few hundred lines: a state machine for each
  thing that has a life cycle, libraries for what they share, and machines
  that import machines where rules span them. `check` runs them in dependency
  order and proves each against the *definitions* of what it imports, not
  their proofs, so the cost of a proof grows with the spec, not with
  everything beneath it. Its proof file may call what their units proved.
- **One tree for every package** ([One spec tree](#one-spec-tree)).
- **Only what changed is checked again.** Each result is kept in
  `.spec-cache/` under what it reads and the versions of the tools that
  compute it, so a change to the tools reruns only the stages that run the
  changed code, and a prose edit runs no Quint and no test again. A driver's
  failure, and a `driver:` program, run every time.
- **The spec covers the rules, not the plumbing.** Chat, HTTP and storage stay
  hand-written around the generated core, as `examples/dashboard/src/notify.vibe`
  does for sending messages.

## Checking harder

Simulation is seeded from what it simulates and the fixed profile, so a run
repeats exactly. Exploring a page can produce a different journey.
`vibestack check --nightly` sets `VIBESTACK_NIGHTLY=1` for target runners.
It uses the larger nightly profile, runs Forge tests with 2,048 fuzz runs
instead of 256, explores each page five times as long, and checks afresh. A
failing `always` rule or an unreached `sometimes` goal prints its seed and the
`pnpm exec vibestack quint run` command that replays it with the pinned
TypeScript evaluator. The command selects the printed trace’s own seed and
sets the same retry policy as the check. It works when Quint is only a
dependency of Vibestack. For a `leadsTo` failure the command shows the sampled
states. Quint can report a passing invariant on that trace. `pnpm check`
also checks the temporal rule, its deadline and the declared fairness conditions.

To check a model exhaustively up to a depth with the Apalache model checker
(needs Java 17+, downloads Apalache on first use):

```sh
pnpm exec quint verify gen/index.run.qnt --main index_run --invariant inv --max-steps 10
```
