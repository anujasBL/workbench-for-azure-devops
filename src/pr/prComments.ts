import * as vscode from 'vscode';
import { PullRequestComment, PullRequestThread } from '../api/types';
import { ConnectionManager } from '../connection';
import { showError } from '../util/errors';
import {
  isDiscussionThread,
  isResolved,
  newThreadContext,
  resolveMentions,
  rootCommentId,
  threadLocation,
  threadStatusLabel,
  visibleComments,
} from './prModel';
import { PrService, PrSession } from './prSession';
import { parsePrUri, PR_SCHEME } from './prUri';

class AdoComment implements vscode.Comment {
  mode = vscode.CommentMode.Preview;
  body: vscode.MarkdownString;
  author: vscode.CommentAuthorInformation;
  timestamp?: Date;
  contextValue?: string;

  constructor(comment: PullRequestComment, names: ReadonlyMap<string, string>) {
    this.body = new vscode.MarkdownString(resolveMentions(comment.content ?? '', names));
    this.body.supportHtml = false;
    this.body.isTrusted = false;
    this.author = { name: comment.author.displayName };
    const date = new Date(comment.lastUpdatedDate ?? comment.publishedDate);
    this.timestamp = Number.isNaN(date.getTime()) ? undefined : date;
  }
}

interface ThreadMeta {
  prId: number;
  threadId: number;
}

/**
 * Shows pull request comment threads inline in PR diffs using the Comments
 * API, and handles reply / new thread / resolve / reactivate.
 */
export class PrCommentController implements vscode.Disposable {
  private readonly controller = vscode.comments.createCommentController('adoWorkbench.pr', 'Azure DevOps Pull Request');
  /** prId -> threadId -> vscode thread */
  private readonly threads = new Map<number, Map<number, vscode.CommentThread>>();
  private readonly meta = new WeakMap<vscode.CommentThread, ThreadMeta>();
  private readonly disposables: vscode.Disposable[] = [];

  constructor(
    private readonly connections: ConnectionManager,
    private readonly prs: PrService,
  ) {
    this.controller.options = {
      prompt: 'Comment on this line',
      placeHolder: 'Write a comment (Markdown supported)',
    };
    this.controller.commentingRangeProvider = {
      provideCommentingRanges: (document) => {
        const params = parsePrUri(document.uri);
        if (!params?.commit) {
          return [];
        }
        const session = this.prs.get(params.prId);
        if (!session || session.pr.status !== 'active') {
          return [];
        }
        const current = params.side === 'right' ? session.headCommit : session.baseCommit;
        if (params.commit !== current) {
          return []; // stale diff from an older iteration
        }
        return [new vscode.Range(0, 0, Math.max(0, document.lineCount - 1), 0)];
      },
    };
    this.disposables.push(
      this.controller,
      prs.onDidUpdate((s) => this.sync(s)),
      prs.onDidRemove((id) => this.clear(id)),
      vscode.commands.registerCommand('adoWorkbench.pr.createThread', (reply: vscode.CommentReply) => this.createThread(reply)),
      vscode.commands.registerCommand('adoWorkbench.pr.reply', (reply: vscode.CommentReply) => this.reply(reply)),
      vscode.commands.registerCommand('adoWorkbench.pr.resolveThread', (thread: vscode.CommentThread) =>
        this.setStatus(thread, 'fixed'),
      ),
      vscode.commands.registerCommand('adoWorkbench.pr.reactivateThread', (thread: vscode.CommentThread) =>
        this.setStatus(thread, 'active'),
      ),
    );
  }

  dispose(): void {
    this.clear(undefined);
    this.disposables.forEach((d) => d.dispose());
  }

  private clear(prId: number | undefined): void {
    const ids = prId === undefined ? [...this.threads.keys()] : [prId];
    for (const id of ids) {
      this.threads.get(id)?.forEach((t) => t.dispose());
      this.threads.delete(id);
    }
  }

  /** Reconciles VS Code threads with the session's threads: update in place, add new, remove gone. */
  private sync(session: PrSession): void {
    const prId = session.pr.pullRequestId;
    const existing = this.threads.get(prId) ?? new Map<number, vscode.CommentThread>();
    const next = new Map<number, vscode.CommentThread>();
    const names = identityNames(session);

    for (const t of session.threads) {
      if (!isDiscussionThread(t)) {
        continue;
      }
      const loc = threadLocation(t);
      if (!loc) {
        continue; // PR-level threads are shown in the overview
      }
      const change = session.changes.find((c) => c.item.path === loc.path);
      const uri = change ? this.prs.diffUris(session, change)[loc.side] : undefined;
      if (!uri) {
        continue; // file no longer part of the PR
      }
      const range = new vscode.Range(loc.startLine, 0, loc.endLine, 0);
      let thread = existing.get(t.id);
      if (thread && (thread.uri.toString() !== uri.toString())) {
        thread.dispose();
        thread = undefined;
      }
      if (!thread) {
        thread = this.controller.createCommentThread(uri, range, []);
        this.meta.set(thread, { prId, threadId: t.id });
      } else {
        thread.range = range;
      }
      this.apply(thread, t, names);
      next.set(t.id, thread);
    }

    for (const [id, thread] of existing) {
      if (!next.has(id)) {
        thread.dispose();
      }
    }
    this.threads.set(prId, next);
  }

  private apply(thread: vscode.CommentThread, t: PullRequestThread, names: ReadonlyMap<string, string>): void {
    const resolved = isResolved(t.status);
    thread.comments = visibleComments(t)
      .sort((a, b) => a.id - b.id)
      .map((c) => new AdoComment(c, names));
    thread.label = threadStatusLabel(t.status) || undefined;
    thread.contextValue = resolved ? 'adoThread:resolved' : 'adoThread:active';
    thread.state = resolved ? vscode.CommentThreadState.Resolved : vscode.CommentThreadState.Unresolved;
    thread.canReply = true;
    if (resolved) {
      thread.collapsibleState = vscode.CommentThreadCollapsibleState.Collapsed;
    }
  }

  private async createThread(reply: vscode.CommentReply): Promise<void> {
    const params = parsePrUri(reply.thread.uri);
    const conn = this.connections.connection;
    const text = reply.text.trim();
    if (!params || !conn || !text) {
      return;
    }
    try {
      const session = await this.prs.load(params.prId);
      const change = session.changes.find((c) => c.item.path === params.filePath);
      const range = reply.thread.range ?? new vscode.Range(0, 0, 0, 0);
      const doc = vscode.workspace.textDocuments.find((d) => d.uri.toString() === reply.thread.uri.toString());
      const endLength = doc && range.end.line < doc.lineCount ? doc.lineAt(range.end.line).text.length : 0;
      await conn.client.createThread(session.repoId, params.prId, {
        content: text,
        threadContext: newThreadContext(params.filePath, params.side, range.start.line, range.end.line, endLength),
        changeTrackingId: change?.changeTrackingId,
        iterationContext: { firstComparingIteration: 1, secondComparingIteration: session.latestIteration.id },
      });
      reply.thread.dispose();
      await this.prs.refreshThreads(params.prId);
    } catch (e) {
      showError('Could not add the comment', e);
    }
  }

  private async reply(reply: vscode.CommentReply): Promise<void> {
    const meta = this.meta.get(reply.thread);
    if (!meta) {
      // A brand-new thread whose Reply button was used: treat as create.
      return this.createThread(reply);
    }
    const conn = this.connections.connection;
    const text = reply.text.trim();
    const session = this.prs.get(meta.prId);
    const t = session?.threads.find((x) => x.id === meta.threadId);
    if (!conn || !session || !t || !text) {
      return;
    }
    try {
      await conn.client.replyToThread(session.repoId, meta.prId, meta.threadId, text, rootCommentId(t));
      await this.prs.refreshThreads(meta.prId);
    } catch (e) {
      showError('Could not post the reply', e);
    }
  }

  private async setStatus(thread: vscode.CommentThread, status: 'fixed' | 'active'): Promise<void> {
    const meta = this.meta.get(thread);
    const conn = this.connections.connection;
    const session = meta && this.prs.get(meta.prId);
    if (!meta || !conn || !session) {
      return;
    }
    try {
      await conn.client.setThreadStatus(session.repoId, meta.prId, meta.threadId, status);
      await this.prs.refreshThreads(meta.prId);
    } catch (e) {
      showError(status === 'fixed' ? 'Could not resolve the thread' : 'Could not reactivate the thread', e);
    }
  }
}

/** Display names of everyone involved in the PR, for @mention rendering. */
export function identityNames(session: PrSession): Map<string, string> {
  const names = new Map<string, string>();
  const add = (id: string | undefined, name: string | undefined) => {
    if (id && name) {
      names.set(id.toLowerCase(), name);
    }
  };
  add(session.pr.createdBy.id, session.pr.createdBy.displayName);
  session.pr.reviewers.forEach((r) => add(r.id, r.displayName));
  session.threads.forEach((t) => t.comments?.forEach((c) => add(c.author.id, c.author.displayName)));
  return names;
}

export { PR_SCHEME };
