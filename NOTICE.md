# Notices

quarslab QA Personal Edition is a project of Eurybia Technology Limited. The public repository is maintained under the `cheuqar` GitHub account.

## First-party material

Copyright © 2026 Eurybia Technology Limited.

SPDX-License-Identifier: MPL-2.0

This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not distributed with this file, You can obtain one at [mozilla.org/MPL/2.0](https://mozilla.org/MPL/2.0/).

This notice applies to the first-party source in this distribution, including application and worker code, tests, scripts, examples, documentation, and configuration. See the [full license](LICENSE). The OpenCode Go adapter includes an authorized adaptation of an earlier Go integration.

## Third-party material included in the source tree

The browser deployment includes a modified [Playwright v1.65.2 seccomp profile](https://github.com/microsoft/playwright/blob/v1.65.2/utils/docker/seccomp_profile.json), originally from Microsoft and Playwright contributors, under Apache License 2.0. The local profile adds the `chroot` system call for Chromium's nested user namespace. The [profile](deploy/third-party/playwright-seccomp.json), [upstream license](deploy/third-party/Apache-2.0-Playwright.txt) and [upstream notice](deploy/third-party/NOTICE-Playwright.txt) are included.

The example policies and sites use synthetic expense and workshop lending data.

The [Harbor Fern walkthrough](docs/harbor-fern-claims-lab.md), edition guides, comparison and README adapt examples from **cheuqar, Harbor Fern Claims Lab**, Copyright © 2026 cheuqar. The referenced lab application uses the [MIT License](https://github.com/cheuqar/insurance-claims-qa-lab/blob/v0.1.0/LICENSE). The lab’s fictional claims content, including the participant examples, PDF excerpt, and lab content visible in the walkthrough screenshots, uses [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The quarslab QA project captured and cropped the screenshots, highlighted the matching PDF fragments in QA Hub and adapted the participant setup instructions and claims scenarios for user acceptance testing. [Upstream release](https://github.com/cheuqar/insurance-claims-qa-lab/releases/tag/v0.1.0)

## Dependencies obtained at install or build time

The source preview contains dependency manifests and build recipes. Node.js, Playwright's npm packages and Chromium, container base images, operating-system packages, and optional document readers come from their respective upstream distributions. Each dependency retains its own license and notices. For a personal archive, see `runtime/release.json` for bundled components, versions, source references and digests.
