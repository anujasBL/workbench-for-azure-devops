/**
 * Shared look for the webviews (pull request overview, work item view),
 * modelled on Azure DevOps: status pills, colored dots, initials avatars with
 * vote badges, chips and cards. Colors come from the contributed theme colors
 * (see adoTheme.ts), with the Azure DevOps defaults as fallbacks.
 *
 * The CSP forbids inline style attributes, so everything is done with classes.
 */
import { AVATAR_COLORS, avatarIndex, cssVarName, initials, PALETTE, PaletteKey } from './adoTheme';
import { escapeHtml } from './html';

const paletteVars = (Object.keys(PALETTE) as PaletteKey[])
  .map((k) => `--ado-${k}: var(${cssVarName(k)}, ${PALETTE[k].defaults.dark});`)
  .join(' ');

const toneClasses = (Object.keys(PALETTE) as PaletteKey[])
  .map(
    (k) =>
      `.tone-${k} { --tone: var(--ado-${k}); }`,
  )
  .join('\n');

/** Avatar backgrounds: Azure DevOps persona colors, all readable with white initials. */
const AVATAR_BACKGROUNDS = ['#0078D4', '#8764B8', '#038387', '#CA5010', '#4F6BED', '#C239B3', '#498205', '#986F0B', '#E3008C', '#005B70'];

export const BASE_CSS = `
:root { ${paletteVars} --ado-radius: 4px; --ado-card-radius: 8px; }
body { font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); color: var(--vscode-foreground); padding: 0 24px 48px; line-height: 1.5; max-width: 1200px; }
a { color: var(--vscode-textLink-foreground); text-decoration: none; } a:hover { text-decoration: underline; }
.muted { color: var(--vscode-descriptionForeground); } .error { color: var(--ado-failed); }
code { font-family: var(--vscode-editor-font-family); background: var(--vscode-textCodeBlock-background); padding: 1px 4px; border-radius: 3px; }
h2 { font-size: 1em; font-weight: 600; margin: 0 0 10px; display: flex; align-items: center; gap: 8px; }
h2 .count { font-weight: normal; }
${toneClasses}

/* buttons */
button { font-family: inherit; font-size: inherit; color: var(--vscode-button-secondaryForeground); background: var(--vscode-button-secondaryBackground); border: 1px solid var(--vscode-button-border, transparent); padding: 4px 12px; border-radius: 2px; cursor: pointer; display: inline-flex; align-items: center; gap: 6px; }
button:hover:not(:disabled) { background: var(--vscode-button-secondaryHoverBackground); }
button.primary { color: var(--vscode-button-foreground); background: var(--vscode-button-background); }
button.primary:hover:not(:disabled) { background: var(--vscode-button-hoverBackground); }
button:disabled { opacity: 0.5; cursor: default; }
button.toned { border-color: color-mix(in srgb, var(--tone) 60%, transparent); }
button.toned .icon { color: var(--tone); }
button.toned.selected { background: var(--tone); color: #fff; border-color: var(--tone); }
button.toned.selected .icon { color: #fff; }
.icon { width: 14px; height: 14px; flex: none; fill: currentColor; vertical-align: -2px; }

/* pills, dots, chips, tags */
.pill { display: inline-flex; align-items: center; gap: 6px; padding: 1px 10px; border-radius: 12px; font-size: 0.85em; font-weight: 600; white-space: nowrap;
  color: var(--tone, var(--vscode-foreground)); background: color-mix(in srgb, var(--tone, var(--vscode-foreground)) 16%, transparent); border: 1px solid color-mix(in srgb, var(--tone, var(--vscode-foreground)) 35%, transparent); }
.pill.solid { background: var(--tone); color: #fff; border-color: var(--tone); }
.dot { display: inline-block; width: 9px; height: 9px; border-radius: 50%; background: var(--tone, var(--vscode-descriptionForeground)); flex: none; }
.state { display: inline-flex; align-items: center; gap: 6px; }
.chip { display: inline-flex; align-items: center; gap: 4px; font-family: var(--vscode-editor-font-family); font-size: 0.9em; padding: 1px 8px; border-radius: var(--ado-radius);
  background: color-mix(in srgb, var(--ado-running) 14%, transparent); color: var(--vscode-foreground); border: 1px solid color-mix(in srgb, var(--ado-running) 30%, transparent); }
.chip .icon { color: var(--ado-running); }
.tag { display: inline-block; padding: 0 8px; margin: 0 4px 4px 0; border-radius: 10px; font-size: 0.85em; background: color-mix(in srgb, var(--ado-running) 18%, transparent); color: var(--vscode-foreground); }
.badge { display: inline-block; min-width: 18px; text-align: center; background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); border-radius: 9px; padding: 0 6px; font-size: 0.8em; font-weight: 600; }

/* avatars */
.avatar { position: relative; display: inline-flex; align-items: center; justify-content: center; width: 28px; height: 28px; border-radius: 50%; color: #fff; font-size: 11px; font-weight: 600; flex: none; letter-spacing: 0.3px; }
.avatar.small { width: 22px; height: 22px; font-size: 9px; }
${Array.from({ length: AVATAR_COLORS }, (_, i) => `.av-${i} { background: ${AVATAR_BACKGROUNDS[i]}; }`).join(' ')}
.avatar .vote { position: absolute; right: -4px; bottom: -4px; width: 14px; height: 14px; border-radius: 50%; background: var(--tone); border: 2px solid var(--vscode-editor-background); display: flex; align-items: center; justify-content: center; }
.avatar .vote .icon { width: 9px; height: 9px; fill: #fff; }
.person { display: inline-flex; align-items: center; gap: 8px; }

/* layout */
.page-header { padding: 16px 0 8px; border-bottom: 1px solid var(--vscode-widget-border, var(--vscode-panel-border)); margin-bottom: 16px; }
.toolbar { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; position: sticky; top: 0; background: var(--vscode-editor-background); padding: 10px 0; z-index: 2; }
.toolbar .sep { width: 1px; height: 20px; background: var(--vscode-widget-border, var(--vscode-panel-border)); margin: 0 6px; }
.layout { display: grid; grid-template-columns: minmax(0, 1fr) 300px; gap: 24px; align-items: start; }
@media (max-width: 820px) { .layout { grid-template-columns: minmax(0, 1fr); } }
.card { border: 1px solid var(--vscode-widget-border, var(--vscode-panel-border)); border-radius: var(--ado-card-radius); padding: 12px 14px; margin-bottom: 16px; background: color-mix(in srgb, var(--vscode-editor-foreground) 2%, var(--vscode-editor-background)); }
.tabs { display: flex; gap: 2px; border-bottom: 1px solid var(--vscode-widget-border, var(--vscode-panel-border)); margin: 6px 0 12px; }
.tab { background: none; border: none; border-bottom: 2px solid transparent; border-radius: 0; padding: 6px 12px; color: var(--vscode-descriptionForeground); }
.tab:hover:not(:disabled) { background: var(--vscode-toolbar-hoverBackground); }
.tab.active { color: var(--vscode-foreground); border-bottom-color: var(--vscode-focusBorder); font-weight: 600; }
ul.plain { list-style: none; padding: 0; margin: 0; } ul.plain li { padding: 4px 0; display: flex; align-items: center; gap: 8px; min-width: 0; }
.ellipsis { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }

/* discussion */
.comment { display: grid; grid-template-columns: 28px minmax(0, 1fr); gap: 10px; padding: 10px 0; }
.comment + .comment { border-top: 1px solid var(--vscode-widget-border, transparent); }
.comment .author { font-weight: 600; } .comment .when { font-weight: normal; margin-left: 6px; }
.comment .content p:first-child { margin-top: 2px; } .comment .content p { margin: 4px 0; }
.rich img, .description img { max-width: 100%; }
.rich table, .description table { border-collapse: collapse; } .rich td, .rich th, .description td, .description th { border: 1px solid var(--vscode-widget-border, #8884); padding: 2px 6px; }
textarea { width: 100%; box-sizing: border-box; font-family: inherit; font-size: inherit; color: var(--vscode-input-foreground); background: var(--vscode-input-background); border: 1px solid var(--vscode-input-border, var(--vscode-widget-border, transparent)); border-radius: 2px; padding: 8px; resize: vertical; }
textarea:focus { outline: 1px solid var(--vscode-focusBorder); border-color: var(--vscode-focusBorder); }
pre.plain-text { white-space: pre-wrap; font-family: inherit; }
`;

// ------------------------------------------------------------------ icons
// Small inline SVGs (Fluent-style), since webviews here load no font or file.

const svg = (path: string) => `<svg class="icon" viewBox="0 0 16 16" aria-hidden="true"><path d="${path}"/></svg>`;

export const ICONS = {
  edit: svg('M11.15 1.65a1.2 1.2 0 0 1 1.7 0l1.5 1.5a1.2 1.2 0 0 1 0 1.7l-8.2 8.2a.5.5 0 0 1-.23.13l-3.3.8a.5.5 0 0 1-.6-.6l.8-3.3a.5.5 0 0 1 .13-.23l8.2-8.2Zm1 .7a.2.2 0 0 0-.3 0L10.71 3.5 12.5 5.29l1.15-1.14a.2.2 0 0 0 0-.3l-1.5-1.5ZM11.79 6 10 4.21 3.95 10.26l-.57 2.36 2.36-.57L11.79 6Z'),
  plus: svg('M8 2a.5.5 0 0 1 .5.5v5h5a.5.5 0 0 1 0 1h-5v5a.5.5 0 0 1-1 0v-5h-5a.5.5 0 0 1 0-1h5v-5A.5.5 0 0 1 8 2Z'),
  check: svg('M13.65 3.65a.5.5 0 0 1 .7.7l-8 8a.5.5 0 0 1-.7 0l-4-4a.5.5 0 1 1 .7-.7L6 11.29l7.65-7.64Z'),
  checkAll: svg('M11.65 3.65a.5.5 0 0 1 .7.7l-7 7a.5.5 0 0 1-.7 0l-3-3a.5.5 0 1 1 .7-.7L5 10.29l6.65-6.64Zm3 2a.5.5 0 0 1 .7.7l-6 6a.5.5 0 0 1-.7 0l-.5-.5a.5.5 0 1 1 .7-.7l.15.14 5.65-5.64Z'),
  clock: svg('M8 1a7 7 0 1 1 0 14A7 7 0 0 1 8 1Zm0 1a6 6 0 1 0 0 12A6 6 0 0 0 8 2Zm-.5 2a.5.5 0 0 1 .5.5V8h2.5a.5.5 0 0 1 0 1h-3a.5.5 0 0 1-.5-.5v-4a.5.5 0 0 1 .5-.5Z'),
  close: svg('M3.65 3.65a.5.5 0 0 1 .7 0L8 7.29l3.65-3.64a.5.5 0 0 1 .7.7L8.71 8l3.64 3.65a.5.5 0 0 1-.7.7L8 8.71l-3.65 3.64a.5.5 0 0 1-.7-.7L7.29 8 3.65 4.35a.5.5 0 0 1 0-.7Z'),
  reset: svg('M8 1a7 7 0 1 1 0 14A7 7 0 0 1 8 1Zm4.24 2.47-8.77 8.77A6 6 0 0 0 12.24 3.47ZM8 2a6 6 0 0 0-4.24 10.24l8.48-8.48A5.98 5.98 0 0 0 8 2Z'),
  branch: svg('M5 2.5a1.5 1.5 0 0 0-.5 2.91v5.18a1.5 1.5 0 1 0 1 0V8.5c0-.28.22-.5.5-.5h3A2 2 0 0 0 11.5 6v-.59a1.5 1.5 0 1 0-1 0V6a1 1 0 0 1-1 1h-3c-.18 0-.35.03-.5.09V5.41A1.5 1.5 0 0 0 5 2.5Zm0 1a.5.5 0 1 1 0 1 .5.5 0 0 1 0-1Zm6 0a.5.5 0 1 1 0 1 .5.5 0 0 1 0-1ZM5 11.5a.5.5 0 1 1 0 1 .5.5 0 0 1 0-1Z'),
  arrow: svg('M9.15 3.65a.5.5 0 0 1 .7 0l4 4a.5.5 0 0 1 0 .7l-4 4a.5.5 0 0 1-.7-.7L12.29 8.5H2.5a.5.5 0 0 1 0-1h9.79L9.15 4.35a.5.5 0 0 1 0-.7Z'),
  merge: svg('M4.5 2a1.5 1.5 0 0 0-.5 2.91v6.18a1.5 1.5 0 1 0 1 0V7.12A4.48 4.48 0 0 0 8.5 9h1.59a1.5 1.5 0 1 0 0-1H8.5A3.5 3.5 0 0 1 5.03 5 1.5 1.5 0 0 0 4.5 2Z'),
  external: svg('M6 3a.5.5 0 0 1 0 1H4a1 1 0 0 0-1 1v7a1 1 0 0 0 1 1h7a1 1 0 0 0 1-1v-2a.5.5 0 0 1 1 0v2a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h2Zm3-1h4.5a.5.5 0 0 1 .5.5V7a.5.5 0 0 1-1 0V3.7L8.35 8.36a.5.5 0 1 1-.7-.71L12.29 3H9a.5.5 0 0 1 0-1Z'),
  refresh: svg('M8 2a6 6 0 0 1 5.2 3H11a.5.5 0 0 0 0 1h3a.5.5 0 0 0 .5-.5v-3a.5.5 0 0 0-1 0v1.6A7 7 0 1 0 15 8a.5.5 0 0 0-1 0 6 6 0 1 1-6-6Z'),
  link: svg('M9.5 4h1a3 3 0 0 1 .17 6H9.5a.5.5 0 0 1-.06-1h1.06a2 2 0 0 0 .15-4H9.5a.5.5 0 0 1-.06-1h.06Zm-3 0a.5.5 0 0 1 .06 1H5.5a2 2 0 0 0-.15 4H6.5a.5.5 0 0 1 .06 1H5.5a3 3 0 0 1-.17-6H6.5ZM5 7h6a.5.5 0 0 1 .06 1H5a.5.5 0 0 1-.06-1H5Z'),
  comment: svg('M2 4.5A2.5 2.5 0 0 1 4.5 2h7A2.5 2.5 0 0 1 14 4.5v5a2.5 2.5 0 0 1-2.5 2.5H8.7l-2.9 2.36A.5.5 0 0 1 5 13.97V12h-.5A2.5 2.5 0 0 1 2 9.5v-5ZM4.5 3C3.67 3 3 3.67 3 4.5v5c0 .83.67 1.5 1.5 1.5h1a.5.5 0 0 1 .5.5v1.42l2.33-1.9A.5.5 0 0 1 8.5 11h3c.83 0 1.5-.67 1.5-1.5v-5c0-.83-.67-1.5-1.5-1.5h-7Z'),
  person: svg('M8 2a3 3 0 1 1 0 6 3 3 0 0 1 0-6Zm0 1a2 2 0 1 0 0 4 2 2 0 0 0 0-4ZM4 9h8a2 2 0 0 1 2 2v.5c0 1.7-1.9 3.5-6 3.5s-6-1.8-6-3.5V11a2 2 0 0 1 2-2Zm0 1a1 1 0 0 0-1 1v.5c0 1 1.3 2.5 5 2.5s5-1.5 5-2.5V11a1 1 0 0 0-1-1H4Z'),
  play: svg('M5 3.2v9.6a.5.5 0 0 0 .76.43l7.8-4.8a.5.5 0 0 0 0-.86l-7.8-4.8A.5.5 0 0 0 5 3.2Zm1 .9L12.2 8 6 11.9V4.1Z'),
  stop: svg('M4 3h8a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Zm0 1v8h8V4H4Z'),
  box: svg('M7.55 1.6a1 1 0 0 1 .9 0l5 2.5a1 1 0 0 1 .55.9v6a1 1 0 0 1-.55.9l-5 2.5a1 1 0 0 1-.9 0l-5-2.5A1 1 0 0 1 2 11V5a1 1 0 0 1 .55-.9l5-2.5ZM3 5.8V11l4.5 2.25V8.05L3 5.8Zm5.5 2.25v5.2L13 11V5.8L8.5 8.05ZM8 2.5 3.6 4.7 8 6.9l4.4-2.2L8 2.5Z'),
  shield: svg('M8 1.5 2.5 3.5v4c0 3.2 2.3 5.8 5.5 7 3.2-1.2 5.5-3.8 5.5-7v-4L8 1.5Zm0 1.06 4.5 1.64V7.5c0 2.62-1.84 4.83-4.5 5.94C5.34 12.33 3.5 10.12 3.5 7.5V4.2L8 2.56Z'),
  circle: svg('M8 1a7 7 0 1 1 0 14A7 7 0 0 1 8 1Zm0 1a6 6 0 1 0 0 12A6 6 0 0 0 8 2Z'),
  passCircle: svg('M8 1a7 7 0 1 1 0 14A7 7 0 0 1 8 1Zm0 1a6 6 0 1 0 0 12A6 6 0 0 0 8 2Zm2.65 3.65a.5.5 0 0 1 .7.7l-4 4a.5.5 0 0 1-.7 0l-2-2a.5.5 0 1 1 .7-.7L7 9.29l3.65-3.64Z'),
  errorCircle: svg('M8 1a7 7 0 1 1 0 14A7 7 0 0 1 8 1Zm0 1a6 6 0 1 0 0 12A6 6 0 0 0 8 2ZM5.65 5.65a.5.5 0 0 1 .7 0L8 7.29l1.65-1.64a.5.5 0 0 1 .7.7L8.71 8l1.64 1.65a.5.5 0 0 1-.7.7L8 8.71l-1.65 1.64a.5.5 0 0 1-.7-.7L7.29 8 5.65 6.35a.5.5 0 0 1 0-.7Z'),
  warningCircle: svg('M8 1a7 7 0 1 1 0 14A7 7 0 0 1 8 1Zm0 1a6 6 0 1 0 0 12A6 6 0 0 0 8 2Zm-.5 2.5a.5.5 0 0 1 1 0v4a.5.5 0 0 1-1 0v-4ZM8 10.5a.75.75 0 1 1 0 1.5.75.75 0 0 1 0-1.5Z'),
  chevron: svg('M3.15 5.65a.5.5 0 0 1 .7 0L8 9.79l4.15-4.14a.5.5 0 0 1 .7.7l-4.5 4.5a.5.5 0 0 1-.7 0l-4.5-4.5a.5.5 0 0 1 0-.7Z'),
  more: svg('M8 2.5A1.25 1.25 0 1 1 8 5a1.25 1.25 0 0 1 0-2.5Zm0 4.25a1.25 1.25 0 1 1 0 2.5 1.25 1.25 0 0 1 0-2.5ZM8 11a1.25 1.25 0 1 1 0 2.5A1.25 1.25 0 0 1 8 11Z'),
  trash: svg('M6.5 2h3a1 1 0 0 1 1 1v.5H13a.5.5 0 0 1 0 1h-.55l-.7 8.1a1.5 1.5 0 0 1-1.5 1.4h-4.5a1.5 1.5 0 0 1-1.5-1.4l-.7-8.1H3a.5.5 0 0 1 0-1h2.5V3a1 1 0 0 1 1-1Zm0 1v.5h3V3h-3ZM4.55 4.5l.7 8.02c.02.27.24.48.5.48h4.5c.26 0 .48-.2.5-.48l.7-8.02h-6.9Z'),
  folder: svg('M2 4a1.5 1.5 0 0 1 1.5-1.5h2.6c.4 0 .78.16 1.06.44L8.2 4h4.3A1.5 1.5 0 0 1 14 5.5v6a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5V4Z'),
  commit: svg('M1 7.5h3.04a4 4 0 0 1 7.92 0H15a.5.5 0 0 1 0 1h-3.04a4 4 0 0 1-7.92 0H1a.5.5 0 0 1 0-1ZM8 5a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z'),
  inline: svg('M3.5 2h9A1.5 1.5 0 0 1 14 3.5v9a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 12.5v-9A1.5 1.5 0 0 1 3.5 2Zm0 1a.5.5 0 0 0-.5.5v4h10v-4a.5.5 0 0 0-.5-.5h-9ZM13 8.5H3v4c0 .28.22.5.5.5h9a.5.5 0 0 0 .5-.5v-4Z'),
  columns: svg('M3.5 2h9A1.5 1.5 0 0 1 14 3.5v9a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 12.5v-9A1.5 1.5 0 0 1 3.5 2Zm0 1a.5.5 0 0 0-.5.5v9c0 .28.22.5.5.5h4V3h-4Zm5 0v10h4a.5.5 0 0 0 .5-.5v-9a.5.5 0 0 0-.5-.5h-4Z'),
  file: svg('M4 1h5.3L13 4.7V13a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V3a2 2 0 0 1 1-2Zm1 1a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h6a1 1 0 0 0 1-1V5H9.5a.5.5 0 0 1-.5-.5V2H5Zm5 .7V4h1.3L10 2.7Z'),
};

// ---------------------------------------------------------------- helpers

/** An initials avatar; with `voteTone`/`voteIcon`, a small vote badge at its corner. */
export function avatar(name: string, opts: { small?: boolean; voteTone?: PaletteKey; voteIcon?: string } = {}): string {
  const badge = opts.voteTone && opts.voteIcon ? `<span class="vote tone-${opts.voteTone}">${opts.voteIcon}</span>` : '';
  return `<span class="avatar av-${avatarIndex(name)}${opts.small ? ' small' : ''}" title="${escapeHtml(name)}">${escapeHtml(initials(name))}${badge}</span>`;
}

export function pill(text: string, tone: PaletteKey, solid = false): string {
  return `<span class="pill tone-${tone}${solid ? ' solid' : ''}">${escapeHtml(text)}</span>`;
}

/** A colored dot followed by text, like work item states in Azure Boards. */
export function stateLabel(text: string, tone: PaletteKey): string {
  return `<span class="state tone-${tone}"><span class="dot"></span>${escapeHtml(text)}</span>`;
}

export function branchChip(name: string): string {
  return `<span class="chip">${ICONS.branch}${escapeHtml(name)}</span>`;
}
