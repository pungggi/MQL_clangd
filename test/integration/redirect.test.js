'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vscode = require('vscode');
const { registerAutoForwardsRedirect, REDIRECT_DELAY_MS } = require('../../src/autoForwardsRedirect');

const sleep = ms => new Promise(r => setTimeout(r, ms));
const norm = p => path.normalize(p).toLowerCase();
// The production fallback is REDIRECT_DELAY_MS (300 ms); the test raises it so
// it can tell the selection-driven redirect from the timer path.
const FALLBACK_MS_FOR_TEST = 5000;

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
        registerAutoForwardsRedirect({ subscriptions }, { fallbackDelayMs: FALLBACK_MS_FOR_TEST });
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
        // issue #83). The fallback is raised to FALLBACK_MS_FOR_TEST here, so a
        // redirect that arrives well before it proves the selection path. CI
        // runners open the first editor slowly, hence polling instead of a
        // fixed sleep.
        const startedAt = Date.now();
        let redirectedAfterMs = -1;
        for (let i = 0; i < 100 && redirectedAfterMs < 0; i++) {
            await sleep(20);
            const a = vscode.window.activeTextEditor;
            if (a && norm(a.document.uri.fsPath) === norm(realPath)) redirectedAfterMs = Date.now() - startedAt;
        }
        console.log(`[redirect] real source active after ${redirectedAfterMs} ms (fallback ${FALLBACK_MS_FOR_TEST} ms)`);
        assert.ok(redirectedAfterMs >= 0, 'the real source became active');
        assert.ok(redirectedAfterMs < FALLBACK_MS_FOR_TEST - 1000,
            `redirect took ${redirectedAfterMs} ms; the selection-driven path must beat the ${FALLBACK_MS_FOR_TEST} ms fallback`);
        await sleep(REDIRECT_DELAY_MS);

        const active = await waitForLine(2);
        assert.ok(active, 'an editor is active');
        assert.strictEqual(norm(active.document.uri.fsPath), norm(realPath),
            'the real source replaces the generated file, got ' + active.document.uri.fsPath);
        assert.strictEqual(active.selection.active.line, 2, 'cursor on the #line target (3 -> index 2)');
        assert.ok(!vscode.window.visibleTextEditors.some(e => norm(e.document.uri.fsPath) === norm(forwardsPath)),
            'the generated file is no longer visible (its preview tab was replaced)');
    });

    test('the target line comes from the open buffer, so unsaved edits land correctly (Grok review, PR #88)', async function () {
        this.timeout(20000);
        // Open the real file and move the definition down two lines WITHOUT saving:
        // the header on disk still says '#line 3'.
        const real = await vscode.window.showTextDocument(vscode.Uri.file(realPath), { preview: false });
        const applied = await real.edit(edit => edit.insert(new vscode.Position(0, 0), '// added later\n// added later\n'));
        assert.ok(applied && real.document.lineAt(0).text === '// added later', 'buffer is edited');
        assert.ok(real.document.isDirty, 'buffer is edited but unsaved');

        await vscode.window.showTextDocument(vscode.Uri.file(forwardsPath), {
            preview: true,
            selection: new vscode.Range(3, 7, 3, 13)
        });
        const active = await waitForLine(4);
        assert.ok(active && norm(active.document.uri.fsPath) === norm(realPath), 'redirected to the real source');
        assert.strictEqual(active.selection.active.line, 4,
            'Helper is now on line 5 (index 4) in the buffer, not on the stale #line 3 (index 2)');
        assert.ok(active.document.isDirty, 'the buffer was never saved');

        // Leave the fixture clean for the next test: revert instead of saving.
        await vscode.commands.executeCommand('workbench.action.files.revert');
    });

    const tabFor = p => {
        for (const g of vscode.window.tabGroups.all) {
            for (const t of g.tabs) {
                if (t.input && t.input.uri && norm(t.input.uri.fsPath) === norm(p)) return t;
            }
        }
        return undefined;
    };
    const waitForRedirect = async () => {
        let a = null;
        for (let i = 0; i < 200 && !(a && norm(a.document.uri.fsPath) === norm(realPath)); i++) {
            await sleep(20);
            a = vscode.window.activeTextEditor;
        }
        return a;
    };
    // VS Code makes the editor active first and applies the requested selection a
    // tick later (slow runners): wait for the cursor line before asserting it.
    const waitForLine = async line => {
        let a = null;
        for (let i = 0; i < 200; i++) {
            a = vscode.window.activeTextEditor;
            if (a && norm(a.document.uri.fsPath) === norm(realPath) && a.selection.active.line === line) return a;
            await sleep(20);
        }
        return a;
    };

    // Fourth report on #83 (screenshots): the .auto.mqh stayed open as a tab next
    // to the source. Two causes, both covered here: the file opened as a regular
    // tab (editor preview disabled) was not replaced, and a file that was already
    // open suppressed the redirect entirely.
    test('a generated file opened as a regular tab is closed after the redirect', async function () {
        this.timeout(20000);
        await vscode.window.showTextDocument(vscode.Uri.file(forwardsPath), { selection: new vscode.Range(3, 7, 3, 13) });
        const active = await waitForLine(2);
        assert.ok(active && norm(active.document.uri.fsPath) === norm(realPath), 'redirected to the real source');
        assert.strictEqual(active.selection.active.line, 2);
        for (let i = 0; i < 50 && tabFor(forwardsPath); i++) await sleep(20);
        assert.strictEqual(tabFor(forwardsPath), undefined, 'no tab of the generated file is left');
    });

    test('a generated file that is already open as a tab still redirects the next navigation and is closed', async function () {
        this.timeout(20000);
        // Left over from an older version: open as a regular tab, cursor at the top.
        await vscode.window.showTextDocument(vscode.Uri.file(forwardsPath), { preview: false, selection: new vscode.Range(0, 0, 0, 0) });
        await sleep(REDIRECT_DELAY_MS * 2);
        assert.ok(tabFor(forwardsPath), 'the generated file is open as a tab');

        // Go to Definition into that already visible file.
        await vscode.window.showTextDocument(vscode.Uri.file(forwardsPath), { selection: new vscode.Range(3, 7, 3, 13) });
        const active = await waitForRedirect();
        assert.ok(active && norm(active.document.uri.fsPath) === norm(realPath),
            'redirected although the file was already open, got ' + (active && active.document.uri.fsPath));
        for (let i = 0; i < 50 && tabFor(forwardsPath); i++) await sleep(20);
        assert.strictEqual(tabFor(forwardsPath), undefined, 'the leftover tab is closed');
    });

    test('opening the generated file at the top leaves it open, including via the fallback', async function () {
        // Wait past the configured fallback so this covers the timer path as well
        // as the selection path (CodeRabbit, PR #87).
        this.timeout(FALLBACK_MS_FOR_TEST + 10000);
        await vscode.window.showTextDocument(vscode.Uri.file(forwardsPath), {
            preview: false,
            selection: new vscode.Range(0, 0, 0, 0)
        });
        await sleep(FALLBACK_MS_FOR_TEST + 500);
        const active = vscode.window.activeTextEditor;
        assert.strictEqual(norm(active.document.uri.fsPath), norm(forwardsPath), 'no redirect for an intentional open');
    });
});
