import { randomBytes } from 'crypto';
import sanitize from 'sanitize-html';

/**
 * HTML helpers for webviews. Webviews run with a strict Content Security
 * Policy (scripts only by nonce), and HTML that comes from Azure DevOps (work
 * item fields, comments, rendered Markdown) is passed through an allowlist
 * sanitizer: only formatting tags survive, with no ids, classes, data-* or
 * event attributes, and links only to http, https and mailto.
 *
 * Callers must also place sanitized HTML inside an element with the class
 * `untrusted`; the webview scripts ignore clicks inside such elements.
 */

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const OPTIONS: sanitize.IOptions = {
  allowedTags: [
    'a', 'abbr', 'b', 'blockquote', 'br', 'caption', 'code', 'col', 'colgroup', 'dd', 'del', 'details', 'div', 'dl', 'dt',
    'em', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'i', 'img', 'ins', 'kbd', 'li', 'mark', 'ol', 'p', 'pre', 's', 'samp',
    'small', 'span', 'strike', 'strong', 'sub', 'summary', 'sup', 'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'u', 'ul',
  ],
  allowedAttributes: {
    a: ['href', 'title'],
    img: ['src', 'alt', 'title', 'width', 'height'],
    td: ['colspan', 'rowspan', 'align'],
    th: ['colspan', 'rowspan', 'align', 'scope'],
    ol: ['start'],
    li: ['value'],
    details: ['open'],
  },
  allowedSchemes: ['http', 'https', 'mailto'],
  allowedSchemesByTag: { img: ['https', 'data'] },
  allowedSchemesAppliedToAttributes: ['href', 'src'],
  allowProtocolRelative: false,
  disallowedTagsMode: 'discard',
  // Remove the contents of these, not just the tags.
  nonTextTags: ['script', 'style', 'textarea', 'option', 'noscript', 'iframe', 'object', 'embed', 'svg', 'math', 'template'],
  transformTags: {
    // Only raster data images; never SVG.
    img: (tagName, attribs) => {
      const src = attribs.src ?? '';
      if (/^data:/i.test(src) && !/^data:image\/(png|jpe?g|gif|webp);/i.test(src)) {
        const { src: _drop, ...rest } = attribs;
        return { tagName, attribs: rest };
      }
      return { tagName, attribs };
    },
  },
};

export function sanitizeHtml(html: string): string {
  return sanitize(html, OPTIONS);
}

export function nonce(): string {
  return randomBytes(18).toString('base64').replace(/[+/=]/g, '');
}

/**
 * Client-side helpers shared by the webview scripts: click handling that
 * ignores untrusted content, and comment drafts kept in webview state so they
 * survive re-renders. Inserted into a nonce'd <script>.
 */
export const WEBVIEW_COMMON_SCRIPT = `
const vscode = acquireVsCodeApi();
const state = vscode.getState() || { drafts: {} };
function saveDrafts() { vscode.setState(state); }
function trusted(el) { return el && !el.closest('.untrusted'); }
function input(id) {
  const el = document.getElementById(id);
  return trusted(el) && el.tagName === 'TEXTAREA' ? el : undefined;
}
function showDrafts(root) {
  root.querySelectorAll('textarea[data-draft]').forEach((box) => {
    const saved = trusted(box) && state.drafts[box.id];
    if (saved) { box.value = saved; }
  });
}
showDrafts(document);
document.addEventListener('input', (ev) => {
  const box = ev.target;
  if (box.matches('textarea[data-draft]') && trusted(box)) { state.drafts[box.id] = box.value; saveDrafts(); }
});
function takeDraft(id) {
  const box = input(id);
  if (!box || !box.value.trim()) { return undefined; }
  const text = box.value;
  delete state.drafts[id];
  saveDrafts();
  return text;
}
window.addEventListener('message', (ev) => {
  const m = ev.data;
  if (m && m.type === 'restoreDraft' && typeof m.id === 'string') {
    state.drafts[m.id] = m.text;
    saveDrafts();
    const box = input(m.id);
    if (box) { box.value = m.text; }
    document.querySelectorAll('button[disabled][data-restore]').forEach((b) => { b.disabled = false; });
  }
});
`;
