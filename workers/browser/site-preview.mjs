import { safeUrl } from './policy.mjs';

export async function inspectForms(page, origin) {
  const candidates = await page.evaluate(() => {
    const found = [];
    for (const button of document.querySelectorAll('button, input[type="submit"]')) {
      const form = button.form;
      if (!form || form.querySelector('input[type="password"]') ||
          button.type !== 'submit' || button.matches(':disabled') ||
          !button.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
      const method = button.getAttribute('formmethod') ?? form.getAttribute('method');
      const target = button.getAttribute('formtarget') ?? form.getAttribute('target');
      const action = button.getAttribute('formaction') ?? form.getAttribute('action');
      if (method?.toLowerCase() !== 'post' || (target && target.toLowerCase() !== '_self')) continue;
      try {
        const url = action ? new URL(action, document.baseURI) : new URL(location.href);
        const label = (button.getAttribute('aria-label') || button.textContent || button.getAttribute('value') || '')
          .trim().replace(/\s+/gu, ' ').slice(0, 120);
        if (url.origin === location.origin && label) found.push({ label, url: url.href });
      } catch {
        // Invalid form actions cannot be suggested.
      }
      if (found.length >= 40) break;
    }
    return found;
  });
  const matches = candidates.filter(({ url }) => safeUrl(url)?.origin === origin && !/[?#]/u.test(url));
  return [...new Map(matches.map(form => [JSON.stringify([form.url, form.label]), form])).values()];
}

const nativeSubmitButtons = 'button, input[type="submit"]';

// Runs in the browser. The selected submitter and the page's own hidden
// fields supply the entire request body. No tester or model values are filled.
function presetForm(button, includeBody) {
  const form = button.form;
  if (!form || button.type !== 'submit' || button.matches(':disabled') || !button.name ||
      !button.checkVisibility({ opacityProperty: true, visibilityProperty: true }) ||
      form.method !== 'post' || form.enctype !== 'application/x-www-form-urlencoded' ||
      (form.target && form.target !== '_self') ||
      ['formaction', 'formmethod', 'formenctype', 'formtarget'].some(name => button.hasAttribute(name))) return null;
  const action = new URL(HTMLFormElement.prototype.getAttribute.call(form, 'action') || location.href, document.baseURI);
  if (action.origin !== location.origin || action.search || action.hash ||
      [...form.elements].some(node => node !== button && !node.matches(':disabled') &&
        !['hidden', 'submit', 'button', 'reset'].includes(node.type))) return null;
  const normalize = text => text.trim().replace(/\s+/gu, ' ');
  const visible = normalize(button.innerText || button.value || '');
  const labelledBy = (button.getAttribute('aria-labelledby') ?? '').trim().split(/\s+/u)
    .map(id => document.getElementById(id)).filter(Boolean).map(node => node.innerText).join(' ');
  const label = normalize(labelledBy || button.getAttribute('aria-label') || visible);
  if (!label || label.length > 100) return null;
  return {
    label, visible: visible.slice(0, 180), url: action.href,
    ...(includeBody ? { body: new URLSearchParams(new FormData(form, button)).toString() } : {}),
  };
}

export async function inspectPresetForms(page) {
  const buttons = await page.$$(nativeSubmitButtons);
  try {
    const candidates = [];
    for (const button of buttons) {
      const candidate = await button.evaluate(presetForm, false);
      if (candidate && safeUrl(candidate.url) && (await page.getByRole('button', { name: candidate.label, exact: true }).count()) === 1) {
        candidates.push(candidate);
      }
    }
    return candidates;
  } finally {
    await Promise.allSettled(buttons.map(button => button.dispose()));
  }
}

export async function selectPresetForm(page, { button, submitPath }, origin) {
  const selected = page.getByRole('button', { name: button, exact: true });
  if (await selected.count() !== 1) return null;
  const form = await selected.evaluate(presetForm, true);
  return form?.url === origin + submitPath ? { selected, body: form.body } : null;
}
