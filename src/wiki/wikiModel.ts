import { WikiLocation } from '../api/client';
import { WikiPage, WikiV2 } from '../api/types';

/** URI scheme of wiki pages opened in the editor: adowiki://{wikiId}/{page path}.md */
export const WIKI_SCHEME = 'adowiki';

/** Where the wiki's pages are read and saved. A code wiki uses its first published branch. */
export function wikiLocation(wiki: WikiV2): WikiLocation {
  if (wiki.type !== 'codeWiki') {
    return { id: wiki.id };
  }
  const version = wiki.versions?.[0]?.version;
  return { id: wiki.id, branch: version ? version.replace(/^refs\/heads\//, '') : undefined };
}

/** Project wiki first, then code wikis by name. */
export function sortWikis(wikis: readonly WikiV2[]): WikiV2[] {
  return [...wikis].sort(
    (a, b) => Number(a.type === 'codeWiki') - Number(b.type === 'codeWiki') || a.name.localeCompare(b.name),
  );
}

/** The last segment of a page path: /Onboarding/Getting Started -> Getting Started. */
export function pageName(path: string): string {
  const parts = path.split('/').filter(Boolean);
  return parts[parts.length - 1] ?? '';
}

/** The path of a new page under a parent page, or under the root when the parent is /. */
export function childPagePath(parentPath: string, name: string): string {
  return `${parentPath.replace(/\/+$/, '')}/${name}`;
}

/** Sub-pages in the order the wiki shows them (its .order), then by name. */
export function sortedSubPages(page: WikiPage | undefined): WikiPage[] {
  return [...(page?.subPages ?? [])].sort(
    (a, b) =>
      (a.order ?? Number.MAX_SAFE_INTEGER) - (b.order ?? Number.MAX_SAFE_INTEGER) ||
      pageName(a.path).localeCompare(pageName(b.path)),
  );
}

/** Finds a page in a tree by path, ignoring case as Azure DevOps does. */
export function findPage(root: WikiPage | undefined, path: string): WikiPage | undefined {
  if (!root) {
    return undefined;
  }
  const target = normalizePagePath(path).toLowerCase();
  const visit = (page: WikiPage): WikiPage | undefined => {
    if (normalizePagePath(page.path).toLowerCase() === target) {
      return page;
    }
    for (const sub of page.subPages ?? []) {
      const found = visit(sub);
      if (found) {
        return found;
      }
    }
    return undefined;
  };
  return visit(root);
}

function normalizePagePath(path: string): string {
  const trimmed = path.replace(/\/+$/, '');
  return trimmed.startsWith('/') ? trimmed || '/' : `/${trimmed}`;
}

/**
 * Why a page name cannot be used, or undefined when it can. Azure DevOps keeps
 * a page as a file named after it, so the name cannot contain path separators
 * or #, and a sibling page cannot have the same name in any case.
 */
export function validatePageName(name: string, siblings: readonly string[]): string | undefined {
  if (!name.trim()) {
    return 'Enter a page name.';
  }
  if (name !== name.trim()) {
    return 'A page name cannot start or end with a space.';
  }
  if (/[/\\#]/.test(name)) {
    return 'A page name cannot contain /, \\ or #.';
  }
  if (name.startsWith('.')) {
    return 'A page name cannot start with a dot.';
  }
  if (siblings.some((s) => s.toLowerCase() === name.toLowerCase())) {
    return `There is already a page named "${name}" here.`;
  }
  return undefined;
}

/** The editor URI path for a page: /Onboarding/Getting Started -> /Onboarding/Getting Started.md */
export function pagePathToUriPath(pagePath: string): string {
  return `${normalizePagePath(pagePath)}.md`;
}

/** The page path for an editor URI path, or undefined when it does not name a page. */
export function uriPathToPagePath(uriPath: string): string | undefined {
  if (!uriPath.endsWith('.md')) {
    return undefined;
  }
  const path = normalizePagePath(uriPath.slice(0, -'.md'.length));
  return path === '/' ? undefined : path;
}

/** The page in the web UI, from the page or wiki link the API returns. */
export function pageWebUrl(wiki: WikiV2, page: Pick<WikiPage, 'path' | 'remoteUrl'> | undefined, projectUrl: string): string {
  if (page?.remoteUrl) {
    return page.remoteUrl;
  }
  const base = wiki.remoteUrl ?? `${projectUrl}/_wiki/wikis/${encodeURIComponent(wiki.name)}`;
  return page && page.path !== '/' ? `${base}?pagePath=${encodeURIComponent(page.path)}` : base;
}
