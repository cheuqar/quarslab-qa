# ADR-037 · Import selected Git documents at an immutable commit

**Status** Implemented in the development checkout. Public GitHub.com and GitLab.com imports have been exercised in the local Hub. Private grants have synthetic API coverage only.

## Decision

A tester chooses individual business documents in the Hub. A branch or tag resolves once per browse. The Hub lists the immutable tree and retrieves selected blobs by object ID. File names, links and API errors never choose a destination. The connector only issues HTTPS GETs to the two fixed API hosts. It does not clone repositories, follow redirects or run repository instructions.

The Hub keeps a short-lived selection for one project and session. Preview and import each check repository identity, original bytes and the derived reader output. A stale project, inconsistent response, loss of permission or changed preview blocks publication. This extra read costs requests and protects against permission changes between preview and import. The project switches versions in one database update after verified copies are saved. A local storage failure may leave unreferenced content-addressed files but cannot publish a partial selection.

An original is identified by provider, repository ID and exact path. Separate paths can share stored bytes and keep distinct case references. A new commit gets its own knowledge version even when selected bytes match. The file version changes with its bytes or reading view. A refresh compares one repository with its last local selection. It leaves other repositories, local documents, earlier decisions and test expectations intact.

## Lesson

A changed branch and a changed rule answer different questions. Show the commit and path alongside the rule. List cases whose confirmed documents changed or left the selection. A filename match, shared bytes or an inferred move cannot authorize carrying an expectation forward. A newly introduced exception may affect cases with no direct reference. A tester still evaluates applicability.

## Access and trade-offs

A Git import creates local originals only after explicit permission to retain them and reopen offline, including after repository access ends. It is unsuitable when the source owner requires continuous access checks or deletion on revocation. A private read grant never reaches a browser, test site or model. A local design export can contain private quotations. Shareable reports withhold content from cases that used a private grant. The file picker never uses a private grant automatically.

Revisit when teams need continuous revocation, self-managed hosts, verified sharing permissions, larger repositories or a regulated credential manager. The [tester guide](../knowledge/git-requirements.md) describes configuration, limits and verification.
