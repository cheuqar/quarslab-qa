import { createHash } from 'node:crypto';
import { sha256 } from '../../knowledge/index.mjs';
import { observationScopeLabels, proofLimitLabels } from './review-details.mjs';

export const reportLabels = {
  state: {
    undrafted: 'Design incomplete', planned: 'Designed, not run', revise: 'Design needs revision, not run', blocked: 'Blocked',
    running: 'In progress', pass: 'Met expectations', fail: 'Difference found', inconclusive: 'Insufficient evidence',
    unreviewed: 'Awaiting independent results review', effect_unknown: 'Write outcome unknown',
    observed: 'Observation recorded', unobserved: 'No observation', not_run: 'Not run', proceed: 'Review cleared the case to run',
  },
  integrity: {
    missing: 'Materials missing', mismatch: 'Content or checksum mismatch', withheld: 'Withheld due to sharing restrictions',
    verified: 'Local materials verified', unavailable: 'Currently unavailable',
    outdated: 'Historical reading copy. Verify again', revoked: 'Permission or business decision revoked or denied',
    retained: 'Authorized retained version. Local original verified', version_changed: 'The source version changed. The previous version is unavailable',
    limited: 'The observation supports only part of the expected result',
  },
  write: {
    not_run: 'No execution data',
    response_rendered: 'The browser received and displayed the submission response',
    response_not_rendered: 'The browser could not confirm that the submission response was displayed',
    not_recorded: 'No submission was recorded',
    effect_unknown: 'Write outcome unknown. Check it in read-only mode first',
    record_reopened: 'A later independent read-only check found and reopened the same record',
    running: 'Read-only check in progress', interrupted: 'Read-only check interrupted', unknown: 'Read-only check could not confirm the result',
  },
  blocker: {
    account_scope_unverified: 'The authorized test workspace could not be verified.',
    authentication_failed: 'Sign-in did not finish.',
    sensitive_page: 'Capture stopped because the page might show sign-in details.',
    record_scope_unverified: 'The reopened record could not be verified as the record from this run.',
    record_lookup_missing: 'The site could not find the record from this run.',
    write_effect_unknown: 'The write outcome is unknown. Check it in read-only mode first.',
    browser_interrupted: 'The browser connection was interrupted.',
    hub_interrupted: 'QA Hub stopped before finishing the observations.',
    stopped: 'Work stopped before the remaining observations were completed.',
    observation_unavailable: 'The required observations were unavailable.',
  },
  capture: { reconstructed: 'Reconstructed signed-in view · Visible text excerpt', text_excerpt: 'Text visible in the browser' },
  guidance: {
    selected: 'The tester selected guidance. No browser model call with the note was recorded.',
    provided: 'The browser model received guidance. No use of a note to identify a field was verified.',
    measured: 'The independent review used a tester-confirmed label to identify a field. The expected result came from the reviewed test case.',
    unverified: 'The result records a tester-confirmed label, but the available material cannot verify its use.',
  },
  observationScope: observationScopeLabels,
  proofLimit: proofLimitLabels,
};

const escape = value => String(value ?? '').replace(/[&<>]/gu, character =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[character]);
const cspHash = value => createHash('sha256').update(value).digest('base64');

const styles = `
:root{color-scheme:light;--ink:#152c30;--muted:#405960;--paper:#f2f6f6;--line:#c9d8d9;--accent:#075952}
*{box-sizing:border-box}
body{background:var(--paper);color:var(--ink);margin:0;font:16px/1.6 system-ui,sans-serif;overflow-wrap:anywhere}
main{margin:auto;max-width:1050px;padding:2.5rem clamp(1rem,4vw,3rem) 4rem}
header{border-bottom:3px solid var(--accent);margin-bottom:1.5rem;padding-bottom:1rem}
h1,h2,h3{line-height:1.3;margin:0 0 .7rem}
h1{font-size:clamp(1.85rem,5vw,2.7rem)}
h2{font-size:1.4rem}
h3{font-size:1.14rem}
p{margin:.4rem 0 .8rem}
a{color:var(--accent);text-underline-offset:.2em}
article,section{background:white;border:1px solid var(--line);border-radius:.65rem;padding:clamp(.8rem,3vw,1.3rem);margin:1rem 0}
article article{border-left:3px solid var(--line);border-radius:.25rem}
article h2 + p{color:var(--muted)}
dl{display:grid;grid-template-columns:minmax(7.8rem,15%) 1fr;gap:.35rem .8rem;margin:.75rem 0}
dd{margin:0;white-space:pre-wrap;overflow-wrap:anywhere}
dt,summary,strong{font-weight:650}
details{margin-top:.6rem}
summary{cursor:pointer;color:var(--accent)}
blockquote{white-space:pre-wrap;overflow-wrap:anywhere;border-left:3px solid var(--line);margin:.45rem 0;padding-left:.8rem}
pre{font:13px/1.55 ui-monospace,monospace;white-space:pre-wrap;overflow-wrap:anywhere;background:var(--paper);padding:.75rem}
code{overflow-wrap:anywhere;font-size:.83em}
button{font:inherit;padding:.45rem .8rem;color:white;background:var(--accent);border:0;border-radius:.3rem;cursor:pointer}
button:disabled{opacity:.6}
li{margin:.3rem 0}
.note{color:var(--muted)}
.table-wrap{overflow:auto}
table{border-collapse:collapse;width:100%;text-align:left}
th,td{padding:.65rem;border-bottom:1px solid var(--line);min-width:8rem;vertical-align:top;white-space:pre-wrap;overflow-wrap:anywhere}
@media(max-width:530px){dl{display:block}dd{margin:0 0 .45rem}}
@media print{body{background:white}button{display:none}}
`;
export const reportStyleHash = cspHash(styles);

const verifyScript = `
'use strict';
const button = document.querySelector('#verify-evidence');
const status = document.querySelector('#verification-result');
const sha = async value => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))),
  n => n.toString(16).padStart(2, '0')).join('');
button.disabled = !globalThis.crypto?.subtle;
if (button.disabled) status.textContent = 'This browser cannot verify checksums in this file. The evidence remains unverified.';
button.addEventListener('click', async () => {
  button.disabled = true;
  status.textContent = 'Verifying…';
  const problems = [];
  try {
    const expected = JSON.parse(document.querySelector('#integrity-reference').textContent);
    const manifest = document.querySelector('#manifest');
    if (!manifest || await sha(manifest.textContent) !== expected.manifest) problems.push('The JSON manifest is missing or has changed.');
    const current = Array.from(document.querySelectorAll('[data-report-value]'), node => [Number(node.dataset.reportValue), node.textContent]);
    if (await sha(JSON.stringify(current)) !== expected.report) problems.push('Data displayed in the report is missing or has changed.');
    const embedded = Array.from(document.querySelectorAll('pre[data-evidence]'));
    for (const [key, digest] of expected.evidence) {
      const matches = embedded.filter(node => node.dataset.evidence === key);
      if (matches.length !== 1) problems.push(key + ' is missing or appears more than once.');
      else if (await sha(matches[0].textContent) !== digest) problems.push(key + ' has changed and its checksum does not match.');
    }
    if (embedded.some(node => !expected.evidence.some(([key]) => key === node.dataset.evidence))) {
      problems.push('Some evidence is missing from the manifest.');
    }
    status.textContent = problems.length ? problems.join(' ') :
      'The report data and JSON manifest match their checksums. Attached excerpts verified: ' + expected.evidence.length + '.';
  } catch {
    status.textContent = 'Verification could not complete. Ask the sender for a trusted copy.';
  } finally {
    button.disabled = false;
  }
});
`;

function sourceLocator(locator) {
  if (!locator) return '';
  const { startLine, endLine, native } = locator;
  const reading = startLine === endLine ? `line ${startLine}${locator.startColumn ? `, columns ${locator.startColumn}–${locator.endColumn}` : ''}` : `lines ${startLine}–${endLine}`;
  if (native?.kind === 'pdf-table-row') return `PDF page ${native.page} · Table ${native.table}, row ${native.row} (reading copy ${reading})`;
  if (native?.kind === 'pdf-region') return `PDF page ${native.page} (reading copy ${reading})`;
  if (native?.kind === 'pdf-confirmed-row') return `PDF page ${native.page} · Operator-confirmed row (reading copy ${reading})`;
  if (native?.kind === 'docx-paragraph') return `Word paragraph ${native.paragraph} (reading copy ${reading})`;
  if (native?.kind === 'docx-row') return `Word table ${native.table}, row ${native.row} (reading copy ${reading})`;
  if (native?.kind === 'xlsx-cell' || native?.kind === 'xlsx-row') return `Excel ${native.sheet ?? ''} row ${native.row} (reading copy ${reading})`;
  if (native?.kind === 'csv-row') return `CSV record ${native.row} (reading copy ${reading})`;
  return `Original ${reading}`;
}

function stateMessage(record) {
  if (record.sourceRestriction) return 'Ask the source owner to confirm sharing permission. This copy shows status only.';
  if (record.designState === 'mismatch') return 'Verify the pinned design first. The current record is for historical reference.';
  if (record.executionStatus === 'effect_unknown') return 'Use the reference from this run to check the record in read-only mode. If you find it, review the original checks as well.';
  if (record.executionStatus === 'fail') return 'Compare the expected results with the observations below to confirm which version and scope the difference applies to.';
  if (record.executionStatus === 'planned') return 'To run the test, return to the original project and confirm its scope and authorized actions.';
  if (record.executionStatus === 'revise') return 'Address the design review findings, then save and review a revised version.';
  if (record.executionStatus === 'blocked') return 'Check the observations and evidence for each check before deciding whether to continue.';
  if (record.executionStatus === 'inconclusive' || record.executionStatus === 'unreviewed') return 'Verify missing observations or complete the independent review first.';
  if (record.executionStatus === 'pass' && record.checks.some(check => check.evidence.some(handle =>
    record.evidence.find(item => item.handle === handle)?.state !== 'verified'))) {
    return 'The original verdict is shown here. Ask the sender about gaps in the cited materials before relying on it.';
  }
  return '';
}

export function reportHtml(manifest, attachments) {
  const visible = [];
  const value = text => {
    const normalized = String(text ?? '').toWellFormed();
    const index = visible.length;
    visible.push(normalized);
    return `<span data-report-value="${index}">${escape(normalized)}</span>`;
  };
  const field = (label, content) => `<dt>${label}</dt><dd>${value(content)}</dd>`;
  const paragraph = content => `<p>${value(content)}</p>`;
  const state = key => reportLabels.state[key] ?? 'Unverified';
  const integrity = key => reportLabels.integrity[key] ?? 'Unverified';
  const citations = (sources, section, caseNumber) => sources.map((source, i) =>
    `<li id="source-${caseNumber}-${section}-${i + 1}">${value(source.title ? `${source.title} · Version ${source.version} · ${sourceLocator(source.locator)}` : 'Source content unavailable')}
    <p class="note">${value(integrity(source.state))}</p>
    ${source.quote ? `<blockquote>${value(source.quote)}</blockquote>` : ''}
    ${source.git ? `<details><summary>Git revision and reader</summary><dl>
    ${field('Service', source.git.host)}
    ${field('Repository', source.git.repository + ' · ID ' + source.git.repositoryId)}
    ${field('Path', source.git.path)}${field('Requested revision', source.git.ref)}
    ${field('Commit', source.git.commit)}${field('Blob', source.git.blob)}
    ${field('Imported', source.git.importedAt)}${field('Reader', source.reader.tool + ' · ' + source.reader.version)}
    ${source.quoteSha256 ? field('Quote SHA-256', source.quoteSha256) : ''}</dl></details>` : ''}
    ${source.originalSha256 ? `<details><summary>Original source checksum</summary><code>${value(source.originalSha256)}</code></details>` : ''}</li>`).join('');
  const overview = `<section><h2>Results at a glance</h2><ul>${manifest.cases.map((record, i) =>
    `<li><a href="#case-${i + 1}">${value(record.title || record.case)}</a>
    ${value(record.snapshot ? ` · Knowledge v${record.snapshot}` : '')} <strong>${value(state(record.executionStatus))}</strong>
    ${record.testerGuidance ? value(' · Tester guidance selected') : ''}
    ${record.sourceRestriction ? value(' · Some content withheld due to sharing permissions') : ''}</li>`).join('')}</ul></section>`;
  const comparison = manifest.comparison && (() => {
    const { before, after, reasons, comparable } = manifest.comparison;
    const [oldCase, newCase] = [manifest.cases[before - 1], manifest.cases[after - 1]];
    const basisPreview = (record, other, caseNumber) => {
      const basis = record.adoptedBasis ?? [];
      if (basis.length) {
        const shared = new Set((other.adoptedBasis ?? []).map(({ quote }) => quote));
        const changed = basis.map((source, index) => ({ source, index })).filter(({ source }) => !shared.has(source.quote));
        const entries = changed.length ? changed : [{ source: basis[0], index: 0 }];
        return entries.slice(0, 4).map(({ source, index }) => {
          const excerpt = source.quote.length > 230 ? source.quote.slice(0, 230).toWellFormed() + '[Excerpt]' : source.quote;
          return `<p><a href="#source-${caseNumber}-rules-${index + 1}">${value(`${source.title} · v${source.version} · ${sourceLocator(source.locator)}`)}</a><br>${value(excerpt)}</p>`;
        }).join('') + `<a href="#rules-${caseNumber}">View rules used in this case</a>`;
      }
      const checked = record.checks.findIndex(check => check.source.some(source => source.quote));
      if (checked < 0) return value('No readable quote');
      const found = record.checks[checked].source.findIndex(source => source.quote);
      const source = record.checks[checked].source[found];
      const quote = source.quote.length > 230 ? source.quote.slice(0, 230).toWellFormed() + '[Excerpt]' : source.quote;
      return `<a href="#source-${caseNumber}-${checked + 1}-${found + 1}">${value(`${source.title} · v${source.version} · ${sourceLocator(source.locator)}`)}</a><br>${value(quote)}`;
    };
    const rows = [
      ['Knowledge version', oldCase.snapshot, newCase.snapshot],
      ['Target version (tester-reported)', oldCase.targetBuild, newCase.targetBuild],
      ['Test values', oldCase.inputs.map(i => `${i.name} ${i.value || '(blank)'}`).join('\n'),
        newCase.inputs.map(i => `${i.name} ${i.value || '(blank)'}`).join('\n')],
      ['Expected result', oldCase.checks.map(check => check.expected).filter(Boolean).join('\n'),
        newCase.checks.map(check => check.expected).filter(Boolean).join('\n')],
      ['Observations during the run', oldCase.checks.map(check => check.observation).filter(Boolean).join('\n'),
        newCase.checks.map(check => check.observation).filter(Boolean).join('\n')],
      ['Execution and result', state(oldCase.executionStatus), state(newCase.executionStatus)],
      ...(oldCase.testerGuidance || newCase.testerGuidance ? [['Tester guidance',
        ...[oldCase, newCase].map(record => reportLabels.guidance[record.testerGuidance] || 'No guidance recorded')]] : []),
    ];
    return `<section><h2>Before and after</h2>
      ${paragraph(comparable ? 'The recorded conditions match. Compare the rules and observations from each run below.' : 'Conditions changed or some verification material is missing. This comparison alone cannot confirm a fix.')}
      ${reasons.length ? `<ul>${reasons.map(reason => `<li>${value(reason)}</li>`).join('')}</ul>` : ''}
      <div class="table-wrap"><table><thead><tr><th scope="col">Comparison</th><th scope="col">Original <a href="#case-${before}">${value(oldCase.case)}</a></th>
      <th scope="col">Rerun <a href="#case-${after}">${value(newCase.case)}</a></th></tr></thead>
      <tbody><tr><th scope="row">Excerpts from rules used</th><td>${basisPreview(oldCase, newCase, before)}</td><td>${basisPreview(newCase, oldCase, after)}</td></tr>
      ${rows.map(([caption, ...values]) => `<tr><th scope="row">${caption}</th>${values.map(item => `<td>${value(item || 'Unverified or unavailable')}</td>`).join('')}</tr>`).join('')}</tbody></table></div></section>`;
  })();
  const cases = manifest.cases.map((record, i) => {
    const number = i + 1;
    const name = record.title || record.case;
    const relatedEvidence = record.evidence.map(item => {
      const copy = attachments.find(attachment => attachment.key === `C${number}-${item.handle}`);
      return `<li id="evidence-${number}-${item.handle}">${value(`${item.label} · ${integrity(item.state)} · ${item.included ? 'Text excerpt attached' :
        item.selected ? 'Selected but unavailable to attach' : 'Not attached'}`)}
        ${item.observationId || item.originalSha256 ? `<details><summary>Observation source and checksums</summary><dl>
        ${item.observationId ? field('Observation ID', item.observationId) : ''}
        ${item.originalSha256 ? field('Original evidence checksum', item.originalSha256) : ''}
        ${item.exportedSha256 ? field('Attached excerpt checksum', item.exportedSha256) : ''}
        </dl></details>` : ''}
        ${copy ? `<details><summary>Read attached text excerpt</summary><pre data-evidence="${copy.key}">${escape(copy.copy)}</pre></details>` : ''}</li>`;
    }).join('');
    return `<article id="case-${number}"><h2>${value(name)}</h2><p><strong>${value(state(record.executionStatus))}</strong></p>
    <dl>${field('Pinned knowledge version', record.snapshot ?? 'Unverified')}${field('Test scope', record.scope || 'Unavailable')}
    ${field('Target version (tester-reported)', record.targetBuild || 'Not recorded')}
    ${record.testerGuidance ? field('Tester guidance', reportLabels.guidance[record.testerGuidance]) : ''}
    ${record.designReview ? field('Design review', state(record.designReview)) : ''}
    ${record.designReason ? field('Design review summary', record.designReason) : ''}
    ${record.resultVerdict ? field('Original results review', state(record.resultVerdict)) : ''}
    ${record.resultSummary ? field('Original review summary', record.resultSummary) : ''}
    ${field('Observed submission response', reportLabels.write[record.write.state])}
    ${record.write.httpStatus ? field('Response status shown in the browser', record.write.httpStatus) : ''}
    ${record.write.reconciliation ? field('Later read-only check', reportLabels.write[record.write.reconciliation]) : ''}
    </dl>
    ${record.adoptedBasis?.length ? `<details id="rules-${number}"><summary>Rules used and their source locations</summary><ul>${citations(record.adoptedBasis, 'rules', number)}</ul></details>` : ''}
    ${record.designNotes?.length ? `<details><summary>Design review notes</summary><ul>${record.designNotes.map(note => `<li>${value(note)}</li>`).join('')}</ul></details>` : ''}
    ${record.sourceRestriction ? paragraph(integrity(record.sourceRestriction)) : ''}
    ${record.protectedView ? '<p class="note">The signed-in view was reconstructed from saved screen text. Use it to review the content. The original pixels and layout are unavailable.</p>' : ''}
    ${record.inputs.length ? `<details open><summary>Fixed test data</summary><dl>${record.inputs.map(({ name: dataName, value: dataValue }) =>
      `<dt>${value(dataName)}</dt><dd>${value(dataValue || '(blank)')}</dd>`).join('')}</dl></details>` : ''}
    ${record.checks.length ? record.checks.map((check, index) =>
      `<article><h3>${value(check.title || `Check ${index + 1}`)}</h3><dl>
      ${field('Expected result', check.expected || 'Unavailable')}${field('Observation status for this run', state(check.observationState))}
      ${check.testerGuidance ? field('Tester-confirmed label',
        `Note version ${check.testerGuidance.version} identified “${check.testerGuidance.field}” as “${check.testerGuidance.label}” on the page.`) : ''}
      ${check.blocker ? field('Reason blocked', reportLabels.blocker[check.blocker]) : ''}
      ${reportLabels.observationScope[check.observationScope] ? field('What was observed', reportLabels.observationScope[check.observationScope]) : ''}
      ${check.observation && check.observation !== check.reviewedQuote ? field('Recorded observation', check.observation) : ''}
      ${check.verdict ? field('Original verdict for this check', state(check.verdict)) : ''}
      ${check.currentVerdict && check.currentVerdict !== check.verdict ? field('Verdict supported by available evidence', state(check.currentVerdict)) : ''}
      ${check.verdict ? field('Evidence status', integrity(check.proof)) : ''}
      ${check.proofLimit ? field('Missing evidence', reportLabels.proofLimit[check.proofLimit]) : ''}
      ${check.reason ? field('Reason for verdict', check.reason) : ''}
      ${check.reviewedQuote ? field('Evidence excerpt', check.reviewedQuote) : ''}
      </dl>${check.evidence.length ? `<p>Related observations ${check.evidence.map(handle => {
        const item = record.evidence.find(row => row.handle === handle);
        const marker = check.reviewedObservation === handle ? ' (reviewed excerpt)' : '';
        return `<a href="#evidence-${number}-${handle}">${value(item.label + marker)}</a>`;
      }).join(' · ')}</p>` : '<p class="note">This check has no related observations.</p>'}
      ${check.designNotes?.length ? `<details><summary>Design review notes for this check</summary><ul>${check.designNotes.map(note => `<li>${value(note)}</li>`).join('')}</ul></details>` : ''}
      ${check.source.length ? `<p><strong>Pinned sources</strong></p><ul>${citations(check.source, index + 1, number)}</ul>` :
        '<p class="note">No traceable pinned quotes.</p>'}</article>`).join('') : '<p>There are no verifiable checks.</p>'}
    ${relatedEvidence ? `<h3>Observations and selected evidence</h3><ul>${relatedEvidence}</ul>` : ''}
    ${stateMessage(record) ? `<p><strong>Next step</strong> ${value(stateMessage(record))}</p>` : ''}
    </article>`;
  }).join('');
  const redactions = manifest.redactions.length ? paragraph(`Redactions: ${manifest.redactions.join(', ')}.`) :
    '<p>No additional redactions were applied to these excerpts.</p>';
  const json = JSON.stringify(manifest, null, 2);
  const body = `<main><header><h1>QA report for sharing</h1><p>Cases: ${manifest.cases.length}. Verifiable text excerpts: ${attachments.length}.</p></header>
${overview}${comparison || ''}${cases}
<section><h2>Sharing scope and limitations</h2>
${manifest.cases.some(record => record.testerGuidance) ? '<p>For cases with tester guidance, this report omits private notes, their identifiers and free-form commentary that could repeat them. The verified field names and evidence excerpts remain visible.</p>' : ''}
<p>The report leaves out original source files, screenshots, video, sign-in and model settings, site URLs and full logs. Recognizable credentials and paths were redacted. Review the remaining content before sharing. Attached excerpts come from saved observations whose checksums were verified.</p>
<p>Checksums verify the data inside this file. The sender, site state and business conclusions require separate verification. If the entire file and its checksums were replaced, only comparison with a trusted copy can reveal the change.</p>
<p>The browser records what was visible on the site. Verify actual writes and changes separately against the site records. QA Hub cannot recall copies after sharing.</p>
${redactions}
<h3>File integrity</h3>
<button id="verify-evidence" type="button" disabled>Verify attached evidence</button>
<p id="verification-result" role="status">This copy has yet to be verified.</p>
<details><summary>Machine-readable JSON manifest</summary><pre id="manifest">${escape(json)}</pre></details></section>
</main>`;
  // Compare in reading order. Some sections build subordinate markup before their headings.
  const ordered = Array.from(body.matchAll(/<span data-report-value="(\d+)">/gu), ([, index]) => [Number(index), visible[index]]);
  const integrityReference = JSON.stringify({
    manifest: sha256(json),
    report: sha256(JSON.stringify(ordered)),
    evidence: attachments.map(({ key, copy }) => [key, sha256(copy)]),
  });
  return Buffer.from(`<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'sha256-${cspHash(verifyScript)}'; style-src 'sha256-${reportStyleHash}'; base-uri 'none'; form-action 'none'; object-src 'none'">
<title>QA report for sharing</title><style>${styles}</style></head>
<body>${body}
<script id="integrity-reference" type="application/json">${integrityReference}</script>
<script>${verifyScript}</script></body></html>`);
}
