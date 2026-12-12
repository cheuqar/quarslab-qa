(() => {
  'use strict';
  const selector = document.querySelector('#profile');
  const table = document.querySelector('.comparison');
  const observation = document.querySelector('#observation');
  const notes = {
    C1: ['C1 produced a complete design that needed revision.', 'The table shows 8/8 before and 7/8 after. Three checks depended on the information available at each stage. Review the five comparable checks separately and trace the 2 flagged claims out of 71 in the revision.'],
    G1: ['G1 met all eight checks at each stage, yet its design was incomplete.', 'Three checks asked different questions after clarification. The revised draft had 3 flagged claims out of 73. A perfect score on these eight checks still leaves claims to verify.'],
    G2: ['G2 produced a complete design that needed revision.', 'The totals of 7/8 and 8/8 include three stage-specific checks. Review how the new decision was used, then verify the 3 flagged claims out of 71 in the revision.'],
    C2: ['C2 produced a partial design.', 'The totals of 7/8 and 6/8 include three stage-specific checks. Review omissions separately from the 5 flagged claims out of 72 in the revised draft.']
  };
  function readRow() {
    const name = selector.value;
    const [heading, text] = notes[name];
    for (const row of table.tBodies[0].rows) {
      row.classList.toggle('selected', row.cells[0].textContent === name);
    }
    const paragraph = document.createElement('p');
    const emphasis = document.createElement('strong');
    emphasis.textContent = heading;
    paragraph.append(emphasis, ' ' + text);
    observation.replaceChildren(paragraph);
  }
  selector.addEventListener('change', readRow);
  window.addEventListener('pageshow', readRow);
  selector.parentElement.hidden = false;
  readRow();
})();
