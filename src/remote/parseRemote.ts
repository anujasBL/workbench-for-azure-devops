/**
 * Parses git remote URLs that point at Azure DevOps Services.
 *
 * Supported forms (all case-insensitive on the host):
 *   https://dev.azure.com/{org}/{project}/_git/{repo}
 *   https://{user}@dev.azure.com/{org}/{project}/_git/{repo}
 *   https://dev.azure.com/{org}/_git/{repo}                      (project named like the repo)
 *   https://{org}.visualstudio.com/{project}/_git/{repo}
 *   https://{org}.visualstudio.com/DefaultCollection/{project}/_git/{repo}
 *   https://{org}.visualstudio.com/_git/{repo}
 *   ... any of the above with /_git/_optimized/{repo} or /_git/_full/{repo}
 *   git@ssh.dev.azure.com:v3/{org}/{project}/{repo}
 *   ssh://git@ssh.dev.azure.com[:22]/v3/{org}/{project}/{repo}
 *   {org}@vs-ssh.visualstudio.com:v3/{org}/{project}/{repo}
 *   ssh://{org}@vs-ssh.visualstudio.com[:22]/v3/{org}/{project}/{repo}
 *   ssh://{org}@{org}.visualstudio.com:22/[DefaultCollection/]{project}/_ssh/{repo}
 *
 * This module has no dependency on the vscode API so it can be unit tested.
 */

export interface AdoRemote {
  /** Organization name exactly as it appears in the remote (case preserved). */
  organization: string;
  /** Project name, decoded (may contain spaces). */
  project: string;
  /** Repository name, decoded (may contain spaces). */
  repository: string;
  /** REST base URL for the organization, always in the dev.azure.com form. */
  orgUrl: string;
  /** Web URL of the repository, for "open in browser". */
  webUrl: string;
}

const DEV_AZURE_HOST = 'dev.azure.com';
const SSH_DEV_AZURE_HOST = 'ssh.dev.azure.com';
const VS_SSH_HOST = 'vs-ssh.visualstudio.com';
const VISUALSTUDIO_SUFFIX = '.visualstudio.com';
const DEFAULT_COLLECTION = 'defaultcollection';

export function parseAdoRemote(rawUrl: string | undefined | null): AdoRemote | undefined {
  if (!rawUrl) {
    return undefined;
  }
  const url = rawUrl.trim();
  if (!url) {
    return undefined;
  }

  // scp-like SSH syntax: [user@]host:path (no scheme, no slash before the colon)
  const scpMatch = /^(?:([^@/\s]+)@)?([^:/\s]+):(?!\/\/)(.+)$/.exec(url);
  if (scpMatch && !/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) {
    return parseSshPath(scpMatch[2], scpMatch[3]);
  }

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }

  const protocol = parsed.protocol.toLowerCase();
  const host = parsed.hostname.toLowerCase();
  const segments = splitPath(parsed.pathname);
  if (!segments) {
    return undefined;
  }

  if (protocol === 'ssh:') {
    return parseSshPath(host, segments.join('/'));
  }
  if (protocol !== 'https:' && protocol !== 'http:') {
    return undefined;
  }

  if (host === DEV_AZURE_HOST) {
    // /{org}/{project}/_git/{repo} or /{org}/_git/{repo}
    if (segments.length < 3) {
      return undefined;
    }
    const [organization, ...rest] = segments;
    return fromGitSegments(organization, rest, '_git');
  }

  if (host.endsWith(VISUALSTUDIO_SUFFIX) && host !== VS_SSH_HOST) {
    const organization = host.slice(0, -VISUALSTUDIO_SUFFIX.length);
    if (!organization || organization.includes('.')) {
      return undefined;
    }
    return fromGitSegments(organization, stripDefaultCollection(segments), '_git');
  }

  return undefined;
}

/** Handles the path part of an SSH remote, after the host. */
function parseSshPath(hostRaw: string, pathRaw: string): AdoRemote | undefined {
  const host = hostRaw.toLowerCase();
  const segments = splitPath(pathRaw);
  if (!segments) {
    return undefined;
  }

  if (host === SSH_DEV_AZURE_HOST || host === VS_SSH_HOST) {
    // v3/{org}/{project}/{repo}
    if (segments.length !== 4 || segments[0].toLowerCase() !== 'v3') {
      return undefined;
    }
    const [, organization, project, repository] = segments;
    return build(organization, project, repository);
  }

  if (host.endsWith(VISUALSTUDIO_SUFFIX)) {
    // Very old form: {org}.visualstudio.com:22/[DefaultCollection/]{project}/_ssh/{repo}
    const organization = host.slice(0, -VISUALSTUDIO_SUFFIX.length);
    if (!organization || organization.includes('.')) {
      return undefined;
    }
    return fromGitSegments(organization, stripDefaultCollection(segments), '_ssh');
  }

  return undefined;
}

/**
 * Given the segments after the organization, finds `{marker}` and works out
 * project and repository. `[project]/_git/[_optimized|_full]/{repo}`.
 */
function fromGitSegments(organization: string, segments: string[], marker: '_git' | '_ssh'): AdoRemote | undefined {
  const idx = segments.findIndex((s) => s.toLowerCase() === marker);
  if (idx < 0 || idx > 1) {
    return undefined;
  }
  let after = segments.slice(idx + 1);
  if (after.length === 2 && (after[0].toLowerCase() === '_optimized' || after[0].toLowerCase() === '_full')) {
    after = after.slice(1);
  }
  if (after.length !== 1) {
    return undefined;
  }
  const repository = after[0];
  const project = idx === 1 ? segments[0] : repository;
  return build(organization, project, repository);
}

function stripDefaultCollection(segments: string[]): string[] {
  if (segments.length > 0 && segments[0].toLowerCase() === DEFAULT_COLLECTION) {
    return segments.slice(1);
  }
  return segments;
}

/** Splits and decodes a path. Returns undefined if any segment is malformed. */
function splitPath(path: string): string[] | undefined {
  const parts = path.split('/').filter((s) => s.length > 0);
  const decoded: string[] = [];
  for (const part of parts) {
    try {
      decoded.push(decodeURIComponent(part));
    } catch {
      return undefined;
    }
  }
  return decoded;
}

function build(organization: string, project: string, repository: string): AdoRemote | undefined {
  if (!organization || !project || !repository) {
    return undefined;
  }
  if (organization.startsWith('_') || project.startsWith('_') || repository.startsWith('_')) {
    return undefined;
  }
  const orgUrl = `https://${DEV_AZURE_HOST}/${encodeURIComponent(organization)}`;
  const webUrl = `${orgUrl}/${encodeURIComponent(project)}/_git/${encodeURIComponent(repository)}`;
  return { organization, project, repository, orgUrl, webUrl };
}
