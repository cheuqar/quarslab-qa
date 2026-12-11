# Contributing

Eurybia Technology Limited is the project owner of quarslab QA. The public source repository is `cheuqar/quarslab-qa`. The project licenses first-party contributions under [MPL-2.0](LICENSE). See [notices and credits](NOTICE.md).

Use English for interface text, documentation, code comments, tests, practice content, scripts and public commit messages. Preserve upstream notices as required. QA Hub accepts multilingual user input and source documents. Preserve their original wording and locations in citations, and keep private sources and QA evidence outside public contributions.

- Use original synthetic examples and test data. Describe the environment, reproduction and expected behavior. Run `npm test` for the Hub and engine checks. Browser changes can require the worker and Chromium from the [source quickstart](docs/source-quickstart.md).
- Record contributor credit and the provenance and terms of reused material in your change. Preserve its required notices.
- Keep credentials, private configurations, customer data, run outputs, screenshots and recordings outside the repository. Share sensitive vulnerability details through a private channel agreed with the maintainers. If you need to request one in a public issue, leave out exploit details, credentials and records.
- Run `node scripts/inventory-language.mjs` and manually review flagged text and filenames.

## Preparing a release

Verify the exact source tree, including tests, comments, generated metadata and hidden files. Start public history from an approved snapshot. Keep private commits, historical artifacts, work logs and deployment data outside the export.

Before distributing any binary, review the actual extracted archive, attribution, redistribution terms and signing. Verify each native platform claim on a clean environment and record the artifact, installation, sign-in and first task. Describe checks with simulated services separately from live model or real test-site operation. Keep open gaps in the release notes. See the [personal package build](personal/README.md#build-a-private-preview) and [architecture decisions](docs/adr/README.md).
