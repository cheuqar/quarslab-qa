# Workshop Lending practice site

Use a new directory for synthetic reservations. The site only listens on loopback by default.

```sh
export LOAN_DEMO_DATA="$(mktemp -d)"
node examples/loans/server.mjs
```

The default start page is `http://127.0.0.1:8788/loans`. If port 8788 is already in use, set `LOAN_DEMO_PORT=0` and use the URL printed by the server. Import [the workshop lending rules](knowledge/workshop-lending-rules.md) in a new QA Hub project. In the project’s test site settings, enter the start page in **Test start page URL**. Open **Add readable pages or resources** and **Specify form save URLs**. Use the paths below or their full URLs on the same site.

| Field | Values, one per line |
|---|---|
| Readable pages or resources | `/loans/new`, `/loans/find`, `/lending.css` |
| Authorized form save URLs | `/loans/register` |

Choose **Confirm and save site permissions**, then select **Check connection**. The connection check opens the registered page as read-only. For a run that exercises reservation creation, select the relevant browser actions and explicitly authorize storage. To reset the exercise, stop the example and restart it with a new empty `LOAN_DEMO_DATA`. Keep the old directory if you will reopen any existing reservation.

## Optional isolated sign-in and read-only recovery

Use a private JSON file outside the project and its evidence directory. Supply a made-up login name, password and separate visible workspace name. On macOS and Linux, set the file to mode 600. To exercise wrong-account refusal, supply an `accounts` array with separate synthetic accounts.

```json
{"username":"example-operator","password":"replace-with-your-test-password","account":"training-workbench"}
```

Set `LOAN_DEMO_AUTH_FILE` to that file path when starting the practice site. Leave the setting out to keep the ordinary practice site. For the protected boundary exercise, set `LOAN_DEMO_RECORDER_EXCEPTION_ACCOUNT` to `training-workbench` and `LOAN_DEMO_RECORDER_MAX_DAYS` to `3`, then import [the lending policy](protected-knowledge/lending-policy.md) and [the workshop notice](protected-knowledge/workshop-training-notice.md) into a new project. Other workspaces retain the two-day rule.

In the Hub site editor keep the same reading and saving paths. Open **Set up site sign-in or write verification**, enable form sign-in, and use these settings. The connection check reaches the login page. The worker verifies the account and its workspace during execution.

| Setting | Value |
|---|---|
| Login page and submit path | `/sign-in`, `/sign-in/session` |
| Login name and password form fields | `username`, `password` |
| Visible workspace label and expected workspace | `Test workspace`, your separate workspace name |
| New record lookup path, query field and reference label | `/loans/find`, `reference`, `Reservation reference` |
| Optional recovery path, form/query field and tracking label | `/loans/reconcile`, `requestRef`, `Request tracking reference` |

During **Authorize and run**, enter the test login in the separate sign-in fields. The personal browser worker signs in with its own isolated context. A protected site must enforce its test account scope server-side and present the configured workspace label and value on protected pages. For read-only recovery it must accept the run's tracking reference in a blank field on the create form, store it with the record, and support a unique exact query and readback. A missing or mismatched record leaves the outcome unresolved.

Use **Check this submission and reopen the record** after an interrupted submission. Enter test credentials again and approve the read-only lookup. The run console keeps the original result and shows the later finding and its own verified observations. Open **Show verified observation** to review a view rendered from the original verified browser text and form states. For the protected profile, evidence comes from visible text, fields and action receipts. It omits raw screenshots and video to avoid incidental capture of sign-in material.
