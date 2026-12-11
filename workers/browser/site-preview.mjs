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
