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
 */
const vscode = require('vscode');
const mqlLogger = require('./logger');

const AUTO_FORWARDS_FILE_PATTERN = /[\\/]\.mql-auto-forwards[\\/][^\\/]+\.auto\.mqh$/i;
const LINE_DIRECTIVE_PATTERN = /^\s*#line\s+(\d+)\s+"([^"]+)"\s*$/;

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
    const directive = findNearestLineDirective(i => document.lineAt(i).text, selection.active.line);
    if (!directive || AUTO_FORWARDS_FILE_PATTERN.test(directive.path)) return;

    const targetLine = directive.line - 1;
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
            redirectEditor(editor).catch(err => mqlLogger.error('MQL Tools: auto-forwards redirect failed', err));
        })
    );
}

module.exports = {
    parseLineDirective,
    findNearestLineDirective,
    shouldRedirectAutoForwards,
    registerAutoForwardsRedirect
};
