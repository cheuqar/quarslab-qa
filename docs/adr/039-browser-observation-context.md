# ADR-039 · Bind browser actions to current visible context

**Status** Implemented in the development checkout. Tested with synthetic pages in local Chromium. Qualification on unfamiliar systems remains separate.

## Decision

A read-only run may need to open a record before checking it. Keep structured headings and labeled fields when navigation is allowed. Keep level-one headings separately for the existing strict document check. A field can carry the title of its enclosing section, group or dialog. A control in a simple table or grid can carry its row's visible label and value pairs. Repeated column values belong to that row. They do not describe the entire page.

The worker retains a short-lived handle and rechecks the destination, current control, row and enclosing context before acting. A read-only action also rechecks the observed headings and record fields. A change requires another observation. A repeated caption alone cannot establish a record. The execution layer must match the authorized subject and reject conflicts and ambiguity.

For read-only interaction, expose supported ARIA controls and their state. A native modal dialog restricts the offered controls to its contents. Record which visible properties changed between consecutive observations around a performed click or key press at the same displayed URL. Ignore reference churn. The journal links the earlier evidence and action to the later observation. A change is a navigation clue. Confirm the record, field and outcome separately from the saved observations.

## Boundaries and lesson

A reused DOM element may retain its name while its record or destination changes. Include row changes and a still-mounted control in regression tests. A no-op must provide no transition proof.

The worker does not infer column mappings across merged or ambiguous headers. The observation is a point-in-time check. It does not prevent every race in a constantly changing application. ARIA support does not imply that every custom widget or asynchronously rendered view is ready. These changes introduce no new endpoints, scripts supplied by the operator, or write permissions. The existing anonymous page profile can run application scripts. Signed-in pages keep JavaScript disabled. Reconsider that boundary only after separately validating authentication isolation, authorized read APIs and independent evidence on a protected application.
