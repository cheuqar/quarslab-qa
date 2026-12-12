# ADR-040 · Choose evidence before freezing a test

**Status** Implemented in development. Live model qualification remains separate.

A reviewed business test can still lack an executable evidence plan. The earlier requirements prompt included a complete registered starting-page example and treated the existing-record declaration as optional. Planning could accept a missing record binding. It could also map a lookup to an ordinary browser observation. The reviewer then lacked the structured evidence needed to establish a record or a reopened result.

## Decision

For a new requirements-first design, the scenario describes only the business title and objective. The case and plan choose the evidence. Each uses one string for the route with separate fields for subject names or an ordered lookup. Planning can supply omitted subject names from the case before independent review.

A preliminary scenario is advisory. An unsolicited route field is discarded regardless of its shape or content. Its diagnostic records only the shape. An invalid case or plan route still requires correction. Missing business objectives, unsupported checks, changed subject keys and conflicting readback scopes remain blocking. The saved plan distinguishes three routes.

- **Existing record** uses the named literal keys under `readTarget.subjects`, including when navigation spans pages. A shorter field role can be specified within the business concept before the UI is seen. Field selection uses the reviewed concept, role and visible context. Missing identity or an ambiguous caption cannot support a verdict.
- **Save and reopen** requires an explicit ordered declaration. The designated readback check uses `same_record_readback` even if its preliminary draft omitted that scope or called it a browser observation. A conflicting evidence type blocks the proposal. The stronger proof applies before review, without changing the expected answer, authorizing a write or guessing a confirmation message.
- **Other** covers a form response or another exercise. The reviewer checks that this choice has not omitted a required record identity or readback.

An assignment such as a business operator role describes who should perform the test. It cannot establish that a tester signed in. A new read target requiring an exact sign-in identity must quote that requirement from scope. Credentials and permission remain separate.

Earlier saved plans retain their evidence contracts. For compatibility, if a new structured draft and plan omit the route and exactly one literal input is present in confirmed scope, the engine proposes a strict read using that input. It records `single_scope_literal` for independent review. The reviewer must reject a form input misclassified as a record identity. Multiple possible inputs need an explicit decision. A declaration alone does not prove that the screen can establish the requested result.

## Lesson

One consistent JSON example per task makes the required structure clear. A preliminary classification should never stop a valid business scenario. Exercise missing, malformed and contradictory declarations in the full design and browser workflow. An execution-only test with a perfect hand-written plan cannot show that the agent will select the correct evidence on a new task. Recheck this choice on unfamiliar applications and preserve unsupported outcomes as inconclusive.
