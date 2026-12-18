import * as vscode from 'vscode';
import { pageName, uriPathToPagePath, WIKI_SCHEME } from './wikiModel';

const SET_READONLY = 'workbench.action.files.setActiveEditorReadonlyInSession';
const SET_WRITEABLE = 'workbench.action.files.setActiveEditorWriteableInSession';

/**
 * Wiki pages open read-only, so a stray keystroke cannot change a page.
 * Edit unlocks the page; Save and Discard Changes lock it again. Uses VS
 * Code's own read-only-in-session state, which applies to every editor of the
 * page and shows the usual lock and "read-only" message.
 */
export class WikiEditing implements vscode.Disposable {
  /** Pages unlocked with Edit, by URI. */
  private readonly editing = new Set<string>();
  private readonly disposables: vscode.Disposable[];

  constructor() {
    this.disposables = [
      vscode.window.onDidChangeActiveTextEditor((editor) => void this.lockIfViewing(editor)),
      vscode.workspace.onDidCloseTextDocument((doc) => this.editing.delete(doc.uri.toString())),
      // Documents close some time after their last tab; stop editing as soon as no tab shows the page.
      vscode.window.tabGroups.onDidChangeTabs((e) => {
        for (const tab of e.closed) {
          const uri = tab.input instanceof vscode.TabInputText ? tab.input.uri : undefined;
          if (uri?.scheme === WIKI_SCHEME && !this.isOpenInTab(uri)) {
            this.editing.delete(uri.toString());
          }
        }
      }),
      vscode.commands.registerCommand('adoWorkbench.wiki.edit', (uri?: vscode.Uri) => this.edit(uri)),
      vscode.commands.registerCommand('adoWorkbench.wiki.save', (uri?: vscode.Uri) => this.save(uri)),
      vscode.commands.registerCommand('adoWorkbench.wiki.discard', (uri?: vscode.Uri) => this.discard(uri)),
    ];
    void this.lockIfViewing(vscode.window.activeTextEditor);
  }

  dispose(): void {
    this.disposables.forEach((d) => d.dispose());
  }

  /** Marks a page as being edited before it is opened, such as a page just created. */
  startEditing(uri: vscode.Uri): void {
    this.editing.add(uri.toString());
  }

  private isOpenInTab(uri: vscode.Uri): boolean {
    return vscode.window.tabGroups.all.some((g) =>
      g.tabs.some((t) => t.input instanceof vscode.TabInputText && t.input.uri.toString() === uri.toString()),
    );
  }

  private async lockIfViewing(editor: vscode.TextEditor | undefined): Promise<void> {
    const uri = editor?.document.uri;
    if (uri?.scheme === WIKI_SCHEME && !this.editing.has(uri.toString()) && !editor!.document.isDirty) {
      await vscode.commands.executeCommand(SET_READONLY);
    }
  }

  /** Makes the page the active editor, so the read-only commands apply to it. */
  private async activate(uri: vscode.Uri | undefined): Promise<vscode.TextEditor | undefined> {
    const target = uri ?? vscode.window.activeTextEditor?.document.uri;
    if (target?.scheme !== WIKI_SCHEME) {
      return undefined;
    }
    const active = vscode.window.activeTextEditor;
    if (active?.document.uri.toString() === target.toString()) {
      return active;
    }
    return vscode.window.showTextDocument(target, { preview: false });
  }

  private async edit(uri?: vscode.Uri): Promise<void> {
    const editor = await this.activate(uri);
    if (!editor) {
      return;
    }
    this.editing.add(editor.document.uri.toString());
    await vscode.commands.executeCommand(SET_WRITEABLE);
  }

  private async save(uri?: vscode.Uri): Promise<void> {
    const editor = await this.activate(uri);
    if (!editor) {
      return;
    }
    const doc = editor.document;
    if (doc.isDirty && !(await doc.save())) {
      return; // The save failed and VS Code showed why; keep editing.
    }
    await this.lock(doc.uri);
  }

  private async discard(uri?: vscode.Uri): Promise<void> {
    const editor = await this.activate(uri);
    if (!editor) {
      return;
    }
    const doc = editor.document;
    if (doc.isDirty) {
      const name = pageName(uriPathToPagePath(doc.uri.path) ?? doc.uri.path);
      const choice = await vscode.window.showWarningMessage(
        `Discard your changes to ${name}?`,
        { modal: true, detail: 'The page goes back to the version you opened.' },
        'Discard Changes',
      );
      if (choice !== 'Discard Changes') {
        return;
      }
      await vscode.commands.executeCommand('workbench.action.files.revert');
    }
    await this.lock(doc.uri);
  }

  private async lock(uri: vscode.Uri): Promise<void> {
    this.editing.delete(uri.toString());
    if (vscode.window.activeTextEditor?.document.uri.toString() === uri.toString()) {
      await vscode.commands.executeCommand(SET_READONLY);
    }
  }
}
