'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vscode = require('vscode');
const { registerAutoForwardsRedirect, REDIRECT_DELAY_MS } = require('../../src/autoForwardsRedirect');

const sleep = ms => new Promise(r => setTimeout(r, ms));
const norm = p => path.normalize(p).toLowerCase();

// Regression for issue #83 (second report): Ctrl+LMB still opened the generated
// .auto.mqh. The active-editor event fires before VS Code has placed the cursor
// on the declaration, so an immediate check saw line 0 and did nothing.
suite('autoForwardsRedirect in a real VS Code host', () => {
    const subscriptions = [];
    let dir;
    let realPath;
    let forwardsPath;

    suiteSetup(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mql-redirect-'));
        realPath = path.join(dir, 'Main.mq5');
        fs.writeFileSync(realPath, [
            'void OnTick() {}',
            'int counter = 0;',
            'double Helper(double a, double b) { return a; }',
            ''
        ].join('\n'));
        fs.mkdirSync(path.join(dir, '.mql-auto-forwards'));
        forwardsPath = path.join(dir, '.mql-auto-forwards', 'Main.1234abcd.auto.mqh');
        fs.writeFileSync(forwardsPath, [
            '#ifndef MQL_AUTO_FORWARDS_INCLUDED_1234ABCD',
            '#define MQL_AUTO_FORWARDS_INCLUDED_1234ABCD',
            '#line 3 "' + realPath.replace(/\\/g, '/') + '"',
            'double Helper(double a, double b);',
            '#endif',
            ''
        ].join('\n'));
        registerAutoForwardsRedirect({ subscriptions });
    });

    setup(async () => {
        await vscode.commands.executeCommand('workbench.action.closeAllEditors');
        await sleep(REDIRECT_DELAY_MS * 2);
    });

    suiteTeardown(() => {
        subscriptions.forEach(d => d && d.dispose && d.dispose());
        fs.rmSync(dir, { recursive: true, force: true });
    });

    test('navigation onto a forward declaration opens the real source at the recorded line', async () => {
        // Observed in this host: when onDidChangeActiveTextEditor fires, the
        // selection is still at line 0; VS Code applies it one tick later and
        // the redirect reacts to that selection event.
        await vscode.window.showTextDocument(vscode.Uri.file(forwardsPath), {
            preview: true,
            selection: new vscode.Range(3, 7, 3, 13)
        });
        const immediate = vscode.window.activeTextEditor && norm(vscode.window.activeTextEditor.document.uri.fsPath) === norm(realPath);
        console.log(`[redirect] real source active right after showTextDocument resolved: ${immediate}`);
        // The redirect must come from the selection event, not from the fallback
        // timer: otherwise the generated file is painted first (the flash from
        // issue #83). So it has to be done well before REDIRECT_DELAY_MS.
        await sleep(REDIRECT_DELAY_MS / 2);
        const early = vscode.window.activeTextEditor;
        assert.ok(early && norm(early.document.uri.fsPath) === norm(realPath),
            'the real source is active before the fallback timer fires, got ' + (early && early.document.uri.fsPath));
        await sleep(REDIRECT_DELAY_MS * 4);

        const active = vscode.window.activeTextEditor;
        assert.ok(active, 'an editor is active');
        assert.strictEqual(norm(active.document.uri.fsPath), norm(realPath),
            'the real source replaces the generated file, got ' + active.document.uri.fsPath);
        assert.strictEqual(active.selection.active.line, 2, 'cursor on the #line target (3 -> index 2)');
        assert.ok(!vscode.window.visibleTextEditors.some(e => norm(e.document.uri.fsPath) === norm(forwardsPath)),
            'the generated file is no longer visible (its preview tab was replaced)');
    });

    test('opening the generated file at the top leaves it open', async () => {
        await vscode.window.showTextDocument(vscode.Uri.file(forwardsPath), {
            preview: false,
            selection: new vscode.Range(0, 0, 0, 0)
        });
        await sleep(REDIRECT_DELAY_MS * 4);
        const active = vscode.window.activeTextEditor;
        assert.strictEqual(norm(active.document.uri.fsPath), norm(forwardsPath), 'no redirect for an intentional open');
    });
});
