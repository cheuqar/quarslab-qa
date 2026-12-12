# ADR-041 · Match record identifiers and reuse approved lookup folders

**Status** Implemented in the source preview. Extends [record evidence](038-read-only-record-evidence.md) and [browser context](039-browser-observation-context.md).

## Decision

A test can name an “Archive ID” while a table calls the same column “Archive”. Keep every qualifier in the subject name. Allow a final ID, identifier, number, no., ref or reference to be present on only one side when the exact value is a single identifier containing a digit. Preserve case and leading zeroes in the value. Ordinary names and phrases need matching field names.

Count candidate labels before comparing values. Reject colliding subject labels or an ambiguous choice between repeated controls. Check the selected row and require every subject identifier again on the measured record. Keep the outcome field separate. An expected value cannot resolve an ambiguous label.

For a new record, use the same approved, same-origin GET paths for lookup during execution and evidence review. A folder permission for `/boxes` includes `/boxes/search` and excludes `/boxes-old/search`. An exact lookup destination or a protected sign-in configuration can narrow that permission. A readable folder grants no permission to submit a form.

## Consequences

The test still needs a separately authorized save, a fresh reference, a corroborating input and evidence from reopening the same record. An uncertain save must be reconciled before another attempt. A missing identifier or conflicting labels can leave the result unresolved.

The [local exercises](../../examples/first-encounter/README.md) let testers practice both kinds of evidence. Revisit the matching rule when an application uses a different naming convention. Check wrong records, duplicate rows and adjacent folders before widening support.
