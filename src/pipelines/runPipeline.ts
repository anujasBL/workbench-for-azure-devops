import * as vscode from 'vscode';
import { BuildDefinitionReference, RunPipelineParameters } from '../api/types';
import { AdoConnection } from '../connection';
import { shortRef } from '../pr/prModel';
import { showError } from '../util/errors';
import { log } from '../util/log';
import {
  coerceParameter,
  formatParameter,
  isScalarType,
  isYamlPipeline,
  parseParameters,
  PipelineParameter,
  settableVariables,
  templateParameters,
  yamlStages,
} from './runModel';

export interface StartedRun {
  id: number;
  name: string;
}

const progress = <T>(task: Promise<T>): Thenable<T> =>
  vscode.window.withProgress({ location: { viewId: 'adoWorkbench.pipelines' } }, () => task);

/**
 * Runs a pipeline the way the web's "Run pipeline" panel does: branch, then
 * the runtime parameters declared in its YAML, the stages to run (others are
 * skipped) and the variables that may be set at queue time. Classic pipelines
 * only take a branch. Returns the run, or undefined if the user stopped.
 */
export async function runPipelineInteractive(
  conn: AdoConnection,
  picked: BuildDefinitionReference,
  defaultBranch: string,
): Promise<StartedRun | undefined> {
  const title = `Run ${picked.name}`;
  const branch = await vscode.window.showInputBox({
    title,
    prompt: 'Branch to run',
    value: shortRef(defaultBranch),
    validateInput: (v) => (v.trim() ? undefined : 'Enter a branch name'),
  });
  if (!branch) {
    return undefined;
  }
  const ref = branch.trim().startsWith('refs/') ? branch.trim() : `refs/heads/${branch.trim()}`;
  const definition = await progress(conn.client.getBuildDefinition(picked.id));

  if (!isYamlPipeline(definition)) {
    const queued = await progress(conn.client.queueBuild(definition.id, ref));
    return { id: queued.id, name: queued.buildNumber };
  }

  // 1. Runtime parameters, from the YAML file on the chosen branch (Azure Repos only).
  let params: PipelineParameter[] = [];
  const repo = definition.repository;
  if (repo?.type === 'TfsGit' && definition.process?.yamlFilename) {
    try {
      const text = await progress(conn.client.getFileAtBranch(repo.id, definition.process.yamlFilename, ref));
      params = text ? parseParameters(text) : [];
    } catch (e) {
      log.warn(`Could not read the parameters of ${definition.name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  const chosen = new Map<string, unknown>();
  if (params.length) {
    const ok = await askParameters(title, params, chosen);
    if (!ok) {
      return undefined;
    }
  }
  const base: RunPipelineParameters = {
    resources: { repositories: { self: { refName: ref } } },
    templateParameters: templateParameters(params, chosen),
  };

  // 2. Stages: expand the pipeline (nothing runs) to list them; unticked stages are skipped.
  let stagesToSkip: string[] = [];
  try {
    const preview = await progress(conn.client.previewPipeline(definition.id, base));
    const stages = yamlStages(preview.finalYaml);
    if (stages.length > 1) {
      const picks = await vscode.window.showQuickPick(
        stages.map((s) => ({ label: s.displayName ?? s.name, description: s.displayName ? s.name : undefined, picked: true, stage: s })),
        { title: `${title}: stages to run`, canPickMany: true, placeHolder: 'Untick the stages to skip' },
      );
      if (!picks) {
        return undefined;
      }
      if (picks.length === 0) {
        void vscode.window.showInformationMessage('Tick at least one stage to run.');
        return undefined;
      }
      const keep = new Set(picks.map((p) => p.stage.name));
      stagesToSkip = stages.filter((s) => !keep.has(s.name)).map((s) => s.name);
    }
  } catch (e) {
    // The run itself reports YAML errors; without a preview every stage runs.
    log.warn(`Could not list the stages of ${definition.name}: ${e instanceof Error ? e.message : String(e)}`);
  }

  // 3. Variables that may be set at queue time.
  const variables: NonNullable<RunPipelineParameters['variables']> = {};
  const settable = settableVariables(definition);
  if (settable.length) {
    const picks = await vscode.window.showQuickPick(
      settable.map((v) => ({ label: v.name, description: v.isSecret ? 'secret' : v.value || '(empty)', variable: v })),
      { title: `${title}: variables`, canPickMany: true, placeHolder: 'Tick the variables to change, or press Enter to keep them all' },
    );
    if (!picks) {
      return undefined;
    }
    for (const { variable } of picks) {
      const value = await vscode.window.showInputBox({
        title: `${title}: ${variable.name}`,
        prompt: variable.isSecret ? 'New value (secret; not shown afterwards)' : 'Value for this run',
        value: variable.value,
        password: variable.isSecret,
      });
      if (value === undefined) {
        return undefined;
      }
      variables[variable.name] = { value, isSecret: variable.isSecret || undefined };
    }
  }

  const summary = [
    `Branch: ${shortRef(ref)}`,
    chosen.size ? `Parameters: ${[...chosen.entries()].map(([k, v]) => `${k} = ${formatParameter(v)}`).join(', ')}` : '',
    stagesToSkip.length ? `Skipping: ${stagesToSkip.join(', ')}` : '',
    Object.keys(variables).length ? `Variables: ${Object.keys(variables).join(', ')}` : '',
  ].filter(Boolean);
  if (chosen.size || stagesToSkip.length || Object.keys(variables).length) {
    const go = await vscode.window.showInformationMessage(`Run ${definition.name}?`, { modal: true, detail: summary.join('\n') }, 'Run');
    if (go !== 'Run') {
      return undefined;
    }
  }
  const run = await progress(
    conn.client.runPipeline(definition.id, {
      ...base,
      stagesToSkip: stagesToSkip.length ? stagesToSkip : undefined,
      variables: Object.keys(variables).length ? variables : undefined,
    }),
  );
  return { id: run.id, name: run.name };
}

/** Asks for each parameter, starting from its default. Returns false if the user stopped. */
async function askParameters(title: string, params: PipelineParameter[], chosen: Map<string, unknown>): Promise<boolean> {
  // First, which to change: most runs keep the defaults.
  const picks = await vscode.window.showQuickPick(
    params.map((p) => ({
      label: p.displayName ?? p.name,
      description: formatParameter(p.default) || '(no default)',
      detail: p.displayName ? p.name : undefined,
      // A parameter without a default has to be given.
      picked: p.default === undefined,
      param: p,
    })),
    { title: `${title}: parameters`, canPickMany: true, placeHolder: 'Tick the parameters to change, or press Enter to use the defaults' },
  );
  if (!picks) {
    return false;
  }
  for (const { param } of picks) {
    const label = param.displayName ?? param.name;
    let value: unknown;
    if (param.values?.length || param.type === 'boolean') {
      const options = param.values?.length ? param.values : [true, false];
      const pick = await vscode.window.showQuickPick(
        options.map((v) => ({ label: String(v), description: String(v) === String(param.default) ? 'default' : undefined, value: v })),
        { title: `${title}: ${label}`, placeHolder: label },
      );
      if (!pick) {
        return false;
      }
      const result = coerceParameter(param, String(pick.value));
      value = 'value' in result ? result.value : pick.value;
    } else {
      const text = await vscode.window.showInputBox({
        title: `${title}: ${label}`,
        prompt: isScalarType(param.type) ? `${label} (${param.type})` : `${label} (${param.type}, as YAML, e.g. [a, b] or {key: value})`,
        value: formatParameter(param.default),
        validateInput: (t) => {
          const result = coerceParameter(param, t);
          return 'error' in result ? result.error : undefined;
        },
      });
      if (text === undefined) {
        return false;
      }
      const result = coerceParameter(param, text);
      if ('error' in result) {
        return false;
      }
      value = result.value;
    }
    chosen.set(param.name, value);
  }
  return true;
}

/** Reports a run that could not start, with the service's reason (YAML errors, missing permission). */
export function showRunError(name: string, e: unknown): void {
  showError(`Could not run ${name}`, e);
}
