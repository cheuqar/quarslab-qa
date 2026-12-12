# Use GitHub or GitLab requirements

The Hub can read selected documents from GitHub.com and GitLab.com without a model, test site or Git installation. Use repositories you are allowed to read. To import, you also need permission to retain an offline copy after access ends. If your policy requires immediate deletion on revocation, keep those documents outside this workflow.

## Import a public document

1. Open a project. Under **Project knowledge**, choose **Import or refresh from GitHub or GitLab**.
2. Choose the service. Enter a repository name like `team/handbook` or a GitLab group path like `team/group/handbook`. Leave the revision blank for the current default branch or enter a branch, tag or full commit ID. Use plain repository names. Never enter URLs, keys or credentials.
3. Choose **Browse repository**. Check the service, repository and immutable commit. The Hub reads metadata and paths without fetching all file contents. Open **Files skipped before download** for exclusions.
4. Filter paths and select documents. **Preview changes** downloads only selected blobs, checks file integrity and shows a sample, reading limits and the proposed change. Inspect the source itself for the full rule and exceptions. Confirm permission to save the originals and choose **Import this version**.
5. Open a document to see its verified local copy, original SHA-256, reader, repository ID, requested revision, commit, blob and import time. The link to the exact revision opens the external service only if you choose it. Start research in the project. Review model permissions before sending any text.

To try a public import, choose GitHub.com, `cheuqar/insurance-claims-qa-lab`, revision `c5102db594c3701191203fd7a9daca1e75c078fe` and `materials/README.md`. Compare the saved copy with the [Harbor Fern business materials index at that revision](https://github.com/cheuqar/insurance-claims-qa-lab/blob/c5102db594c3701191203fd7a9daca1e75c078fe/materials/README.md). The index points to the documents. To check a recipient, [import the original schedule and circulars](../harbor-fern-claims-lab.md#3-import-and-check-the-business-sources) as well. For a blind exercise, stay with the assigned participant package because the full repository includes the answers.

## Compare an update

Choose **Refresh** for the repository, check the revision and browse again. A previous branch name stays selected even if the repository has changed its default branch. An earlier commit ID stays fixed until you choose another revision. Each browse pins a single commit. The import will keep that commit if the branch moves.

Select every path you want to keep from that repository. Deselecting a file removes it from the next selection. A missing file or a possible move needs review. The Hub shows the first difference in the reading copy when it can, plus checksums. A preview sample can be shorter than the original. Inspect changed documents and new exceptions before reusing a case.

Open **Git changes and cases to review** in the saved version. The list identifies confirmed document dependencies. It can include older versions of a case. It cannot infer every effect of a new rule. In **Case library**, choose between a rerun with the original sources and expectations or research against the new version. Earlier cases and their citations stay on their own knowledge versions.

A Git import while using WeKnora returns to the most recent local documents and adds the selected Git version. Both histories remain available. Offline reopening checks the saved original and reading copy. A missing or damaged file is reported. A repository update never repairs or replaces an earlier expectation.

## Optional private access

An administrator or owner can supply a separate read-only token for one approved repository. Use a fine-grained GitHub token with read access to contents and repository metadata, or a project-scoped GitLab token with read-only API access and sufficient repository read privileges. Confirm the actual grant with the service administrator. QA Hub cannot determine every permission the token holds. Never supply a write token, a model key or a site password.

1. Store the token alone in a protected plain-text file outside the checkout, workspace and shared backups. Store a second JSON file in a protected directory. Use the exact repository ID as a string and the absolute path to the token file. Add one entry per approved repository.
2. On macOS, both files must be regular files owned by your account with no group or other access, for example mode `600`. On Windows, restrict the directory and both files to your account using Windows permissions. Use a local absolute path with doubled backslashes in JSON. The Hub cannot audit Windows ACLs. Never use symbolic links.
3. Stop the previous source session and pass only the path to the JSON file at launch. For a manually managed Hub, set `ASTRA_GIT_CONFIG_FILE` on the Hub process only.
4. Select **Use the configured read-only grant for this repository** before browsing. Public browsing never reads the grant. Private requests recheck the files and approved repository ID. Revoking the token or removing its file blocks fresh reads. There is no anonymous fallback.

Example JSON file

```json
{
  "repositories": [
    {
      "provider": "github",
      "repository": "team/handbook",
      "repositoryId": "123456",
      "tokenFile": "/absolute/private/path/handbook-token.txt"
    }
  ]
}
```

Use `gitlab` for a GitLab.com entry. Start the [source launcher](../source-quickstart.md) with your own protected settings file.

```sh
node personal/start-source.mjs "--git-config=/absolute/private/path/repositories.json"
```

A private grant authorizes repository reads only. The tester separately approves local retention and sending relevant excerpts to a model. Keep design downloads private. They can contain test data and verbatim quotations even when repository names and paths are withheld. Shareable reports withhold the case content when private-grant sources were consulted. Public-source reports include revision details and a digest for unmodified quotes.

## Limits and recovery

- Supported regular files are UTF-8 text, Markdown, CSV, DOCX, XLSX and PDF. See [reader limits](native-source-reading.md). Some originals may have no searchable text. The Hub skips executable files, hidden or sensitive paths, symbolic links, submodules and unsupported formats. Git LFS pointers stop the selection. Deselect the pointer and import a permitted original locally. Credential detection is a safeguard and cannot guarantee a document is safe.
- Keep selected originals within 23 MiB and total staged originals and reading copies within 96 MiB. Only complete listings of up to 100,000 entries and Git SHA-1 object IDs are supported. Oversized, incomplete or inconsistent responses fail closed. Standard repository and revision names use letters, digits, underscores, hyphens, dots and path separators. Self-managed hosts, issue tracking, code analysis, repository writes and automated synchronization are outside this connector.
- Reopen and browse again if another tab changed the selection, the knowledge version changed or the 20-minute selection expired. Recheck a denied grant. After a rate limit, wait for the service to restore access. Use local import for files the connector cannot handle. The original remains pinned until a complete import succeeds.
- Live engineering checks covered small public documents in both hosted services. Private grants, denial and token removal were simulated. Windows desktop and self-managed GitLab have no live qualification here.

See [ADR-037](../adr/037-git-requirements.md) for the design and trade-offs.
