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

const AUTO_FORWARDS_FILE_PATTERN = /[\\/]\.mql-auto-forwards[\\/][^\\/]+\.auto\.mqh$/i;
const LINE_DIRECTIVE_PATTERN = /^\s*#line\s+(\d+)\s+"([^"]+)"\s*$/;
/**
 * VS Code fires `onDidChangeActiveTextEditor` for a freshly opened editor
 * BEFORE it applies the selection that a navigation (Go to Definition) asked
 * for, so the cursor must be read one tick later, not inside the event.
 */
const REDIRECT_DELAY_MS = 150;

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
    if (!isOnForwardDeclaration(lineText, selection.active.line)) return;
    const directive = parseLineDirective(lineText(selection.active.line - 1));
    if (!directive || AUTO_FORWARDS_FILE_PATTERN.test(directive.path)) return;

    const targetLine = directive.line - 1;
    // Leave the generated file's cursor at the top: VS Code restores the last view
    // state on reopen, and a restored declaration position would redirect again.
    editor.selection = new vscode.Selection(0, 0, 0, 0);
    await vscode.window.showTextDocument(vscode.Uri.file(directive.path), {
        viewColumn,
        preview: true,
        selection: new vscode.Range(targetLine, selection.active.character, targetLine, selection.active.character)
    });
}

/**
 * Register the listeners that perform the redirect.
 * @param {import('vscode').ExtensionContext} context
 */
function registerAutoForwardsRedirect(context) {
    const uriKeys = () => new Set(vscode.window.visibleTextEditors.map(e => e.document.uri.toString()));
    let visibleBefore = uriKeys();
    // Snapshot one tick later so the comparison does not depend on whether VS Code
    // fires the "visible" or the "active" event first for a newly opened editor.
    const refreshSnapshot = () => setTimeout(() => { visibleBefore = uriKeys(); }, 0);

    context.subscriptions.push(
        vscode.window.onDidChangeVisibleTextEditors(refreshSnapshot),
        vscode.window.onDidChangeActiveTextEditor(editor => {
            if (!editor) return;
            const wasVisible = visibleBefore.has(editor.document.uri.toString());
            refreshSnapshot();
            if (!shouldRedirectAutoForwards(editor.document.uri.fsPath, wasVisible)) return;
            // Let VS Code finish placing the cursor before looking at it.
            setTimeout(() => {
                if (vscode.window.activeTextEditor !== editor) return;
                redirectEditor(editor).catch(err => mqlLogger.error('MQL Tools: auto-forwards redirect failed', err));
            }, REDIRECT_DELAY_MS);
        })
    );
}

module.exports = {
    parseLineDirective,
    findNearestLineDirective,
    isOnForwardDeclaration,
    shouldRedirectAutoForwards,
    registerAutoForwardsRedirect,
    REDIRECT_DELAY_MS
};
