# ADR-043 · One personal workspace for one application

**Status** Accepted for the next Personal Edition. The [current preview](../personal-edition.md) still supports projects.

## Decision

One tester chooses one system under test during initial setup. Open that workspace directly on return. Remove project management, switching and onboarding another application. This supersedes the site-switching goals in [ADR-002 and ADR-016](README.md).

Keeping one application's requirements, cases and evidence together lets a tester follow changes across releases without choosing a project each time. New builds, updated rules and repeat tests belong in the same workspace. Retain the sources and evidence for earlier runs. Keep different applications' histories separate when handling existing data.

Offer a complete path through forms without requiring chat. Preserve model consent, independent review and authorization for each run. The choice of interface leaves the model requirements of each task intact.

## Verification

For the next source tag, prioritize the existing Apple silicon Mac, Linux and Windows Server. This supersedes the order in [ADR-001](README.md) for that tag. Record the actual build and environment for each check. Keep clean Mac and Windows 11 desktop checks open until verified separately. Leave execution of model-generated scripts disabled on Windows.
