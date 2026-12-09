import * as vscode from 'vscode';
import { AdoError } from '../api/errors';
import { CredentialProvider, Credentials } from '../api/http';
import { log } from '../util/log';

/**
 * Azure DevOps resource ID in Microsoft Entra ID. Requesting `/.default`
 * gives a delegated token for everything the user can do in Azure DevOps.
 * https://learn.microsoft.com/azure/devops/integrate/get-started/authentication/entra-oauth
 */
export const ADO_RESOURCE_ID = '499b84ac-1321-427f-aa17-267ca6975798';
const MICROSOFT_PROVIDER = 'microsoft';
const SILENT_TIMEOUT_MS = 10_000;

/** Scopes a personal access token needs for every feature of this extension. */
export const REQUIRED_PAT_SCOPES = [
  { scope: 'vso.code_write', label: 'Code: Read & write' },
  { scope: 'vso.threads_full', label: 'Pull request threads: Read & write' },
  { scope: 'vso.build_execute', label: 'Build: Read & execute' },
  { scope: 'vso.work_write', label: 'Work Items: Read & write' },
  // Manage is the only Release scope that allows approving; it includes read & execute.
  { scope: 'vso.release_manage', label: 'Release: Read, write, execute & manage' },
  // Teams and team members, for the sprint view and the reviewer picker.
  { scope: 'vso.project', label: 'Project and Team: Read' },
  { scope: 'vso.profile', label: 'User Profile: Read' },
] as const;

export type AuthMethod = 'microsoft' | 'pat';

export interface SignInStatus {
  method: AuthMethod;
  /** Account label for Microsoft sign-in; undefined for PATs. */
  account?: string;
}

function patKey(org: string): string {
  return `adoWorkbench.pat.${org.toLowerCase()}`;
}

function choiceKey(org: string): string {
  return `adoWorkbench.authChoice.${org.toLowerCase()}`;
}

function signedOutKey(org: string): string {
  return `adoWorkbench.signedOut.${org.toLowerCase()}`;
}

function microsoftScopes(): string[] {
  const scopes = [`${ADO_RESOURCE_ID}/.default`];
  const tenant = vscode.workspace.getConfiguration('adoWorkbench').get<string>('tenant')?.trim();
  if (tenant) {
    scopes.push(`VSCODE_TENANT:${tenant}`);
  }
  return scopes;
}

function configuredMethod(): 'auto' | AuthMethod {
  return vscode.workspace.getConfiguration('adoWorkbench').get<'auto' | AuthMethod>('authMethod') ?? 'auto';
}

/**
 * Signs in with VS Code's built-in Microsoft authentication provider, with a
 * personal access token in SecretStorage as the fallback. Tokens are only ever
 * held in memory or SecretStorage, and are registered with the logger so they
 * are scrubbed from any output.
 */
export class AuthManager implements vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChange = this.emitter.event;
  private readonly disposables: vscode.Disposable[] = [];
  private readonly cache = new Map<string, Credentials>();

  constructor(
    private readonly secrets: vscode.SecretStorage,
    private readonly state: vscode.Memento,
  ) {
    this.disposables.push(
      this.emitter,
      vscode.authentication.onDidChangeSessions((e) => {
        if (e.provider.id === MICROSOFT_PROVIDER) {
          this.clearCache();
          this.emitter.fire();
        }
      }),
      secrets.onDidChange((e) => {
        if (e.key.startsWith('adoWorkbench.pat.')) {
          this.clearCache();
          this.emitter.fire();
        }
      }),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('adoWorkbench.authMethod') || e.affectsConfiguration('adoWorkbench.tenant')) {
          this.clearCache();
          this.emitter.fire();
        }
      }),
    );
  }

  dispose(): void {
    this.disposables.forEach((d) => d.dispose());
  }

  /** A CredentialProvider bound to one organization, for HttpClient. */
  providerFor(org: string): CredentialProvider {
    return {
      getCredentials: () => this.getCredentials(org),
      onUnauthorized: () => this.cache.delete(org.toLowerCase()),
    };
  }

  /** Works out how we would sign in to the org, without prompting. */
  async getStatus(org: string): Promise<SignInStatus | undefined> {
    if (this.state.get<boolean>(signedOutKey(org))) {
      return undefined;
    }
    for (const method of this.methodOrder(org)) {
      if (method === 'microsoft') {
        const session = await this.getMicrosoftSession(false);
        if (session) {
          return { method, account: session.account.label };
        }
      } else if (await this.secrets.get(patKey(org))) {
        return { method };
      }
    }
    return undefined;
  }

  private methodOrder(org: string): AuthMethod[] {
    const configured = configuredMethod();
    if (configured !== 'auto') {
      return [configured];
    }
    const remembered = this.state.get<AuthMethod>(choiceKey(org));
    return remembered === 'pat' ? ['pat', 'microsoft'] : ['microsoft', 'pat'];
  }

  private async getCredentials(org: string): Promise<Credentials> {
    const key = org.toLowerCase();
    const cached = this.cache.get(key);
    if (cached) {
      return cached;
    }
    if (this.state.get<boolean>(signedOutKey(org))) {
      throw new AdoError('auth', 'Not signed in to Azure DevOps.');
    }
    for (const method of this.methodOrder(org)) {
      let creds: Credentials | undefined;
      if (method === 'microsoft') {
        const session = await this.getMicrosoftSession(false);
        if (session) {
          creds = { authorization: `Bearer ${session.accessToken}`, secret: session.accessToken };
        }
      } else {
        const pat = await this.secrets.get(patKey(org));
        if (pat) {
          creds = patCredentials(pat);
        }
      }
      if (creds) {
        log.registerSecret(creds.secret);
        log.registerSecret(creds.authorization.slice(creds.authorization.indexOf(' ') + 1));
        this.cache.set(key, creds);
        return creds;
      }
    }
    throw new AdoError('auth', 'Not signed in to Azure DevOps.');
  }

  private async getMicrosoftSession(interactive: boolean): Promise<vscode.AuthenticationSession | undefined> {
    try {
      if (interactive) {
        return await vscode.authentication.getSession(MICROSOFT_PROVIDER, microsoftScopes(), { createIfNone: true });
      }
      // A silent lookup should be instant; don't let a slow auth provider block the views.
      const started = Date.now();
      const session = await Promise.race([
        vscode.authentication.getSession(MICROSOFT_PROVIDER, microsoftScopes(), { silent: true }),
        new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), SILENT_TIMEOUT_MS)),
      ]);
      log.debug(`Silent Microsoft session lookup: ${session ? 'found' : 'none'} (${Date.now() - started} ms)`);
      return session;
    } catch (e) {
      if (interactive) {
        throw e;
      }
      log.warn(`Silent Microsoft sign-in failed: ${e instanceof Error ? e.message : String(e)}`);
      return undefined;
    }
  }

  /** Interactive sign-in. Returns the chosen method, or undefined if cancelled. */
  async signIn(org: string): Promise<AuthMethod | undefined> {
    const configured = configuredMethod();
    let method: AuthMethod | undefined = configured === 'auto' ? undefined : configured;
    if (!method) {
      const pick = await vscode.window.showQuickPick(
        [
          {
            label: '$(account) Sign in with Microsoft',
            description: 'Recommended',
            detail: 'Uses VS Code’s built-in Microsoft Entra ID sign-in. Works for work and school accounts.',
            method: 'microsoft' as const,
          },
          {
            label: '$(key) Use a personal access token',
            detail: `For personal Microsoft accounts, or if Entra sign-in is blocked. Stored in VS Code SecretStorage for ${org}.`,
            method: 'pat' as const,
          },
        ],
        { title: `Sign in to Azure DevOps (${org})`, ignoreFocusOut: true },
      );
      method = pick?.method;
    }
    if (!method) {
      return undefined;
    }

    if (method === 'microsoft') {
      const session = await this.getMicrosoftSession(true);
      if (!session) {
        return undefined;
      }
    } else if (!(await this.promptForPat(org))) {
      return undefined;
    }

    await this.state.update(choiceKey(org), method);
    await this.state.update(signedOutKey(org), undefined);
    this.clearCache();
    this.emitter.fire();
    return method;
  }

  /** Prompts for a PAT and stores it. Returns false if cancelled. */
  async promptForPat(org: string): Promise<boolean> {
    const createUrl = `https://dev.azure.com/${encodeURIComponent(org)}/_usersSettings/tokens`;
    const scopes = REQUIRED_PAT_SCOPES.map((s) => s.label).join(', ');
    const open = 'Create a token in the browser';
    const enter = 'I have a token';
    const choice = await vscode.window.showInformationMessage(
      `Create a personal access token for the "${org}" organization with these scopes: ${scopes}.`,
      { modal: true },
      enter,
      open,
    );
    if (!choice) {
      return false;
    }
    if (choice === open) {
      await vscode.env.openExternal(vscode.Uri.parse(createUrl));
    }
    const pat = await vscode.window.showInputBox({
      title: `Personal access token for ${org}`,
      prompt: `Needs: ${scopes}`,
      password: true,
      ignoreFocusOut: true,
      validateInput: (v) => (v.trim().length < 20 ? 'That does not look like a personal access token.' : undefined),
    });
    if (!pat) {
      return false;
    }
    const value = pat.trim();
    log.registerSecret(value);
    await this.secrets.store(patKey(org), value);
    await this.state.update(choiceKey(org), 'pat');
    await this.state.update(signedOutKey(org), undefined);
    this.clearCache();
    this.emitter.fire();
    return true;
  }

  /** Forgets the PAT and stops using the Microsoft session for this org until the next sign-in. */
  async signOut(org: string): Promise<void> {
    const pat = await this.secrets.get(patKey(org));
    log.forgetSecret(pat);
    await this.secrets.delete(patKey(org));
    await this.state.update(choiceKey(org), undefined);
    await this.state.update(signedOutKey(org), true);
    this.clearCache();
    this.emitter.fire();
  }

  private clearCache(): void {
    this.cache.clear();
  }
}

export function patCredentials(pat: string): Credentials {
  const encoded = Buffer.from(`:${pat}`, 'utf8').toString('base64');
  return { authorization: `Basic ${encoded}`, secret: pat };
}
