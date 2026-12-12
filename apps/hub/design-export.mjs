import { createHash } from 'node:crypto';
import { citations, digest, strictSources } from '../../engine/contracts.mjs';
import { sha256 } from '../../knowledge/index.mjs';

function gitReference(git) {
  if (!git) return;
  const { provider, host, commit, blob, importedAt, repository, repositoryId, ref, path } = git;
  return { provider, host, commit, blob, importedAt, ...(git.privateAccess ? { privateDetailsWithheld: true } :
    { repository, repositoryId, ref, path }) };
}

// Only the confirmed case, applicable decisions and cited words leave the local workspace.
// Avoid raw research history, login bindings, site policy, unused passages and model receipts.
export function designExport(run, snapshot) {
  const design = run.design.result.data;
  const review = run.designReview.result.data;
  const { sources, scope, question, clarifications, decisions, designMode, confirmedAt } = run.confirmation;
  const sourceMap = strictSources(sources);
  function withCitations({ citations: refs, ...row }) {
    const checked = citations(refs, sourceMap);
    if (digest(checked) !== digest(refs)) throw new Error('Inconsistent citations');
    return { ...row, citations: checked.map(ref => ({ ...ref, quoteSha256: sha256(ref.quote) })) };
  }
  const { testCase } = design;
  const payload = {
    schema: 'quarslab-qa/design-export/1',
    purpose: 'Review the business test. This file contains no execution authorization or test result.',
    runId: run.id, parentRunId: run.revision?.parentRunId ?? run.rerun?.parentRunId,
    version: { knowledge: snapshot.number, snapshotId: snapshot.id, designDigest: design.digest,
      businessDigest: design.businessDigest, sourceInputDigest: design.sourceInputDigest },
    scope, question, designMode, confirmedAt, clarifications,
    decisions: decisions?.map(({ question, answer, scope, confirmedAt }) => ({ question, answer, scope, confirmedAt })),
    scenario: design.scenario, boundary: design.boundary, rules: design.sourceKnowledge.rules.map(withCitations),
    testCase: { ...testCase, checks: testCase.checks.map(withCitations) },
    review, bindingPlan: design.bindingPlan,
    sources: sources.map(({ id, documentId, version, title, locator, text, sha256: originalSha256, git, evidence }) => {
      const source = snapshot.sources.find(entry => entry.id === documentId);
      const { tool, version: readerVersion } = source.reader ?? { tool: 'utf8-lines', version: '1' };
      const locations = evidence?.locations?.map(location => Object.fromEntries([
        'kind', 'page', 'box', 'table', 'paragraph', 'sheet', 'row', 'startLine', 'endLine', 'headerStartLine', 'headerEndLine',
      ].filter(key => location?.[key] !== undefined).map(key => [key, location[key]])));
      return { id, documentId, version, title: git?.privateAccess ? title.split('/').at(-1) : title,
        originalSha256, git: gitReference(git), locator, locations, excerptSha256: sha256(text),
        reader: { tool, version: readerVersion, viewSha256: source.viewSha256 } };
    }),
  };
  return { ...payload, exportDigest: digest(payload) };
}

const styles = `
*{box-sizing:border-box}
body{max-width:52rem;margin:0 auto;padding:clamp(1rem,4vw,3rem);font:16px/1.5 system-ui,sans-serif;color:#172d27;overflow-wrap:anywhere}
header{border-top:5px solid #136448;padding-top:1rem}
h1,h2,h3,p{margin:0 0 .5rem}
h1{line-height:1.2;font-size:1.9rem}
h2{margin-top:1.5rem;padding-top:.7rem;border-top:1px solid #aebfb8;font-size:1.15rem}
h3{font-size:1rem}
small,footer{color:#425952;font-size:.85rem}
article{margin:.9rem 0}
blockquote{margin:.5rem 0 .8rem;padding:.25rem .8rem;border-left:3px solid #6b9c8c}
ul,ol{margin-top:.25rem;padding-left:1.5rem}li{margin-bottom:.35rem}
code{font-size:.85em}bdi{white-space:pre-wrap}
@page{margin:16mm}
@media print{body{font-size:10pt;padding:0}article,li,blockquote{break-inside:avoid}h1,h2,h3{break-after:avoid}}
`;
const styleHash = createHash('sha256').update(styles).digest('base64');
export const designCsp = `default-src 'none'; style-src 'sha256-${styleHash}'; base-uri 'none'; form-action 'none'`;
const escape = value => String(value ?? '').replace(/[&<>]/gu, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
const text = value => `<bdi>${escape(value)}</bdi>`;
const paragraph = value => `<p>${text(value)}</p>`;
const list = (items, render, tag = 'ul') => `<${tag}>${items.map(item => `<li>${render(item)}</li>`).join('')}</${tag}>`;

function passage(source, range) {
  const native = source.locations?.[range.startLine - source.locator.startLine];
  return [source.id, source.title, 'v' + source.version, native?.page && 'page ' + native.page,
    native?.sheet && 'sheet ' + native.sheet, native?.row && 'row ' + native.row,
    native?.paragraph && 'paragraph ' + native.paragraph,
    range.startLine === range.endLine ? 'line ' + range.startLine : `lines ${range.startLine}–${range.endLine}`,
    range.startColumn && `columns ${range.startColumn}–${range.endColumn}`].filter(Boolean).join(' · ');
}

// All dynamic strings are text nodes. No script, remote assets, active links or forms.
export function designHtml(data) {
  const { testCase: plan, review, version } = data;
  const sourceMap = new Map(data.sources.map(source => [source.id, source]));
  const quotes = refs => refs.map(ref => `<blockquote>${paragraph(ref.quote)}<small>${text(passage(sourceMap.get(ref.id), ref.locator))}</small></blockquote>`).join('');
  const verdict = { proceed: 'Design reviewed', revise: 'Revision requested', blocked: 'Design blocked' }[review.verdict];
  const binding = data.bindingPlan.status === 'needs_confirmation' ? 'Automated saving requires a verified confirmation and same-record lookup.' :
    data.bindingPlan.status === 'specified' ? 'The starting document and its fields still need on-screen verification.' :
      'Verify the record and locate the controls during an authorized run.';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${designCsp}">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Test design · ${escape(plan.title)}</title>
<style>${styles}</style></head><body>
<header><small>quarslab QA · Test design · Knowledge version ${text(version.knowledge)}</small>
<h1>${text(plan.title)}</h1>${paragraph(data.scenario.objective)}
<p><strong>${text(verdict)}</strong> · ${text(review.summary)}</p>
${review.findings.length ? list(review.findings, row => text([row.severity, row.checkId, row.stepId, row.issue].filter(Boolean).join(' · '))) : ''}
<small>${text(data.purpose)} ${binding}</small></header>
<h2>Confirmed scope</h2>${paragraph(data.scope)}
${(data.clarifications ?? []).map(item => list(item.questions, text) + paragraph(item.answer)).join('')}
${(data.decisions ?? []).map(item => `<article><h3>${text(item.question)}</h3>${paragraph(item.answer)}<small>Applies to ${text(item.scope)}</small></article>`).join('')}
${data.boundary ? paragraph(`${data.boundary.field} · ${data.boundary.position} · ${data.boundary.value}`) : ''}
${plan.preconditions.length ? '<h2>Preconditions</h2>' + list(plan.preconditions, text) : ''}
${plan.testData.length ? '<h2>Test data</h2>' + list(plan.testData, item => `${text(item.name)} = <code>${text(JSON.stringify(item.value))}</code>`) : ''}
<h2>Steps</h2>${list(plan.steps, item => `${text(item.instruction)} <small>· ${text(item.id)}</small>`, 'ol')}
<h2>Expected results and evidence</h2>${plan.checks.map(item => `<article><h3>${text(item.title)} · ${text(item.stepId)}</h3>
${paragraph(item.expected)}${item.observation ? paragraph(item.observation) : ''}${quotes(item.citations)}</article>`).join('')}
<h2>Sources and versions</h2>${data.sources.map(source => `<article><h3>${text(passage(source, source.locator))}</h3>
${source.git ? paragraph([source.git.host, source.git.repository, source.git.commit, source.git.path,
    source.git.privateDetailsWithheld && 'Private repository details withheld'].filter(Boolean).join(' · ')) : ''}
<small>${text(source.reader.tool)} · ${text(source.reader.version)} · Original SHA-256 <code>${text(source.originalSha256)}</code></small></article>`).join('')}
<footer>Run ${text(data.runId)}<br>Design SHA-256 <code>${text(version.designDigest)}</code><br>JSON export digest <code>${text(data.exportDigest)}</code></footer>
</body></html>`;
}
