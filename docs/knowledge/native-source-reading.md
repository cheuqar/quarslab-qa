# Read original documents and verify source locations

QA Hub uses the original file's SHA-256 digest to identify its version. The derived reading view keeps text, positions in the original, the reader version and any limitations. Table views show headers with the cells from the same original row to help check applicability. Some views show a line break as `\n`, combine several PDF lines in one passage or put a column name next to its value. Reopen the original to check wording, layout and calculations.

| Original format | Locations and reading limits |
|---|---|
| UTF-8 plain text and Markdown | Original line numbers. The reader keeps its handling of UTF-8 BOM, CRLF, LF, CR and blank lines. |
| UTF-8 CSV | The first record supplies headers. Rows keep the CSV record number, physical line range and original column order. The reader handles quotes, commas and newlines inside fields. Check the original for repeated or blank headers, inconsistent column counts and malformed quotes. |
| DOCX | Word document part, body paragraph number, table, row and cell column span. The reader keeps simple headers and horizontally merged headings. Check the original for tracked changes, vertical merges, fields, pictures and other content that was only partly read. Check headers and footers in the original. |
| XLSX | Sheet, row and A1 cell address. The view can associate successive data rows with nearby headers, including horizontally merged group headings. It keeps the formula, cell address and saved cached value or a missing-cache status. Check formula rows manually. The reader excludes automatically citing values that depend on display formatting, hidden rows, columns or sheets, and vertically merged cells. |
| Text PDF | Original page number and region, in PDF points from the top left. Poppler can locate isolated paragraphs even on pages with decorative text or tables. Regions with uncertain word order, overlapping text blocks or competing columns stay out of search. The optional reader below captures page, table, row, column and header locations for supported ruled tables. |
| Scanned or mixed PDF | The reading view identifies image-bearing pages and pages without native text. Download those pages for visual review. The reader skips OCR. |

The Word reader checks hidden style flags. If a style could hide a paragraph or table row, check the original to see what is visible. Word reader version 3 and Excel reader version 2 also recognize package media types declared by file extension. Excel can use consistently styled column headings when a neighboring column is empty in the data rows. If headings are uncertain, check the visible cell addresses against the original before citing the table.

Older Word and Excel reading views remain available for historical review. Import the same file or reselect the same WeKnora document to create a new reading view. The original digest identifies the same file, and the new knowledge version identifies the updated reading view. Start new work with the updated knowledge version.

The English preview uses English messages in new reading views. Existing pinned views and citations reopen as captured. Source wording and locations stay in the original language.

Use PDF reading locations to find the corresponding page. The text layer can include earlier clauses the page does not visibly show. Research marks these excerpts for verification. When confirming the test scope, compare each excerpt with the visible text, roles and applicable conditions on the original page. Check the page number and region. Mark matching excerpts as verified before QA Hub sends the design request. The run stores verified excerpts, the original digest and line ranges. Automation can pass the excerpt IDs from that research response in `checkedPdfSourceIds`.

PDF reading views can be partial. Open the original if a needed table, value or clause has no reliable location. Poppler does not assign column headings or infer table rows from visual alignment. Alternating row bands alone may still require manual reading in the original. Re-import an unchanged PDF or reselect the same WeKnora original after configuring or updating a reader. The original SHA-256 and earlier pinned views remain available. A changed reading view gets a new source version. Use the new knowledge version for a new run.

Poppler reader versions before version 3 are for historical review. Re-import the original to use the current reader's extraction-permission check in a new run. A PDF that requires a password to open or disallows copying stays available as an original without extracted passages.

## Confirm a row on the original PDF page

In **Project knowledge**, open the current local PDF and expand **Confirm a PDF table row**. Enter the original page number and open the page. Choose a row, then compare both highlighted fragments with the visible text and layout. Confirm the association and select **Save confirmed row**. Start research with the new knowledge version. Check applicability when choosing excerpts for your test.

This action works with repeated two-column layouts whose label and value each fit on one text line. Page images, cropping, rotation, staggered or overlapping text, and wrapped or extra columns can prevent a row from being offered. Open the verified original for other rows or when PDF permissions restrict the preview. The image and unconfirmed choices stay in QA Hub. Research can use the confirmed text and its citation through the existing model consent.

The original PDF stays byte-identical. QA Hub creates a new source and knowledge version and records both fragments, their page boxes and the operator's confirmation. Existing runs keep their pinned version. Reimporting the same bytes with the same automatic reading view keeps the confirmations. After a source or reader change, check the relevant rows again. Citation links reopen the confirmed row. The local preview requires `pdftoppm` alongside the other configured Poppler utilities.

On Windows, keep `pdffonts.exe` in that same directory. If Poppler reports certain missing startup fonts, QA Hub uses it to verify that the page uses other fonts and can resolve every required substitution. If the page cannot be verified, open the downloaded original for review.

A location identifies the cited words or cells. The QA workflow still checks version, applicability, exceptions, precedence and the result. A rule spanning pages may need citations from both pages. Repeated sentences can each point to their own page. Check which counter or table row they apply to. External search can suggest passages. Verify against the original version authorized for the run. The reading view shows limitations when the reader could not process some structures.

## Optional PDF readers

QA Hub includes readers for plain text, Markdown, CSV, DOCX and XLSX. The Linux container comes with Poppler. A standalone installation looks for `pdftotext`, `pdfimages` and `pdfinfo` together in `/usr/bin` on Linux or in `/opt/homebrew/bin`, `/usr/local/bin` and `/usr/bin` on macOS. Use `ASTRA_PDF_POPPLER_DIR` to point to the local absolute directory containing all three. A native Windows installation requires this setting to use Poppler. The personal launcher passes it only to the hub.

For text tables with clear headers and enclosed grid lines, you can use pdfplumber. Install it in a separate Python virtual environment and set `ASTRA_PDF_PYTHON` to the local absolute path to that environment's Python executable before launch. This takes precedence over Poppler. The hub reads the original bytes in Python isolated mode. Other services do not inherit the setting. If the reader is missing or fails, you can download the original and see the reason in the view. Optional PDF tools and model weights are outside the personal ZIP.

For a local virtual environment named `qa-pdf`, set the executable path before starting QA Hub.

```sh
export ASTRA_PDF_PYTHON="/absolute/path/to/qa-pdf/bin/python"
```

```powershell
$env:ASTRA_PDF_POPPLER_DIR = 'C:\Tools\poppler\Library\bin'
# Set this only if you configured pdfplumber.
$env:ASTRA_PDF_PYTHON = 'C:\Tools\qa-pdf\Scripts\python.exe'
```

## Original file handling

The Office reader loads only the required OOXML parts into memory. It rejects entity declarations, malformed archives, duplicate entries and inconsistent parts, and checks length and CRC. It never executes formulas, macros or external links. The hub sends PDFs to the configured reader over standard input and limits subprocess time and output. Source files, decompressed parts and derived views have resource limits. If a limit is reached, the view indicates that the original needs review.

Run `node --test apps/hub/test/readers.test.mjs` to check the built-in readers and available local PDF paths. Setting a working `ASTRA_PDF_PYTHON` also exercises ruled tables, locations on continuation pages and a table whose headers cannot be identified.
