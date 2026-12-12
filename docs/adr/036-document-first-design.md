# ADR-036 · Design from requirements before connecting a site

**Status** Implemented in the development checkout. Live model and unseen-application qualification are pending.

A tester can import approved documents, research a business goal, confirm a scope and review a case with no test site. The workflow stores the confirmed knowledge version and sources, business expectations, full plan and independent review with separate checksums. A procedure-only revision changes the plan and needs its own review. Its business expectation remains comparable. Site registration and permission to operate remain separate.

The default Hub design uses ordinary business steps. A known starting document can still use the strict registered sign-in and exact-label comparator. A planned save with no confirmation wording remains available for design review and export. [ADR-038](038-read-only-record-evidence.md) allows eligible designs to verify a new reference and reopen the same record without predicting the confirmation text. If the design lacks a supported way to verify the save, automation remains on hold. A reviewer must reject invented wording. The design review cannot grant write authority.

## Tester workflow

1. Add approved sources and ask the business question. Open **Search coverage and limits** for omitted rows, reader restrictions and competing rules. **Research more matches** requests another page and carries earlier cited passages under fresh model consent.
2. Confirm the applicable excerpts and describe the role, data and goal. Resolve competing rules with a scoped decision. Check any cited PDF against the original page.
3. Review each check against its quote, data and observation step. Use **Download printable design** for an offline browser copy or **Export design as JSON** for structured checksums and citations. Both contain test data and quoted facts. Keep them private. Reopen the Hub for current evidence availability and revocation checks.
4. Register the approved environment only when ready to execute. Reopen the case and review permissions before authorizing a run.

## Trade-offs and lesson

A short lexical result list can hide an exception. The local reader now searches sections, selected synonyms and nearby exceptions, retains distinct native locations and pages results. Long-line windows preserve original line numbers and one-based inclusive UTF-16 columns. Search ranking supplies candidates. It cannot determine applicability or prove completeness. A bare ambiguous identifier still needs a more specific query. External search retains its original access restrictions.

The Hub verifies a new design and its sources again before export. The standalone HTML has no scripts or remote resources. Its checksums refer to the saved design and companion JSON. They provide no author signature or automatic detection of later edits to the printed page. Earlier cases remain available under their original contracts.

Revisit the approach when a required rule is missed, a control is ambiguous or a legitimate save cannot be verified. Evaluate the quality of the test design separately from the browser’s ability to execute it.
