import * as vscode from 'vscode';
import { DiffSide } from './prModel';

export const PR_SCHEME = 'ado-pr';

export interface PrUriParams {
  repoId: string;
  prId: number;
  /** Commit to read the file at; empty for the missing side of an add or delete. */
  commit: string;
  side: DiffSide;
  /** Path of the file in the PR (the new path for renames); used for comment threads. */
  filePath: string;
  /** Path to read content from (the old path on the left side of a rename). */
  contentPath: string;
}

/**
 * Builds a read-only virtual document URI for one side of a PR diff. The
 * path carries the file name so VS Code picks the right language.
 */
export function prUri(params: PrUriParams): vscode.Uri {
  const query = JSON.stringify({
    r: params.repoId,
    p: params.prId,
    c: params.commit,
    s: params.side,
    f: params.filePath,
  });
  return vscode.Uri.from({ scheme: PR_SCHEME, path: params.contentPath, query });
}

export function parsePrUri(uri: vscode.Uri): PrUriParams | undefined {
  if (uri.scheme !== PR_SCHEME) {
    return undefined;
  }
  try {
    const q = JSON.parse(uri.query) as { r: string; p: number; c: string; s: DiffSide; f: string };
    return { repoId: q.r, prId: q.p, commit: q.c, side: q.s, filePath: q.f, contentPath: uri.path };
  } catch {
    return undefined;
  }
}
