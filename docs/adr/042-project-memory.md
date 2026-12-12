# ADR-042 · Keep tester notes separate from business rules

**Status** Implemented in the source preview. Extends [design from requirements](036-document-first-design.md) and [record evidence](038-read-only-record-evidence.md).

## Why a tester may need to help

The policy calls a field “Registered payee”. On a letter, “Payment recipient” might mean the same thing. A tester who knows this form can confirm the relationship. The policy still determines the expected payee. The browser still has to find the right claim and read the name.

## Decision

Store [tester notes](../project-memory.md) in the existing personal project database. A tester previews and approves each note before use. Saving makes no model request or site visit. The tester chooses whether to make it available to one run or to this project. Each new run starts with an empty selection.

| Stage | How guidance can help | What remains independent |
| --- | --- | --- |
| Research | The tester can select background for a question. Follow-ups on that question keep the indicated selection. | Findings still require citations to the original material. A business decision goes through its own confirmation. |
| Design | The tester can attach guidance to a single read-only case for independent review. | The calls that author rules, scenarios, data and steps receive no note. A guided retry of an approved test keeps its scope, sources, expected results, steps and business digest. |
| Execution | A separately authorized visit can use a field-name pair or a procedural hint. | The worker needs current permission and a fresh observation. A linked case inherits no browser permission, observations or verdict. |
| Results | The reviewer receives the observations and field matches reconstructed from evidence. | The reviewer does not receive the tester's explanation or the executor's opinion. A supplied note alone proves no influence. |

Guided execution covers an existing record or a registered starting document. Keep the original heading, section, record identity and sign-in checks. Accept only a unique, complete caption for one measured field. Reject a collision with an identifier, a different check or another eligible page. A direct match stays a direct match. Never use the expected value to choose between fields.

## When a reviewer asks for details

An [answer to a design review](../project-memory.md#answer-a-design-review-question) can lead to a different design. Keep the original scope, sources and decisions, then author and review the new case. A current, unexecuted, single read-only record or starting document can offer a fresh selection of notes. Leave it unchecked by default. A prior selection never carries over by itself.

The answer goes to the design authors. When the prior reviewer had access to notes, preserve the exact question in the original review and use a neutral prompt for the new request. A tester must supply enough context for the answer to stand alone. This keeps a reviewer’s quotation of a private note out of the next authoring request.

Identify a retry by the parent, review attempt, answer and set of selected note IDs and versions. The same request reopens the saved child even if the selection order differs. Changing the selection requires a distinct child and current authority. A spent one-run version cannot be claimed by a second case. Execution still requires separate permission.

## Reuse and correction

Each save, promotion, edit or withdrawal appends a version. A digest binds the text and optional label pair to their project, source snapshot, site revision, scope, origin and prior version. It detects changes but cannot authenticate a database against someone with write access.

The first run to select a one-run version claims it. That run can select it again at a later stage. Promotion to project use creates a new version. A changed source or site permission requires review against the new context. The Hub checks authority before dispatch and again before accepting a response. A withdrawal during review preserves the request record and prevents clearance.

Ordinary revisions and frozen reruns omit earlier note selections. A business change requires its own decision and review. A note grants no permission to submit data or retry an uncertain save. The number of rounds in a study places no limit on product use.

## What can be verified later

Run history records selected versions. Request receipts show what was supplied. A verified field match also records the version, measured field, actual caption, quotation and evidence reference. Search and version history let a tester find affected cases after editing or withdrawing a note. Earlier records retain their original meaning.

When preparing a shared report, verify the saved version against the design, review, browser journal and original observations. Missing or conflicting proof leaves the current conclusion unresolved and preserves the recorded verdict. A verified label match can disclose the version number and both field names. Guided reports omit private note text, internal identifiers, digests and free-form commentary that could repeat the guidance. Review the remaining business data before sharing.

The separate Markdown download contains the note itself. Treat it as private. Recognized note exports are rejected as requirements on direct import, Git selection and managed knowledge upload or binding. Manually rewritten text can lose those markers. Keep credentials and sensitive details out of guidance even when a local check recognizes some secret formats.
