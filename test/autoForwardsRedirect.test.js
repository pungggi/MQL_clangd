'use strict';
const assert = require('assert');
const {
    parseLineDirective,
    findNearestLineDirective,
    isOnForwardDeclaration,
    shouldRedirectAutoForwards
} = require('../src/autoForwardsRedirect');

suite('autoForwardsRedirect', () => {
    const FORWARDS_PATH = 'C:\\ws\\.mql-auto-forwards\\Main.8d70d6d0.auto.mqh';
    // Shape of a generated forwards file (see buildAutoForwardsContent).
    const FORWARDS_LINES = [
        '#ifndef GUARD',
        '#define GUARD',
        '#line 16 "C:/ws/Main.mq5"',
        'double Helper(double a, double b);',
        '#line 25 "C:/ws/Main.mq5"',
        'string TFToString(ENUM_TIMEFRAMES tf);',
        '',
        '#endif'
    ];
    const forwardsLineText = i => FORWARDS_LINES[i];

    test('parseLineDirective reads line number and path', () => {
        assert.deepStrictEqual(
            parseLineDirective('#line 2503 "C:/ws/HA+MA+PP+MM.8d70d6d0.mq5"'),
            { line: 2503, path: 'C:/ws/HA+MA+PP+MM.8d70d6d0.mq5' }
        );
    });

    test('parseLineDirective rejects other lines and line 0', () => {
        assert.strictEqual(parseLineDirective('string TFToString(ENUM_TIMEFRAMES tf);'), null);
        assert.strictEqual(parseLineDirective('#line 0 "C:/x.mq5"'), null);
        assert.strictEqual(parseLineDirective(''), null);
        assert.strictEqual(parseLineDirective(undefined), null);
    });

    test('findNearestLineDirective picks the directive above the cursor line', () => {
        const lines = [
            '#ifndef GUARD',
            '#line 16 "C:/ws/Main.mq5"',
            'double Helper(double a, double b);',
            '#line 25 "C:/ws/Main.mq5"',
            'string TFToString(ENUM_TIMEFRAMES tf);',
            '#endif'
        ];
        const found = findNearestLineDirective(i => lines[i], 4);
        assert.deepStrictEqual(found, { line: 25, path: 'C:/ws/Main.mq5' });
        assert.deepStrictEqual(findNearestLineDirective(i => lines[i], 2), { line: 16, path: 'C:/ws/Main.mq5' });
    });

    test('findNearestLineDirective returns null when no directive is above', () => {
        const lines = ['#ifndef GUARD', '#define GUARD'];
        assert.strictEqual(findNearestLineDirective(i => lines[i], 1), null);
    });

    test('isOnForwardDeclaration is true only on the line directly below a #line directive', () => {
        assert.strictEqual(isOnForwardDeclaration(forwardsLineText, 3), true);
        assert.strictEqual(isOnForwardDeclaration(forwardsLineText, 5), true);
        // Intentional opens start at the top of the file: no redirect there.
        assert.strictEqual(isOnForwardDeclaration(forwardsLineText, 0), false);
        assert.strictEqual(isOnForwardDeclaration(forwardsLineText, 1), false);
        assert.strictEqual(isOnForwardDeclaration(forwardsLineText, 2), false, 'the #line line itself is not a declaration');
        assert.strictEqual(isOnForwardDeclaration(forwardsLineText, 4), false, 'a #line line');
        assert.strictEqual(isOnForwardDeclaration(forwardsLineText, 6), false, 'blank line');
        assert.strictEqual(isOnForwardDeclaration(forwardsLineText, 7), false, '#endif');
    });

    test('shouldRedirectAutoForwards redirects a newly shown forwards file', () => {
        assert.strictEqual(shouldRedirectAutoForwards(FORWARDS_PATH, false), true);
        assert.strictEqual(shouldRedirectAutoForwards('/home/u/ws/.mql-auto-forwards/A.1234abcd.auto.mqh', false), true);
    });

    test('shouldRedirectAutoForwards leaves an already visible forwards file alone', () => {
        assert.strictEqual(shouldRedirectAutoForwards(FORWARDS_PATH, true), false);
    });

    test('shouldRedirectAutoForwards ignores regular sources', () => {
        assert.strictEqual(shouldRedirectAutoForwards('C:\\ws\\Main.mq5', false), false);
        assert.strictEqual(shouldRedirectAutoForwards('C:\\ws\\Include\\Util.mqh', false), false);
        assert.strictEqual(shouldRedirectAutoForwards('C:\\ws\\other\\Main.auto.mqh', false), false);
    });
});
