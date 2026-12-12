# Start QA Hub from source

The source launcher runs on macOS and Windows x64. See [platform checks and limitations](personal-edition.md#platforms) or use the separate [Linux Compose guide](../deploy/README.md).

Install a supported Node.js LTS release (22.13 or newer) with npm. Open Terminal on macOS or PowerShell on Windows in the cloned or extracted source directory and run

```sh
node personal/start-source.mjs
```

The first launch needs internet access for upstream downloads. The launcher starts the browser worker, the local practice site and QA Hub, then opens the Hub in your browser. Use Ctrl+C or `node personal/start-source.mjs stop` to stop the services. The next launch can reuse downloads for the same source and Node.js version. For a standalone archive, see the [personal package build](../personal/README.md#build-a-private-preview).

For a first user acceptance test, [check a fictional insurance decision letter](harbor-fern-claims-lab.md) or [design a test before connecting your own site](testing-your-own-app.md#design-a-test-without-a-site). Harbor Fern uses a separate local site, Python and PDF tools. Choose **Create a project** for the claims walkthrough. You can [import public GitHub or GitLab documents](knowledge/git-requirements.md) without installing Git or connecting a model. Private reads require a separate [protected grant](knowledge/git-requirements.md#optional-private-access). Never pass a token on the command line.

### Windows x64

Use a Node.js installation approved for your computer. In File Explorer, open the extracted source folder that contains `personal/start-source.mjs`. Type `powershell` in the address bar and press Enter to open Windows PowerShell there. Run `node --version` to check Node.js is available, then run the launch command above. The launcher uses the npm bundled with Node.js and Windows `tar.exe` to prepare the browser. It runs without an installer PowerShell script or a change to your execution policy.

If the browser does not open, go to the loopback Hub URL shown by the launcher (`http://127.0.0.1:3080` by default). Use the local password in `hub-password.txt` if the Hub asks you to sign in.

### Source launcher data

The launcher stores its private profile in `~/Library/Application Support/quarslab QA Source` on macOS and `%LOCALAPPDATA%\quarslab QA Source` on Windows. If you need to sign in manually, read `hub-password.txt` there. Stop the launcher before backing up `workspace` and `expense-demo`. Protect the backup with your normal user access permissions. The `source-runtime` directory contains downloaded runtime files that can be recreated.

If either port is already in use, add `--port=3081 --demo-port=3083` to the start command. Use the original Hub URL and practice site origin to reopen existing work.

### Use an existing OpenCode Go CLI session

If you already have a Go subscription and a signed-in OpenCode CLI that supports `auth export`, you can use that session with the source launcher. Find the absolute path to the actual executable. If the command resolves to a symlink or shim, locate the underlying binary and use its path. Hash that executable with `shasum -a 256` on macOS or `Get-FileHash -Algorithm SHA256` in PowerShell. Save the path and the lowercase SHA-256 in a JSON file outside the checkout, in a directory accessible only to your account. On macOS, run `chmod 600` on that file. On Windows, use doubled backslashes in the JSON path, such as `C:\\Users\\you\\bin\\opencode.exe`.

```json
{
  "cli": "/absolute/path/to/the/opencode/executable",
  "sha256": "paste the lowercase SHA-256 checksum here"
}
```

Stop the running source session with Ctrl+C or `node personal/start-source.mjs stop`. Restart it with the same profile and port settings. Replace the example path below with the absolute path to your JSON file. Keep the quotes if the path contains spaces.

```sh
node personal/start-source.mjs "--go-config=/absolute/path/to/go.json"
```

The launcher verifies the executable locally. In **Model settings**, check the model and its destination. QA Hub uses the existing Console sign-in when you approve the first request. Keep the settings file private and leave credentials in the CLI. After an executable update, verify its new checksum before starting again. To start without the CLI connection, stop QA Hub and run the plain start command.

## Manual setup

Use these steps if you want to run the Hub on its own or manage all three processes directly. Run commands from the repository root in Terminal on macOS or PowerShell on Windows.

### Prepare the checkout

The password and browser token below are generated locally and reused on restart. The `.astra-data` directory is ignored by Git. Keep the checkout and data in a folder accessible only to your account.

```sh
node --input-type=module -e "import {randomBytes} from 'node:crypto'; import {existsSync,mkdirSync,writeFileSync} from 'node:fs'; mkdirSync('.astra-data',{recursive:true,mode:0o700}); for (const name of ['hub-password','browser-token']) { const path='.astra-data/'+name; if (!existsSync(path)) writeFileSync(path,randomBytes(24).toString('hex'),{flag:'wx',mode:0o600}); }"
```

To run the practice site or use the browser agent, install the pinned browser worker dependencies and Playwright's Chromium. These commands download dependencies from their upstream registries.

On macOS, run

```sh
npm --prefix workers/browser ci --ignore-scripts
npm --prefix workers/browser exec -- playwright install chromium
```

On Windows, run

```powershell
npm.cmd --prefix workers/browser ci --ignore-scripts
npm.cmd --prefix workers/browser exec -- playwright install chromium
```

### Start the three local services

Keep each command running in its own terminal. The default ports are 3082 for the practice site, 8790 for the worker and 3080 for QA Hub.

#### macOS

Terminal 1 starts the practice site.

```sh
EXPENSE_DEMO_PORT=3082 EXPENSE_DEMO_DATA=.astra-data/expense-demo node examples/expenses/server.mjs
```

Terminal 2 starts the browser worker.

```sh
ASTRA_PERSONAL_MODE=1 ASTRA_HUB_ORIGIN=http://127.0.0.1:3080 ASTRA_BROWSER_TOKEN_FILE=.astra-data/browser-token ASTRA_BROWSER_SPOOL=.astra-data/browser-spool node workers/browser/server.mjs
```

Terminal 3 starts QA Hub.

```sh
ASTRA_PERSONAL_MODE=1 ASTRA_HUB_PASSWORD_FILE=.astra-data/hub-password ASTRA_DATA_DIR=.astra-data/workspace ASTRA_BROWSER_ENDPOINT=http://127.0.0.1:8790 ASTRA_BROWSER_TOKEN_FILE=.astra-data/browser-token ASTRA_DEMO_ORIGIN=http://127.0.0.1:3082 node apps/hub/start.mjs
```

#### Windows PowerShell

Terminal 1 starts the practice site.

```powershell
$env:EXPENSE_DEMO_PORT = '3082'
$env:EXPENSE_DEMO_DATA = '.astra-data/expense-demo'
node examples/expenses/server.mjs
```

Terminal 2 starts the browser worker.

```powershell
$env:ASTRA_PERSONAL_MODE = '1'
$env:ASTRA_HUB_ORIGIN = 'http://127.0.0.1:3080'
$env:ASTRA_BROWSER_TOKEN_FILE = '.astra-data/browser-token'
$env:ASTRA_BROWSER_SPOOL = '.astra-data/browser-spool'
node workers/browser/server.mjs
```

Terminal 3 starts QA Hub.

```powershell
$env:ASTRA_PERSONAL_MODE = '1'
$env:ASTRA_HUB_PASSWORD_FILE = '.astra-data/hub-password'
$env:ASTRA_DATA_DIR = '.astra-data/workspace'
$env:ASTRA_BROWSER_ENDPOINT = 'http://127.0.0.1:8790'
$env:ASTRA_BROWSER_TOKEN_FILE = '.astra-data/browser-token'
$env:ASTRA_DEMO_ORIGIN = 'http://127.0.0.1:3082'
node apps/hub/start.mjs
```

Open [QA Hub](http://127.0.0.1:3080/) in your browser. Read `.astra-data/hub-password` locally and paste its contents into the sign-in form. For a check of the three local services, see the [bundled practice site reference](../personal/README.md#bundled-practice-site-reference). Use Ctrl+C in each terminal to stop the services, starting with QA Hub. To reopen a saved run, restart QA Hub with the same data directory and URL, sign in and open its saved link.

For different ports, update the listening ports and their matching origin and endpoint settings together. Use the same practice origin whenever you reopen an existing practice project. The personal Hub and worker listen on IPv4 loopback. Keep them on the same computer.

### Open the Hub by itself

If you only want to create projects, read documents or reopen work, prepare the password as above and skip Chromium and the first two services.

On macOS, run

```sh
ASTRA_PERSONAL_MODE=1 ASTRA_HUB_PASSWORD_FILE=.astra-data/hub-password ASTRA_DATA_DIR=.astra-data/workspace node apps/hub/start.mjs
```

On Windows, open a fresh PowerShell terminal and run

```powershell
$env:ASTRA_PERSONAL_MODE = '1'
$env:ASTRA_HUB_PASSWORD_FILE = '.astra-data/hub-password'
$env:ASTRA_DATA_DIR = '.astra-data/workspace'
node apps/hub/start.mjs
```

## Host-managed model settings

For a native Node instance, an operator can set `ASTRA_OPENCODE_GO_API_KEY_FILE` to a protected secret file. An operator with a signed-in OpenCode Go CLI can instead set `ASTRA_OPENCODE_CLI` to the actual executable's absolute path and `ASTRA_OPENCODE_CLI_SHA256` to its SHA-256 digest. Use one connection method. In Compose, follow the [Go override instructions](../deploy/README.md#opencode-go).

For the experimental generic Responses API adapter, set `ASTRA_MODEL_HTTP_ENDPOINT` to the complete URL ending in `/responses` and `ASTRA_MODEL_HTTP_MODEL` to the exact model ID returned by the service. If required, set `ASTRA_MODEL_HTTP_API_KEY_FILE` to a protected file that QA Hub can read. Use HTTPS for a remote service. Check the streaming protocol, data destination and billing before sending sources.

## Back up manually managed data

Stop QA Hub and the practice site before backing up `.astra-data/workspace` and `.astra-data/expense-demo`. SQLite stores project, run and source version records. The workspace also holds original documents and evidence under `projects/`. Protect backups as you would the original data. To verify a restore, open a run with the same application version and check the citations and original evidence. Keep generated credentials out of shared backups.
