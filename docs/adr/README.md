# quarslab QA architecture decisions

Each record preserves the context, choice, trade-offs and reasons to revisit it. An accepted decision sets the design direction. Verification applies to a specific build. Give new decisions their own numbers and record which earlier decisions they supersede. Review engineering evidence and public previews separately.

## ADR-001 Personal installation first (accepted)

[ADR-043](043-personal-workspace.md) supersedes the platform order below for the next source tag.

An individual tester should be able to install and launch the application with one command on a clean computer. macOS and Windows have equal priority. Add Linux if it can reuse the approach with little extra work. This supersedes earlier plans that prioritized Linux, administrator access or builds from source. Verify each native platform. Compare prerequisites, downloads, permissions, signing, restart and restore before settling on packaging. Container results cover the container environment.

## ADR-002 One-person QA Hub (accepted)

[ADR-043](043-personal-workspace.md) supersedes the site-switching goal here and in ADR-016 for the next Personal Edition.

Testers work in the browser to ask questions, check original documents, edit cases, approve scope and actions, and read results. Keep tables editable and evidence available for each check so the tester can see what the agent plans to change. The tester also completes first-time setup. Ask first-time users to install, change sites and reopen results. Record any engineering help they need. Managed services can handle enterprise identity, centralized governance, special networks and hosting. The basic workflow is usable without paid onboarding.

## ADR-003 Independent source tree and public release boundary (accepted)

Keep one common core, original practice sites and clean sample data. Reuse verified behavior and components with suitable rights. Product naming, hosting and licensing are separate decisions. See ADR-032 for the initial public destination. Build the release tree from an allowlist and verify redistribution rights and notices for code, documentation, models, fonts, browsers and transitive dependencies. Keep earlier history, customer materials, conversations, credentials and private host settings outside the public release. Replace materials with unresolved rights or delay release.

## ADR-004 Optional knowledge service (direction accepted, configurations pending)

Use local text and source files for the basic workflow. For larger collections, prefer WeKnora's public API. Verify Lite first and use an existing Standard deployment once verified. Keep RAGFlow as an alternative. Maintain one official external integration so individual testers can work without running an indexing service. Revisit the choice based on source locations, authorization, exact and semantic search degradation, reopening after updates and resource use.

## ADR-005 Preserve the sources used for each outcome (accepted)

External passages can change. Keep the approved original file digest, version, location, excerpt, parsing and retrieval details, applicable conditions and human decisions. Link them to the pinned expectation, case, permission, observations, independent review and outcome. Let readers find runs that cited a source. Show whether a source can be searched, located or verified. Identify missing files, wrong versions or revoked rights and limit access accordingly. Saving per-case snapshots and processing revocation avoids keeping a history of the entire collection.

## ADR-006 Capture evidence appropriate to each file format (candidate, pending product verification)

Prioritize text line numbers, Word paragraphs and tables, Excel cell addresses and formula cache status, and pages and regions for text PDFs. Evaluate pdfplumber first for ruled tables. Evaluate RapidOCR with PP-OCRv5 if scans need OCR. Leave Docling and DeepDoc out of the default installation. Return to the original if page breaks, column order, negation or a comparison sign is uncertain. Revisit based on citation errors, manual verification effort and installation cost.

## ADR-007 Authorization, execution and models (accepted)

Listen locally by default and store each project separately. The site policy and the current run's authorization must both allow an action. Require explicit write authorization and reconcile any unknown outcome before a retry. Keep secrets separate and disclose model destinations and usage. Use approved OpenCode Go for live generation checks, with no automatic provider switching. Verify other interfaces offline first. Keep safeguards against stalled work and uncontrolled spending. The agents that develop the product and the models it calls are separate choices.

## ADR-008 Independent review and results you can reopen (accepted)

Research, design, independent review, execution and delivery share a record the tester can verify. Pin expectations before observing the site. Correctly finding a defect can complete the QA task successfully. Record failures, blocked work and checks still pending. Save revisions as successor runs and reuse valid inputs for unaffected work. Record reruns separately. Reopening after a restart or while a model is unavailable should allow authorized access to saved sources and observations. Revisit based on missed changes, incorrect conclusions, usage and manual intervention.

## ADR-009 Native Windows first, WSL2 as an option (engineering proposal)

Share the same hub, engine and browser policy. First compare bundles with the runtime included for each platform. This adds download, signing, update and redistribution costs, and saves the tester from installing developer tools. Record the actual extraction and first-launch steps for each private ZIP. A public one-command setup also needs a trusted download and update source.

The source launcher and revised private installer were exercised from a standard user account on Windows Server 2025 x64. The preview is unsigned. Its documented procedure checks the installer and archive digests from a trusted source before any file-specific unblock. Verify the Windows 11 desktop experience and interactive trust prompts before claiming Windows 11 support. [Private preview guide](../../personal/README.md#windows-x64)

Testers with WSL2 can consider reusing the Linux setup. A fresh Windows system may require administrator rights, a restart and Linux initialization. A Windows browser reaching the hub and a Linux worker reaching a Windows test site are two connections. Verify both under the default NAT configuration. Also verify file selection, VPN, shutdown, restart and evidence reopening. Keep the private hub off the local network. See the [Microsoft WSL installation guide](https://learn.microsoft.com/en-us/windows/wsl/install) and [WSL networking guide](https://learn.microsoft.com/en-us/windows/wsl/networking).

If native signing or browser support becomes a blocker, or many testers already have managed WSL2, compare the work required in clean environments. Track native Windows, WSL2 and Linux verification separately.

## ADR-010 Prebuilt personal app with separate user data (P2 private candidate)

Build each platform ZIP from a fixed source tree and upstream digests. Bundle Node.js, Playwright and the matching browser. A launcher manages the hub and worker. The tester can start the practice site separately. Keep workspace data outside the extracted application so it carries across restarts. The default install needs no Docker, compiler or separate indexing service. Keep containers available for technical deployments. This choice adds download size, native testing and release work for each platform. Checksums verify content integrity. A trusted distribution channel establishes where it came from. Publish support for the OS, architecture, acquisition method and user environment that were actually tested.

## ADR-011 One set of original-file reading rules (accepted in P2, refines ADR-004 to ADR-006)

Testers should be able to use common files without a knowledge service. Share original file digests, derived views, locations, tools and limitations. Link CSV to headers, Word to paragraphs or table rows, and Excel to sheets and cells. Keep formulas available for review. Cached values may reflect older inputs. Text PDF requires a reader. An optional reader handles specific ruled tables. Limit automatic citation when scans, mixed columns, repeated sentences or unreliable locations make a passage uncertain. See [source formats and limitations](../knowledge/native-source-reading.md).

Search an external service only within authorized collections and documents. Obtain explicit permission to retain history. Check current access separately from authorized offline retention. A temporary outage establishes neither revocation nor unlimited permission. Retest modified passages, reparsing, deletion, revocation and distinct files with the same name. Mark a citation for review when its link to the correct original cannot be verified.

## ADR-012 Model destination and run authorization are separate (accepted in P2)

A key entered in the personal hub stays in the current process. The tester enters it again after restart. This reduces the risk of a credential leaving with a backup. Advanced installations can use protected external settings. Show the actual model destination when selecting or changing a model and obtain fresh consent to send data. Keep Go subscription and receipt checks specific to Go. Verify the generic Responses contract offline first. Provider verification requires its own evidence. If system credential storage is added later, verify revocation, updates and backups.

Register the test site under its project and narrow its scope at run time. Changes to site settings invalidate earlier approvals. Handle read access, write access and unknown effects separately. The current setup needs site paths. Future versions should let the tester approve recognizable page and action names while verifying actual destinations and effects.

## ADR-013 Bind consent to the destination and check access to saved sources (accepted in P2, refines ADR-005, ADR-011 and ADR-012)

Tie WeKnora upload confirmation to the instance, collection and pinned knowledge version displayed at the time. After a knowledge version change, require a fresh confirmation from older tabs. Before a new design, review or execution, check each citation, the original file digest and its source location against the pinned version. If an original is missing or damaged, preserve earlier runs, show verification status and block affected new requests.

If the upstream original-file read endpoint explicitly denies access, continue to deny access to its retained file offline. To restore access, verify the same original online. A project's explicit revocation still applies. A query denial applies to the documents selected for that query. If upstream identifies a particular document, record the denial against that document. This can temporarily limit previously authorized offline work in exchange for a traceable access decision.

Verify plain text originals at each phase too. Word styles can hide withdrawn clauses. Require checking the original when visibility is uncertain. If updated reading rules invalidate a derived view for new work, keep the old view available for history and regenerate before continuing. Test multiple tabs, outages, damaged originals and hidden-style examples.

A PDF text layer can include old rules absent from the visible page. Use extracted text as a research lead. Before authoring cases, the tester reviews each excerpt against the visible text and applicable conditions. The confirmation records the original digest, exact passage and location. It records the tester's judgment and can still contain a human error.

For a local text PDF, let the tester opt in to review single-line label and value fragments on a locally rendered original page. Offer candidates only from supported repeated two-column layouts. Alignment proposes a pair for visual review. The tester confirms its relationship before it becomes searchable. Pin both fragments, their coordinates and the confirmation in a successor reading view, preserving earlier runs. Enforce source access and extraction permissions before preview. Retest on supported native platforms and with competing layouts or repeated values before broadening the scope.

## ADR-014 Use an issued record ID only for an authorized lookup in the current run (accepted in P2)

A plan can pin the form inputs, expected behavior and lookup criteria. The site issues a new record ID at runtime. In an early run the save succeeded, then lookup stopped because the new ID was outside the pinned inputs. Allowing arbitrary page text as a new input would widen the authorization.

Keep fixed values for ordinary fields. During authorized same-record lookup, reuse the issued ID verbatim only when evidence of a successful save in the same run identifies it uniquely and the destination is an approved same-site query. Record the source, purpose and result. Reject guessed IDs, reuse across runs, use in other fields and additional write operations. Block when write effect or identity is unclear and reconcile first. Verify the reopened record identity and business fields separately before passing the case.

Retest different ID formats, misleading sources, unknown effects, non-query fields and attempts across runs. Require a demonstrated need and explicit authorization for composite keys, cross-site flows or broader dynamic inputs.

## ADR-015 Verify what happened before judging business meaning (P2 review revision)

A same-record lookup can have complete action evidence that a reviewer cannot cite because field representations differ. Save the actual checkbox state, the intended boolean value and the business wording on the reopened page separately. A missing control, an unchecked control and a checked control have different meanings. Adjacent fields with the same value or broadly similar terms are insufficient proof.

Give the reviewer verified observations, control states and field values from the current run. Let the reviewer decide their business meaning and keep the exact text and reasoning. Record which evidence was rejected and why. A review correction may reread evidence. The pinned expectation, previous result and submitted form stay fixed. Keep the result unresolved if evidence is insufficient. This adds verification and may add review requests. Restrict access to diagnostic materials.

## ADR-016 Use the local launcher for first use (accepted in P3)

[ADR-043](043-personal-workspace.md) supersedes the recommendation to test switching applications in the next Personal Edition.

Looking up a password file, launching a practice service separately and copying paths can prevent a new tester from getting started. Use the local launcher to provide short-lived, one-time sign-in. Keep manual sign-in as a fallback. Practice mode can create a project with original example sources and clearly defined permitted actions. Normal launch can run the hub alone.

Show recognizable site and collection names. Preserve verifiable identities for duplicate names. Restrict discovery to approved resources and have the tester confirm suggestions. Prefilled settings still require consent to share data or run a case. Verify expiry, replay, wrong origins, reopening, use with another site and install location. Fall back to local manual sign-in if the handoff cannot be done safely.

## ADR-017 Share research and save review per case (accepted in P3)

Cases around the same threshold can share research and applicability decisions. Keep separate pinned inputs, expectations, independent reviews, authorization and evidence for each case. Choose values from the source rule and confirmed precision. The case library uses existing runs and successor links as its record. Cases in one group can reach different stages. Show each status clearly.

When editing an action in one case, preserve verified material from the other cases, create a successor and obtain review. If the edit changes applicability, inputs or expectations, redesign the affected portion. Require fresh execution authorization and evidence. Verify the calls made, unaffected items and ability to reopen both sets of evidence.

## ADR-018 Give human decisions a scope and source (accepted in P3)

When sources conflict or a rule is missing or exceptional, record the question, basis, decision and who made it. Distinguish run-specific guidance from decisions reusable within the same project. New source versions, another project or revocation require a fresh decision. Earlier runs retain what they used. Business clarification cannot change execution authority, the model destination or earlier results. Retest absent answers, conflicts, revocation and stale tabs.

## ADR-019 Authorize sign-in and data writes separately (accepted in P3)

First support an ordinary same-origin form in an isolated test workspace. Send credentials only to the approved site for that run. Keep them out of model context, reopened evidence and logs. Verify the test identity and data scope after sign-in before business actions. Stop on uncertain identity, an identity change or unsupported authentication. Enterprise single sign-on, multi-factor authentication and cross-site handoff require separate decisions.

For a local practice site, offer the tester a separate preset sign-in choice. Read the sign-in page to find supported buttons and pin one exact accessible button, its native form destination and the visible account name and role. Allow the browser one same-origin sign-in POST in a fresh session. The selected button and page-provided hidden fields supply its data. Recognize the redirect to the registered identity page and verify the exact visible name and role together before opening the test page. If the business page omits the account, verify the identity page again in that same session before collecting its evidence. A preset profile grants exact read-only business scope. Subsequent navigation cannot return to sign-in or switch accounts. This keeps a practice site's authentication POST outside the data write permissions and preserves the existing credential form flow.

## ADR-020 Reconcile an interrupted write before retrying (accepted in P3)

A stop, disconnect or hub restart can happen after the site accepts the form. Preserve the write intent, observations received and usage status. Report separately that the workflow stopped, whether the site saved and whether the business check passed. Use authorized read-only data to identify the exact record. Leave the result unknown if evidence is insufficient. Save the follow-up verification and its basis. Require fresh authorization for new actions and keep unknown writes from being replayed.

Some sites need manual reconciliation. Verify the requests actually received, stored records and reopened values. Also test attempts that could be mistaken for a different account, an earlier record with the same name or a duplicate submission.

## ADR-021 Isolate local hub sign-in by browser origin (accepted in P3)

Websites on different ports of the same host can receive the same cookie. Keep hub credentials from reaching another local practice site. Use one-time launcher sign-in and a session credential scoped to the hub origin. Downloads and evidence previews also require an authorized request. Use safe preview formats and avoid presenting arbitrary originals as executable pages.

Verify browser tabs, fresh sign-in and media links. Retain the manual sign-in path. Test neighboring ports, cross-origin links, expired launch credentials, restart, sign-out and shutdown with the browser tab open. Document the technical deployment's sign-in separately.

## ADR-022 Reopen verified observations from protected flows (accepted in P3)

The sign-in page and later pages, including errors, can expose credentials. For protected flows, keep verified visible text, control states, actions and source digests. Render a view from these observations and identify it as a reconstruction. It supports checks of captured text and fields. Pixel, layout or other visual checks need original visual evidence. Ordinary flows without sign-in can still capture approved screenshots.

Leave the check unresolved if it needs visual evidence or sensitive data cannot be isolated. Test incorrect identities, page-visible secrets, wrong-record lookups, altered files and offline reopening. If capture after sign-in is added, verify redaction and retention for the outputs it produces.

## ADR-023 Group coverage and one case's responsibility (accepted in P3)

A live reviewer asked the case at the threshold to also execute values below and above it. Preserve the original request for checking coverage across the group. Tell design, review and execution which position and applicability belong to each case. Each case still needs its own applicable rules, exceptions and checks.

Verify missing or duplicate coverage across the group, whether each case reaches its assigned position, and whether a revision still meets the group requirement. Keep the original review and reasons when a model requests revisions. Require an appropriate review outcome before execution.

## ADR-024 Link lookup evidence to the current submission (accepted in P3)

A live run left the confirmation page and reopened the new record. Both reviews cited only the lookup. The verifier also required evidence of the pinned business inputs for that submission. The result remained insufficient evidence. Clarify the evidence available to the reviewer and where to cite it while retaining the verification requirement.

Even if a lookup check asks only whether the tester left the page and found the same record, identify the related submission and its verifiable inputs. Prove the issued ID with linked observations of submit, leave, query and reopened record. Keep dynamically assigned IDs out of fixed test data. The reopened fields require their own observations. If a result relies on fields on the reopened page, cite that verified page even when the check precedes the formal field comparison.

Identify the exact gap and ask the reviewer only about the affected checks. A missing review citation cannot justify submitting the form again. Record the new version when using original observations for later engineering comparisons and preserve the earlier result. Test wrong records, wrong runs, missing steps, opposite values and missing required inputs.

P5 follow-up, 2026-12-11. When a readback proposal lacks corroboration for a named input, the retry identifies the accepted bindings and eligible pairs of input and field handles. The reviewer checks the missing pair against the original evidence and keeps the frozen expectation. If the proof is absent, the outcome remains inconclusive. Literal field comparisons and the issued-ID proof still apply.

## ADR-025 Make the test basis explicit for reruns (accepted in P4)

A HK$300 meal with no explanation has opposite expectations under rules saying “over HK$300” and “HK$300 or more”. The tester chooses a verifiable original basis or new sources and expectations. Each choice creates a new run linked to the earlier case, with its own authorization and evidence. The original run retains its findings, citations and outcome. This limits work to the selected cases and keeps newer rules from changing an earlier result.

## ADR-026 Process cases in selection order and compare each one (accepted in P4)

One tester can arrange several cases and review the target, actions and results one at a time. Keep the selected order and pause for an unknown save outcome. This avoids coordinating background scheduling and parallel writes. Authorize each run separately. Initiated requests may still finish after a stop. Keep them from replaying on restart.

Compare source versions, expectations, fixed inputs, target build, observations and results. Identify unknown versions, operator-supplied details and independently verifiable facts. A new pass alone leaves the cause unresolved. Any future automatic claim of a fix requires evidence that rules, data and environment did not change in relevant ways.

## ADR-027 Let the tester preview and choose offline report content (accepted in P4)

Recipients can read reports on their own computer without an account or a connection to the tester's machine. Include selected cases and expressly approved material. Omit originals and secrets by default. Show which evidence will be included. At download, recheck access and preview scope to avoid including material that appeared after preview. The tester verifies who can receive it and what can be shared. Downloaded copies stay with recipients.

Present the original result, current ability to verify it and included material. Recipients can check the included material's integrity. Matching the included file digest confirms consistency inside the download. To verify provenance if an entire bundle could have been replaced, obtain the digest from a trusted source.

## ADR-028 Give local review and external sharing separate permissions (accepted in P4)

An authorized old source can remain available for local review. If the same upstream ID now serves different content, access to the current document gives no evidence of share rights for the earlier version. At report preparation, check upstream permission and the digest of the actual original for selectors, selected evidence and downloads. Hide material if permission cannot be verified and show the limitation. The operator still confirms permission to share with the intended recipient.

Some external results are available only for local review when offline. Previously delivered standalone reports still open offline. To compare two versions and share citations, retain both originals in the external collection and verify access to each version. Revisit if the upstream service can grant sharing permission for historical versions explicitly.

## ADR-029 Judge each check within the observations and retain applicable rules (accepted in P4)

A rejected expense raises different questions. The page can show that rejection produced no visible ID. Proving the site saved nothing needs separate authority and sufficient evidence. When an expectation covers both, identify the part the browser did not prove. Keep visible behavior and stored results distinct in design, review and reporting. Preserve earlier overstatements in the original outcome for traceability and record the current supported conclusion separately.

Reports include the applicable rules and the exact wording supporting each check. A post-save lookup rule alone leaves out whether the request qualified for a save. List both sets of citations and apply the same access and digest checks. Readers can check the reasons for a result and outstanding review findings. Show the results and changes first and keep the detailed basis available.

For a check explicitly scoped to a browser observation, selecting an existing record can establish test context without entering form values. Use the verified worker log to connect the authorized read-only start page, performed link clicks and measured page. Bind a frozen context value to the exact link selected or to a unique matching labeled field on a prior page in that sequence. Identify the measured page title or exact labeled outcome on the selected page. Retain the prior observations and the worker log as proof dependencies. A sign-in name alone gives no evidence of a document field. Unavailable or contradictory context remains unresolved. Where a test exercises an actual input, submission or record readback, the existing evidence requirements apply.

For a case limited to the starting document, confirm the document heading and unique labeled subject fields on that page. Use the saved worker log to verify the exact authorized start, account where applicable, and lack of business actions. Compare a separate labeled outcome with the frozen source-backed expectation. Tester-confirmed setup and facts derived from sources have their own basis. A worker cannot treat either as something it observed in this run. An essential check that asks the worker to confirm an unavailable prior page or uses an unsupported business role needs a revised design before execution.

## ADR-030 English for public project materials (accepted in P5)

Use English across tracked and shipped project material, including interface and report text, documentation, examples, tests, comments, scripts, release notes, and public commit history. Preserve third-party notices as required. QA Hub continues to accept multilingual user input and source documents. Keep original citation text and source locations. Reopened historical evidence retains what was originally saved.

Start public source history with a fresh, reviewed export of approved material. Keep private preview packages and their evidence in private storage. Review the tracked tree and actual release artifacts, including generated contents and bundled dependencies, for language, privacy and redistribution. Keep private history and artifacts outside that export. See the [contributor and release guide](../../CONTRIBUTING.md).

## ADR-031 Project identity and private preview versions (hosting updated by ADR-032)

Use quarslab QA for the product and Eurybia Technology Limited for the project owner. Record product identity and project owner in the package metadata and surface them in the Hub and guides. Keep contributor credit and all applicable third-party notices. Review ownership and redistribution terms for reused material before approving a public release.

Use `private-p5-ab-preview` for the updated private preview. Each installer selects the archive for its preview and platform. Keep the existing profile paths, launch commands, persisted formats and settings compatible with earlier private installations. Preserve earlier artifacts and their original release metadata.

## ADR-032 Initial public source repository under the maintainer account (accepted)

Publish the English source preview in `cheuqar/quarslab-qa`. Eurybia Technology Limited remains the project owner. This supersedes ADR-031's earlier planned GitHub organization and applies to the initial source release. A company repository and binary distribution are separate decisions.

Create the public history from a reviewed standalone snapshot. Retain legitimate credits and third-party notices. Keep private commits, historical build evidence, credentials, customer inputs and downloaded runtime binaries outside the source repository. Document source installation, the local synthetic exercise and the actual model and platform verification limits.

## ADR-033 MPL-2.0 for first-party source (accepted)

Eurybia Technology Limited licenses the first-party source preview under Mozilla Public License 2.0, including the authorized Go adapter adaptation. The root license and Exhibit A notice identify the covered material. Preserve the Apache 2.0 license and notice for the adapted Playwright seccomp profile. Upstream runtime components and external services retain their own terms.

Keep the product license, applicable dependency notices and the source reference in newly built archives. Verify rights and notices against the actual bundle before distributing a binary.

## ADR-034 Use the same starting-document evidence plan for review and execution

For an observation limited to a starting document, freeze the displayed heading and every required subject label and value. The independent design review receives a projection of the fields the engine will verify together on one snapshot. It checks scope, record identity, source applicability and whether each separately labeled outcome can be measured. The comparison uses the saved source-backed expectation and the actual displayed value.

The approved sign-in is verified before the document is observed. A step-only revision carries forward that approval binding and still needs its own design review. The review input indicates whether the binding exists while keeping local sign-in configuration private. This uses the existing saved case and evidence formats.

## Source preview decisions

The [tester guide](../testing-your-own-app.md) follows these decisions from the first requirement to a reopened result. The records describe the implemented scope and evidence still needed for broader claims.

- [ADR-036 · Design from requirements before connecting a site](036-document-first-design.md)
- [ADR-037 · Import selected Git documents at an immutable commit](037-git-requirements.md)
- [ADR-038 · Bind existing records and issued references at execution](038-read-only-record-evidence.md)
- [ADR-039 · Bind browser actions to current visible context](039-browser-observation-context.md)
- [ADR-040 · Choose evidence before freezing a test](040-requirements-route.md)
- [ADR-041 · Match record identifiers and reuse approved lookup folders](041-record-identifiers-and-lookup-folders.md)
- [ADR-042 · Keep tester notes separate from business rules](042-project-memory.md)
- [ADR-043 · One personal workspace for one application](043-personal-workspace.md)

## Maintenance

Use the [engineering lessons](../lessons.md) to choose regression checks. Keep evidence for the tested build, environment, failures, repairs and unverified capabilities in private records. Public documentation carries the reviewed lessons that apply more broadly.
