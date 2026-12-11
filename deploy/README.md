# Install quarslab QA on Linux

Start with Docker Engine, the Compose plugin, OpenSSL and access to the configured package registries. Run the following from the checkout root. The base profile publishes the Hub on localhost with an empty browser policy. Choose a dedicated test VM for the browser worker.

```sh
umask 077
mkdir -p secrets
chmod 0700 secrets
test -e secrets/hub-password || openssl rand -hex 24 > secrets/hub-password
test -e secrets/browser-token || openssl rand -hex 32 > secrets/browser-token
chmod 0444 secrets/hub-password secrets/browser-token
export ASTRA_HUB_PASSWORD_PATH="$PWD/secrets/hub-password"
export ASTRA_BROWSER_TOKEN_PATH="$PWD/secrets/browser-token"
docker compose -p quarslab-qa -f deploy/compose.yaml up -d --build --wait
```

The parent secret directory is owner-only. The individual secret mounts are readable by the non-root UID of their respective services. Keep this directory out of source control and backups of the checkout. The Hub receives the Hub password and browser token. The browser receives only the browser token.

Open [QA Hub](http://127.0.0.1:3080/) using the Hub password from `secrets/hub-password`.

## Optional expense practice site

To start the synthetic expense example, use the demo override with a separate Compose project.

```sh
docker compose -p quarslab-qa-practice -f deploy/compose.yaml -f deploy/compose.demo.yaml up -d --build --wait
```

Set a different `ASTRA_HUB_PUBLISHED_PORT` first if the base stack is also running. Create a project and import the contents of `examples/expenses/knowledge/`. Select the registered start page `http://expense-demo:8787/` and use `expense-demo-v1` for the build. Authorize a save for the run if it should create a synthetic practice draft. The browser worker uses the newly issued Draft ID in **Find a draft** when reopening a record. The practice project has its own `demo_data`. For a fresh practice dataset, stop this instance and start another with a new Compose project name and available port.

## OpenCode Go

Add the override when a valid subscription credential has been approved for this installation. Keep the credential in a protected directory with a read-only mount to the Hub. Mount an expiring token from operator-managed tmpfs for a short admission.

```sh
export ASTRA_OPENCODE_GO_SECRET_PATH=/absolute/protected/path/to/approved-go-secret
docker compose -p quarslab-qa -f deploy/compose.yaml -f deploy/compose.go.yaml up -d --wait hub
```

For a host-owned installation, the Hub also accepts a pinned, previously provisioned OpenCode CLI with an active Console session. See the [host-managed Go settings](../docs/source-quickstart.md#host-managed-model-settings) for those variables. The model credential only reaches the Hub container in the Compose override. Browser and demo containers remain on internal networks with their own scopes. Switching back to the base file recreates the Hub without the Go secret mount while using the same data volume.

```sh
docker compose -p quarslab-qa -f deploy/compose.yaml up -d --wait hub
```

## Stop, restart and read results

```sh
docker compose -p quarslab-qa -f deploy/compose.yaml ps
docker compose -p quarslab-qa -f deploy/compose.yaml stop
docker compose -p quarslab-qa -f deploy/compose.yaml up -d --wait
```

Keep the same Compose project name and existing volumes. The Hub keeps its projects and verified artifacts in `hub_data`. The practice site stores drafts in `demo_data`. The worker uses temporary storage and transfers artifacts to the Hub as they are produced or finalized. Reopen a saved Run from the Hub after restarting. In-flight browser work can require read-only reconciliation.

## Browser profile

The base profile mounts the same policy file into Hub and browser. For an approved target, set `ASTRA_BROWSER_POLICY_PATH` to an absolute path and restart both services after changing it. Keep the control API private. The browser must be able to reach the target from its network. The default `target` network is internal. An approved Compose test service can join it in a deployment override. For a separately hosted site, the deployment operator must supply a permitted route from the browser network. In the personal installation, configure the site in its Hub project and check the connection from there.

A policy lists `targets` with an exact `origin`, one or more exact `startPaths`, extra exact `readPaths`, optional `readSubtrees` for a folder and its children and exact `writePaths` for POST. Set `readSubtrees` to an empty list to use exact read paths only. Older unversioned policy files that omit `readSubtrees` retain their read prefixes. Start pages are always readable. Register only routes intended to be read with GET or HEAD. Keep any URL that changes data out of the read list. The Hub requires explicit per-run write authorization in addition to the site policy.

The Compose browser profile supports visible native controls and same-origin GET/HEAD navigation. With explicit write authorization it supports a top-level action's approved POST. Redirects, WebSockets, background service workers, file uploads, downloads, frames and manual MFA handling are outside this profile. Any requested writes that cannot be confirmed are retained for reconciliation. Continuous video is enabled for the synthetic practice target. Enable project video only after reviewing its data retention and disclosure scope.

Chromium runs as a dedicated, non-root container user with `chromiumSandbox: true`, an upstream seccomp filter, its own shared-memory allocation and a fresh context for each run. The worker container mounts no Hub data. Readiness fails if Chromium cannot start. Use a Linux configuration that permits Chromium's sandbox on the dedicated worker. Any deployment across trust boundaries needs separately approved TLS-protected endpoints. The personal protected-site flow uses same-computer loopback.

## Third-party material

`third-party/playwright-seccomp.json` comes from the Playwright v1.65.2 [upstream Docker profile](https://github.com/microsoft/playwright/blob/v1.65.2/utils/docker/seccomp_profile.json). The upstream Apache-2.0 license and notice are included. The worker profile additionally permits the `chroot` system call for Chromium’s nested user namespace. The outer container drops all capabilities, including `CAP_SYS_CHROOT`. The browser image uses the matching Playwright package and published OCI image digest. FFmpeg is installed from the Ubuntu package repository in the resulting image.
