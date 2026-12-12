# quarslab QA Personal Edition

Use QA Hub to prepare a user acceptance test from business documents, check one approved web application and reopen the evidence. For a first check, [trace the recipient on a fictional insurance decision letter](#try-your-first-case-and-switch-to-your-own-site).

Project owner **Eurybia Technology Limited**.

This guide covers the unsigned private preview, which bundles Node.js, Chromium and QA Hub. You can also [start from source](https://github.com/cheuqar/quarslab-qa/blob/main/docs/source-quickstart.md) or [build a private preview](#build-a-private-preview). Ask the package provider for the matching ZIP, `.sha256` file and installer script. Run the installer from your normal user account.

## Install and open QA Hub

Put the ZIP, matching `.sha256` file and installer script in the same folder. These commands use your Downloads folder. The installer checks the ZIP digest, extracts the package to your user application folder and opens QA Hub and its [bundled practice site](#bundled-practice-site-reference).

### macOS

On macOS, paste this line into Terminal. The script selects the Apple silicon or Intel package.

```sh
/bin/sh "$HOME/Downloads/install-mac.sh"
```

### Windows x64

Ask the preview provider to confirm the SHA-256 values of both `install-windows.ps1` and the ZIP separately through a trusted channel. Use those confirmed values below. The files supplied with the package are useful for checking a transfer. The separately confirmed hashes establish that you have the provider's files.

Windows PowerShell can block an unsigned script that Windows has marked as a download. Use the block below from Windows PowerShell only if your organization permits running this specific unsigned installer. It checks both files before removing the download mark from the verified installer, when needed under `RemoteSigned`, and starting it. Leave the ZIP and its companion `.sha256` file beside the script. [Microsoft's guidance on unblocking a file](https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.utility/unblock-file?view=powershell-5.1)

```powershell
& {
    $installer = Join-Path $env:USERPROFILE 'Downloads\install-windows.ps1'
    $archive = Join-Path $env:USERPROFILE 'Downloads\quarslab-qa-personal-p5-ab-preview-win32-x64.zip'
    $installerHash = (Read-Host 'Confirmed SHA-256 for install-windows.ps1').Trim()
    $archiveHash = (Read-Host 'Confirmed SHA-256 for the ZIP').Trim()
    if ((Get-FileHash -LiteralPath $installer -Algorithm SHA256 -ErrorAction Stop).Hash -ne $installerHash) {
        throw 'Installer digest mismatch. Get the confirmed installer and hash from your provider.'
    }
    if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256 -ErrorAction Stop).Hash -ne $archiveHash) {
        throw 'ZIP digest mismatch. Get the confirmed ZIP and hash from your provider.'
    }
    if ((Get-ExecutionPolicy) -eq 'RemoteSigned' -and
        (Get-Item -LiteralPath $installer -Stream Zone.Identifier -ErrorAction SilentlyContinue)) {
        Unblock-File -LiteralPath $installer -ErrorAction Stop
    }
    & $installer
}
```

If your provider cannot confirm both hashes or your computer restricts unsigned scripts, use the [source launcher](https://github.com/cheuqar/quarslab-qa/blob/main/docs/source-quickstart.md) where your organization permits it. If Gatekeeper, SmartScreen or your organization blocks launch, send the package version and error to your provider. If opening a page or taking a screenshot hangs on macOS, check that you are running the installed copy in `~/Applications`.

The private Windows installer was tested as a standard user on Windows Server 2025 x64 with Windows PowerShell 5.1. Windows 11 desktop launch and interactive SmartScreen prompts still need verification.

## Sign in, stop and reopen

The launcher opens the default browser and signs you in with a one-time local login. That tab holds the session. Citation and evidence links from QA Hub can open in a new tab. If you paste a saved URL directly into a new tab, open the run through the signed-in tab or sign in with the local password. If your session expires or you sign out, open **Start QA** again from the same version. To sign in manually at the URL shown by the launcher, read `hub-password.txt` in your [user data folder](#back-up-restore-and-remove).

Open **Start QA.command** on macOS or **Start QA.cmd** on Windows for daily work. To use the practice site, stop the running services and open **Start QA Demo**. To stop, use **Stop QA** or press Ctrl+C in the launcher window. When you start again, reopen a run from its project, history or saved URL. To switch versions, stop the running version first. Opening **Start QA** again while the same version is running reuses the current workspace.

QA Hub uses port 3080 by default. The practice site uses 3082. If a port is in use, identify what's using it or choose another. Add `--port=3081 --demo-port=3083` to the macOS command, or use `& $installer -Port 3081 -DemoPort 3083` on the last line inside the Windows block. Reopen saved run URLs on the same hub port. Use the original practice site port when returning to a practice project that already has a registered URL.

## Try your first case and switch to your own site

**Can the service desk send this decision letter?** In the fictional [Harbor Fern walkthrough](#try-the-claims-lab), the claims assessor has made a decision. Your task is to check whether the letter names the registered payee for that claim. Use the separate Harbor Fern application for the claim and **Create a project** in QA Hub for the test.

1. Prepare a synthetic claim manually as the registered representative. Switch to the assessor to record a decision. Return to the representative and copy the exact link to the letter.
2. Import the schedule, claims circular and reprint instructions. Check the registered payee on the original schedule. With a [model connected](#model-settings), review the destination and data, then ask which role should receive the letter. Open each citation supporting an expectation.
3. Confirm the scope and applicable sources. Choose **Confirm and generate cases**. Review the case and separate design review. Check the claim reference, policy number and field to read. If the reviewer asks a question, use the answer field in the run. In design, **Save answer and generate cases** creates a linked version under the same scope.
4. Verify the representative’s role for the exact letter. When the case is **Ready to run**, approve one read. Compare the observed payee with the saved expectation. Keep the question open if the browser cannot verify the claim or field.
5. Save the run URL, stop and restart QA Hub, then reopen the sources, browser observation and verdict from your project.

### Test your own site

1. Create a separate project and import the applicable documents. In the project's site settings, paste the complete approved URL into **Test start page URL**. You can add other approved pages and resources on the same site. Check that your computer can reach them.
2. Choose **Inspect page for forms**. For readable same-site POST forms, QA Hub lists the visible buttons and their submit URLs. Add only the approved forms to the save scope. You can keep the site read-only or ask its owner for the exact form URL. Discovery skips ordinary links, sign-in forms, cross-site and script-triggered actions.
3. Check the read and save scope and choose **Confirm and save site permissions**. Discovery and registration leave the forms untouched. Review the test data and actions before authorizing each run.

For a test site that needs credentials, choose **Username and password** under **Test site sign-in**. Ask the site's owner for a same-site sign-in form, a separate test workspace and approved read and write paths. The connection check opens the sign-in page. When you authorize execution, enter the test account in the separate sign-in fields. The worker verifies the workspace shown after sign-in. This setup uses a browser on the same computer and an approved, ordinary same-site form. Enterprise single sign-on, multi-factor authentication and cross-site sign-in still need verification.

If a local practice site at `127.0.0.1` offers one-click accounts, choose **Preset account buttons (local practice site)**. Keep the URL of the business page as the test start page. Enter the sign-in path and choose **Find preset accounts**, then select the account you are authorized to use. Open the sign-in page in a separate tab to find the page that shows the signed-in name and role together. Enter that page's address and those two visible labels. Choose **Sign in and verify selected account** to see the identity observed by a fresh test browser and check that the registered start page opens. Confirm and save the settings. Each run uses that one preset account and can read its registered pages. Choose the allowed browser actions separately when authorizing the run.

For protected flows, choose **Show verified observation** in the run console to open the verified page text, field states and action records. Arrange suitable evidence separately if the test requires original images or video. If submission stops with an unknown save outcome, choose **Check this submission and reopen the record** when lookup of that exact submission is configured and authorized. Check the outcome before deciding whether to retry.

## Try the claims lab

The [Harbor Fern Claims Lab walkthrough](https://github.com/cheuqar/quarslab-qa/blob/main/docs/harbor-fern-claims-lab.md) covers the source launcher and a separately downloaded lab. Use the source setup to reproduce that check. It requires Python 3.10 or newer for the site, Poppler for the PDF checks and a configured model for research, review and execution. The walkthrough links to the participant guide, business documents and credits. The recorded check covers the recipient on an existing letter.

## Rerun cases and share a report

1. After changing the rules, select cases in the order you want to run them in **Case library** and choose **Rerun selected cases**. For each case, choose **Reuse the original sources and expectations** or **Research again using the current knowledge version**. Check document identity, version and applicability. If you research again, you can carry over fixed test values and then confirm the new design and expectations.
2. Enter the verified target version for each case and authorize that run. Open **Compare results** to check sources, pinned inputs, expectations, observations and independent reviews. If a save outcome is unknown, pause and use read-only lookup against the original record. If the conditions differ or evidence is missing, record the difference and verify the conditions before drawing a conclusion about the fix.
3. Open **Create report**, select cases and any comparisons, then choose **Preview report**. The default report omits original files and evidence excerpts. To include evidence, choose the observations you have permission to share, then review the preview and download HTML or JSON. Your colleague can open the HTML in their browser and check the digests of included excerpts. Verify permissions before you share. Recipients retain any copies they download.

## Try another practice site

Start QA Hub with **Start QA**, then start the workshop lending site separately. Run the command in the extracted installation folder that contains `runtime`. The command uses the bundled Node.js and a new synthetic data folder. Leave that window open and press Ctrl+C to stop the practice site.

In macOS Terminal, run

```sh
LOAN_DEMO_DATA="$(mktemp -d)" ./runtime/node examples/loans/server.mjs
```

In Windows PowerShell, run

```powershell
$env:LOAN_DEMO_DATA = Join-Path $env:TEMP ('quarslab-loans-' + [guid]::NewGuid())
.\runtime\node.exe .\examples\loans\server.mjs
```

Create a separate project and import `examples/loans/knowledge/workshop-lending-rules.md`. Register the site URL, readable pages and allowed save paths, then choose **Check connection**. When practicing a save, authorize it for that run. Note the new reservation reference, leave the confirmation page and reopen the record using that reference. The detailed site setup is in `examples/loans/README.md` at the root of the installation.

To practice same-site form sign-in, a boundary exception and recovery after an interruption, use the site guide to create a new synthetic account and data folder. Import both sources from `examples/loans/protected-knowledge/`. Check the general rule and the training workspace exception during research, record which applies and design the boundary cases.

## Model settings

1. In OpenCode Console, use the Personal API key for the account with the Go subscription. If you intend to use only the subscription allowance, turn off **Extra Usage** on the Go page. QA Hub checks the provider receipt for Go eligibility and whether charges used credit. See the [OpenCode Go guide](https://opencode.ai/docs/console/go/).
2. In **Model settings**, enter your **OpenCode Go API key**. Check the configured model `deepseek-v4.1-flash` and the destination, then choose **Connect OpenCode Go**. The key remains in the current hub process. Enter it again after a restart. Connecting saves settings for the session. The first approved request checks authentication and connectivity.
3. For research, case design, revisions and execution, review the data and destination on screen and authorize the request. The first successful provider receipt verifies the connection for that session. The usage table shows tokens and billing status from the provider. Missing usage data appears as unknown.
4. To disable the model, choose the disconnect action in the model settings. If work is running, stop it from the run page and wait for it to save. You can still reopen saved sources, runs and evidence.

Live dispatch with the Personal API key entered in QA Hub still needs verification. The live Go evidence uses a signed-in OpenCode CLI. Check your own account entitlement and terms before connecting. Maintainers with an installed, signed-in CLI can set `QUARSLAB_QA_OPENCODE_CONFIG` to the absolute path of a JSON file readable only by the current user. Include `cli` with the absolute path to the actual executable and `sha256` with its pinned digest. Use a new private profile or stop QA Hub before restarting. QA Hub checks the digest and uses the existing Console session on initial dispatch. Use your own credentials and review the [OpenCode terms](https://opencode.ai/legal/terms-of-service).

### Retry a failed step

After fixing a connection, use **Retry research** to send the saved request with fresh approval. **Retry case design** resumes design before site work. **Retry independent review** retries the selected case review. If the browser may have submitted a save, check the original outcome before any new attempt.

### Try Ollama or vLLM

Connecting Ollama or vLLM is experimental. QA Hub needs a compatible Responses API endpoint with text streaming over server-sent events (SSE). A server offering only Chat Completions at `/v1/chat/completions` is outside this interface. The generic adapter passed simulated endpoint tests. Live connections, QA output and complete workflows with Ollama and vLLM still need verification.

| Service | Example URL when running on your computer | Model name | Credential |
|---|---|---|---|
| Ollama | `http://127.0.0.1:11434/v1/responses` | Full name returned by the service, including its tag | The default local service can use a blank value |
| vLLM | `http://127.0.0.1:8000/v1/responses` | Full name returned by the service, including a configured alias if present | Fill this in if the server requires an API key |

Ollama added stateless Responses in version 0.13.3. Use a vLLM version with a Responses endpoint and a text-generation model. See [Ollama's compatibility guide](https://docs.ollama.com/api/openai-compatibility) and [vLLM's serving guide](https://docs.vllm.ai/en/stable/serving/online_serving/openai_compatible_server/).

1. Start your model service. Use HTTP only for a loopback address on the same computer as QA Hub, such as `127.0.0.1`. For another computer, including a server on the same local network, use its complete HTTPS URL.
2. Open model settings in QA Hub and choose the option for another Responses API. Enter the complete Responses URL, the exact model name in the response and any required credential. Check the destination, confirm it and connect.
3. Before the first request, check the model, destination and data again. The connection settings apply to this session. A successful request confirms that the endpoint streamed text to the hub. Check the provider's bill for charges.

Loopback tells you where QA Hub sends the request. To keep inference on your computer, select a model that runs there, such as an installed Ollama model, and check whether the service forwards requests.

For a local check with synthetic data after connecting a model, see the [bundled practice site reference](#bundled-practice-site-reference).

## Optional WeKnora connection

To connect an existing WeKnora instance, obtain a read-only key scoped to the approved collection with permission to download originals. Put each key in a text file readable only by the current user. Set `QUARSLAB_QA_WEKNORA_CONFIG` to the absolute path to an equally protected JSON file. Key file paths can be relative to that file. Restart QA Hub after setting it.

```json
{
  "origin": "https://knowledge.example.com",
  "readKeyFile": "weknora-read.key"
}
```

Use HTTPS for a hosted service. A same-computer loopback instance can use HTTP. If you have permission to upload from QA Hub, add `writeKeyFile` for a separate upload key scoped to the same collection. Open the WeKnora section in the project's knowledge settings and choose **Choose a library and documents**. You can pick a collection by name, search filenames and select across pages. Use the folder, date and ID to distinguish files with the same name. Before choosing **Pin selected document versions**, verify the documents and your rights to retain and reopen them. If the service cannot list documents, select the version by ID. Before uploading, check the service, collection and knowledge version. If another tab changed the version, reopen the project and confirm again.

## Back up, restore and remove

| Platform | User data folder |
|---|---|
| macOS | `~/Library/Application Support/quarslab QA` |
| Windows | `%LOCALAPPDATA%\quarslab QA` |

Windows stores data in the current user's local folder and uses Windows file permissions. Keep advanced configuration, keys and custom data folders in a protected user location and check who has access through Windows file security. On import, the Windows preview writes and flushes the file, then renames it atomically. Directory durability and recovery after sudden power loss still need native verification.

The `workspace` folder contains SQLite, saved sources and evidence. The practice site uses `expense-demo`. The launcher writes a short-lived sign-in page to the private data folder. Normal shutdown removes it. Its credential works once and expires after 90 seconds. The personal browser uses PNG and action logs, and this package runs without video recording or FFmpeg. A sudden stop may leave temporary files in `browser-spool`. Check the write in the system under test before retrying.

Stop QA Hub normally before backing up the workspace and practice data folders. Protect the backup with the same access restrictions as the original workspace. Before rolling back, make a backup of the current data, then restore the backup corresponding to the earlier application version. Sign in, reopen a run and check the integrity of a source or evidence item. To uninstall, stop QA Hub and remove the version folder printed by the installer. On Windows, you can find it under `%LOCALAPPDATA%\quarslab QA Apps`. Projects, evidence and sign-in files are in the separate user data folder.

If the application will not start, use **Stop QA** first. If the previous process was interrupted, the launcher checks that it has exited before clearing the launch record. For browser or port errors, note the error code, OS version and package version. Keep the workspace. For engineering tests, set `QUARSLAB_QA_PROFILE` to an absolute path to a separate folder protected for the current user.

## Build a private preview

From a Git checkout on macOS, build with Git, Node.js, curl, tar, unzip and zip. The packager downloads pinned files from upstream and reads product sources from HEAD. Choose a private output folder outside the checkout. To build from a reviewed index, run `git write-tree` and pass its output as the third argument.

```sh
preview_dir="$(mktemp -d)"
case "$(uname -m)" in
  arm64) preview_platform=darwin-arm64 ;;
  x86_64) preview_platform=darwin-x64 ;;
esac
node personal/package.mjs "$preview_platform" "$preview_dir"
cp personal/install-mac.sh "$preview_dir/"
/bin/sh "$preview_dir/install-mac.sh"
```

For build-only use, stop before running the installer. To build another platform from macOS, use `darwin-arm64`, `darwin-x64` or `win32-x64` explicitly. The packager writes the archive and its SHA-256 file. Copy `personal/install-windows.ps1` alongside a Windows ZIP. If you share the private Windows preview, confirm the SHA-256 of the script and the ZIP separately with the recipient through a trusted channel.

The private preview uses `quarslab-qa-personal-p5-ab-preview-<platform>.zip` and release channel `private-p5-ab-preview`. Use the installer and checksum from the same preview. For an earlier preview, use the build script and installers from its recorded version. The ZIP includes this guide as `README.md` at its root. `runtime/release.json` records the product and project owner, the commit when built from a commit, the tree, component versions, upstream digests, Chromium source, packaged product paths and individual file digests. The companion checksum covers the full ZIP.

The Node.js digest comes from its release manifest. Playwright package integrity values come from the lockfile. The Chrome archive comes from the pinned Playwright CDN path and is checked against the recorded digest. Upstream notices ship with the corresponding components. Public distribution of the installer still needs signing, redistribution review, and native verification on Intel Mac and Windows 11 x64.

## Bundled practice site reference

Use these steps to check the local services, a single save and retrieval by the issued ID. The source launcher starts this site automatically. For the private package, stop the running services and open **Start QA Demo**. Harbor Fern runs separately.

1. Open **Try the meal expense exercise**. Review the local site and allowed actions. Choose **Create practice project**. A new project picks up the current policy and site permissions. Existing projects keep their history.
2. Open **Start new research** and choose **Use the practice question**. With a [model connected](#model-settings), review the destination and approve sending the synthetic question and excerpts. Compare citations with `examples/expenses/knowledge/expense-policy.md` version 1.1. EXP-02 line 18 covers the explanation. EXP-03 line 24 covers reopening the draft.
3. Choose **One case** for a Meal expense of HK$299.99 with a blank explanation. In **Scope to verify**, give **Expense reference** a short description with spaces such as “Team meal near the office”. An ID-like reference can make the lookup ambiguous. Select the applicable excerpts and choose **Confirm and generate cases**. Check the data, steps, expectations and independent review.
4. When the case is **Ready to run**, check the start page and authorize one new synthetic draft and the same-record lookup. Choose **Authorize and run**. Verify that the browser leaves the confirmation, enters the issued **Draft ID** in **Find a draft**, chooses **Find draft** and reopens that record. If lookup fails, keep the issued ID and check **Saved drafts** before considering another save.
5. Compare the observations with the original expectation. Save the run link, restart QA Hub and reopen the evidence. To check the boundary, start another research run and choose **Three threshold cases (below, at and above)**.

| Meal with a blank explanation | Expected behavior | Verification |
| --- | --- | --- |
| HK$299.99 | A blank explanation is allowed. | Check the same draft ID and saved fields after reopening. |
| HK$300.00 | A blank explanation is allowed. | The practice site deliberately rejects it. Record the mismatch. |
| HK$300.01 | An explanation is required. | A visible rejection matches the rule. A message alone cannot establish whether the server stored a record. |
