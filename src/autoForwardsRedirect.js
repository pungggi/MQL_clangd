'use strict';
/**
 * Redirects the generated `.mql-auto-forwards/*.auto.mqh` files back to the
 * real `.mq4`/`.mq5` source.
 *
 * Why: clangd reports the location of a forward declaration in the file that
 * physically contains it and ignores the `#line` directives we emit above each
 * forward. Without a background-index entry for the real definition, Go to
 * Definition therefore lands in the generated header. The `#line` comment still
 * names the true location, so we follow it automatically.
 *
 * Only a cursor on a forward declaration (the line right below a `#line`
 * directive) triggers the redirect, because that is where navigation puts it.
 * Opening the file from the Explorer or Quick Open starts at the top, so the
 * generated file stays open for inspection.
 */
const vscode = require('vscode');
const mqlLogger = require('./logger');
const { extractTopLevelFunctionDefs, extractTopLevelVariableDefs } = require('./createProperties');

const AUTO_FORWARDS_FILE_PATTERN = /[\\/]\.mql-auto-forwards[\\/][^\\/]+\.auto\.mqh$/i;
const LINE_DIRECTIVE_PATTERN = /^\s*#line\s+(\d+)\s+"([^"]+)"\s*$/;
/**
 * VS Code fires `onDidChangeActiveTextEditor` for a freshly opened editor
 * BEFORE it applies the selection that a navigation (Go to Definition) asked
 * for, so the cursor must not be read inside that event. The selection event
 * that follows is used to redirect at once; this timer is only the fallback
 * for an editor that opens without one.
 */
const REDIRECT_DELAY_MS = 300;

/**
 * Parse a `#line <N> "<path>"` directive.
 * @param {string} lineText
 * @returns {{ line: number, path: string } | null} 1-based line number and source path
 */
function parseLineDirective(lineText) {
    const match = LINE_DIRECTIVE_PATTERN.exec(lineText || '');
    if (!match) return null;
    const line = Number(match[1]);
    return line >= 1 ? { line, path: match[2] } : null;
}

/**
 * Walk upward from `fromLine` (0-based, inclusive) to the nearest `#line`
 * directive, i.e. the one that annotates the declaration under the cursor.
 * @param {(line: number) => string} getLineText
 * @param {number} fromLine
 * @returns {{ line: number, path: string } | null}
 */
function findNearestLineDirective(getLineText, fromLine) {
    for (let i = fromLine; i >= 0; i--) {
        const directive = parseLineDirective(getLineText(i));
        if (directive) return directive;
    }
    return null;
}

/**
 * Whether the cursor sits on a forward declaration, i.e. directly below the
 * `#line` directive that names its real source location.
 * @param {(line: number) => string} getLineText
 * @param {number} line  0-based cursor line
 * @returns {boolean}
 */
function isOnForwardDeclaration(getLineText, line) {
    return line >= 1 && parseLineDirective(getLineText(line - 1)) !== null;
}

/** Name in a generated forward: `ret name(params);` or `extern type name[4];`. */
const FORWARD_NAME_RE = /^(?:extern\s+)?[A-Za-z_]\w*[\s\*&]+([A-Za-z_]\w*)\s*(?:\(|\[|;)/;

/**
 * Name of the symbol a generated forward declares, or null.
 * @param {string} lineText
 * @returns {string|null}
 */
function parseForwardName(lineText) {
    const match = FORWARD_NAME_RE.exec(lineText || '');
    return match ? match[1] : null;
}

/**
 * Line (1-based) where `name` is defined in `text`, or null. Uses the same
 * extractors that build the header, so a stale header does not matter.
 * @param {string} name
 * @param {string} text
 * @returns {number|null}
 */
function findDefinitionLine(name, text) {
    const def = extractTopLevelFunctionDefs(text).find(d => d.name === name)
        || extractTopLevelVariableDefs(text).find(v => v.name === name);
    return def ? def.line : null;
}

/**
 * Redirect only when a generated forwards file was just opened. A file that
 * was already visible is left alone so users can still inspect it on purpose.
 * @param {string} fsPath
 * @param {boolean} wasVisibleBefore
 * @returns {boolean}
 */
function shouldRedirectAutoForwards(fsPath, wasVisibleBefore) {
    return !wasVisibleBefore && AUTO_FORWARDS_FILE_PATTERN.test(fsPath || '');
}

async function redirectEditor(editor) {
    const { document, selection, viewColumn } = editor;
    const lineText = i => document.lineAt(i).text;
    // Only the declaration line counts: an intentional open starts at line 0.
    if (!isOnForwardDeclaration(lineText, selection.active.line)) return false;
    const directive = parseLineDirective(lineText(selection.active.line - 1));
    if (!directive || AUTO_FORWARDS_FILE_PATTERN.test(directive.path)) return false;

    // The header is refreshed on save, but the user may have edited the real
    // file since (autoSave is off by default). When that file is open, its
    // buffer is the truth: look the definition up there by name and only fall
    // back to the #line number when it is not open or the name is not found.
    const targetLine = resolveTargetLine(lineText(selection.active.line), directive);

    // Leave the generated file's cursor at the top: VS Code restores the last view
    // state on reopen, and a restored declaration position would redirect again.
    editor.selection = new vscode.Selection(0, 0, 0, 0);
    await vscode.window.showTextDocument(vscode.Uri.file(directive.path), {
        viewColumn,
        preview: true,
        selection: new vscode.Range(targetLine, selection.active.character, targetLine, selection.active.character)
    });
    return true;
}

/**
 * 0-based target line for a forward declaration line.
 * @param {string} declarationLine  text of the forward in the generated header
 * @param {{ line: number, path: string }} directive  the #line above it
 * @returns {number}
 */
function resolveTargetLine(declarationLine, directive) {
    const fallback = directive.line - 1;
    const name = parseForwardName(declarationLine);
    if (!name) return fallback;
    const open = (vscode.workspace.textDocuments || []).find(d =>
        d.uri && d.uri.fsPath && AUTO_FORWARDS_SAME_PATH(d.uri.fsPath, directive.path));
    if (!open) return fallback;
    const found = findDefinitionLine(name, open.getText());
    return found ? found - 1 : fallback;
}

const AUTO_FORWARDS_SAME_PATH = (a, b) => {
    // The header records forward slashes (normalizePath); uri.fsPath on Windows
    // has backslashes and may differ in drive-letter case.
    const norm = p => p.replace(/\\/g, '/');
    return process.platform === 'win32'
        ? norm(a).toLowerCase() === norm(b).toLowerCase()
        : norm(a) === norm(b);
};

/**
 * Register the listeners that perform the redirect.
 * @param {import('vscode').ExtensionContext} context
 * @param {{ fallbackDelayMs?: number }} [options]  tests raise the fallback delay
 *        to tell the selection-driven redirect apart from the timer
 */
function registerAutoForwardsRedirect(context, options = {}) {
    const fallbackDelayMs = options.fallbackDelayMs !== undefined ? options.fallbackDelayMs : REDIRECT_DELAY_MS;
    const uriKeys = () => new Set(vscode.window.visibleTextEditors.map(e => e.document.uri.toString()));
    let visibleBefore = uriKeys();
    // Snapshot one tick later so the comparison does not depend on whether VS Code
    // fires the "visible" or the "active" event first for a newly opened editor.
    const refreshSnapshot = () => setTimeout(() => { visibleBefore = uriKeys(); }, 0);

    // Editors that just became active and wait for VS Code to place the cursor.
    const pending = new Map();
    const attempt = editor => {
        const key = editor.document.uri.toString();
        // Only the active editor is redirected: a late selection event for a file
        // the user has already left must not pull the focus back.
        if (pending.get(key) !== editor || vscode.window.activeTextEditor !== editor) return;
        redirectEditor(editor)
            .then(redirected => { if (redirected && pending.get(key) === editor) pending.delete(key); })
            .catch(err => mqlLogger.error('MQL Tools: auto-forwards redirect failed', err));
    };

    context.subscriptions.push(
        vscode.window.onDidChangeVisibleTextEditors(refreshSnapshot),
        vscode.window.onDidChangeTextEditorSelection(event => {
            // VS Code places the navigation cursor right after opening the editor.
            // Reacting here is faster than any timer, so the generated file is
            // replaced before it is ever painted (no flash, see issue #83).
            if (pending.size > 0) attempt(event.textEditor);
        }),
        vscode.window.onDidChangeActiveTextEditor(editor => {
            if (!editor) return;
            const wasVisible = visibleBefore.has(editor.document.uri.toString());
            refreshSnapshot();
            if (!shouldRedirectAutoForwards(editor.document.uri.fsPath, wasVisible)) return;
            pending.set(editor.document.uri.toString(), editor);
            // Remove only our own entry: a newer navigation into the same file may
            // have replaced it in the meantime and must keep its pending state.
            setTimeout(() => {
                attempt(editor);
                if (pending.get(editor.document.uri.toString()) === editor) pending.delete(editor.document.uri.toString());
            }, fallbackDelayMs);
        })
    );
}

module.exports = {
    parseLineDirective,
    findNearestLineDirective,
    isOnForwardDeclaration,
    parseForwardName,
    findDefinitionLine,
    shouldRedirectAutoForwards,
    registerAutoForwardsRedirect,
    REDIRECT_DELAY_MS
};
