const assert = require('assert');

const {
    analyzeDocument,
    isLightweightDiagnosticsEnabled,
    extractControlConditions
} = require('../src/lightweightDiagnostics');

function makeDoc(source, fileName = 'test.mq5') {
    return {
        getText: () => source,
        fileName,
        uri: `file:///${fileName}`,
        positionAt: (offset) => {
            const before = source.slice(0, offset);
            const lines = before.split('\n');
            return { line: lines.length - 1, character: lines[lines.length - 1].length };
        }
    };
}

function codes(diagnostics) {
    return diagnostics.map(d => d.code).filter(Boolean);
}

suite('lightweightDiagnostics — comment stripping (issue #39)', () => {
    test('does not flag = inside a line comment after if condition', () => {
        const doc = makeDoc('if (TotalRecovery) // This is an = example (comment)\n{\n}');
        assert.deepStrictEqual(codes(analyzeDocument(doc)), []);
    });

    test('still flags real assignment in condition', () => {
        const doc = makeDoc('if (x = 5)\n{\n}');
        assert.deepStrictEqual(codes(analyzeDocument(doc)), ['assignment-in-condition']);
    });

    test('does not flag intentional assignment paired with comparison', () => {
        const doc = makeDoc('if ((x = func()) != 0)\n{\n}');
        assert.deepStrictEqual(codes(analyzeDocument(doc)), []);
    });

    test('flags real assignment even when a == appears later in a comment', () => {
        const doc = makeDoc('if (x = 5) // is == intended?\n{\n}');
        assert.deepStrictEqual(codes(analyzeDocument(doc)), ['assignment-in-condition']);
    });

    test('does not flag = inside an inline block comment in condition', () => {
        const doc = makeDoc('if (TotalRecovery /* x = 1 */)\n{\n}');
        assert.deepStrictEqual(codes(analyzeDocument(doc)), []);
    });

    test('does not flag }; that appears inside a block comment', () => {
        const doc = makeDoc('void f() { /* }; */ }');
        assert.deepStrictEqual(codes(analyzeDocument(doc)), []);
    });

    test('still flags real }; at code level', () => {
        const doc = makeDoc('int x = 5;\n};');
        assert.deepStrictEqual(codes(analyzeDocument(doc)), ['unnecessary-semicolon']);
    });

    test('diagnostic range columns line up with the original line', () => {
        const doc = makeDoc('if (x = 5) // = comment\n{\n}');
        const diags = analyzeDocument(doc);
        assert.strictEqual(diags.length, 1);
        const r = diags[0].range;
        assert.strictEqual(r.start.line, 0);
        assert.strictEqual(r.start.character, 0);
        assert.ok(r.end.character > r.start.character);
    });

    test('does not flag = inside a string literal in condition', () => {
        const doc = makeDoc('if (s == "a = b")\n{\n}');
        assert.deepStrictEqual(codes(analyzeDocument(doc)), []);
    });

    test('multi-line block comment spanning lines is fully ignored', () => {
        const doc = makeDoc('/* this is\n  if (x = 5)\n  end */\nint y = 1;');
        assert.deepStrictEqual(codes(analyzeDocument(doc)), []);
    });

    test('flags assignment-in-condition when a block comment closes earlier on the same line', () => {
        // Regression: previously this whole line was skipped because the line
        // began inside a block comment, so the trailing `if (x = 5)` slipped
        // past the analyzer.
        const doc = makeDoc('/* hdr */ if (x = 5)\n{\n}');
        assert.deepStrictEqual(codes(analyzeDocument(doc)), ['assignment-in-condition']);
    });

    test('does not flag }; in struct preceded by a block comment', () => {
        // Regression: the struct/class/enum guard now runs on the
        // comment-stripped line so leading comments do not defeat it.
        const doc = makeDoc('/* hdr */ struct Foo { int x; };');
        assert.deepStrictEqual(codes(analyzeDocument(doc)), []);
    });

    test('does not flag escaped quotes inside a string in condition', () => {
        const doc = makeDoc('if (s == "a \\"=\\" b")\n{\n}');
        assert.deepStrictEqual(codes(analyzeDocument(doc)), []);
    });

    test('does not crash on an unterminated block comment at EOF', () => {
        const doc = makeDoc('/* unterminated\n   if (x = 5)\n   no closer here');
        // The scanner must not throw, and content inside the unterminated
        // comment must not produce diagnostics.
        const diags = analyzeDocument(doc);
        assert.deepStrictEqual(codes(diags), []);
    });

    test('does not flag = inside an MQL char literal', () => {
        const doc = makeDoc("if (delim == '=')\n{\n}");
        assert.deepStrictEqual(codes(analyzeDocument(doc)), []);
    });
});

suite('lightweightDiagnostics — balanced condition extraction (issue #81)', () => {
    test('does not flag assignment in body after single-line if (issue #81 repro)', () => {
        const doc = makeDoc('if(inpNoDateCndls) CalculateIndexes(); nopivots = true; setRed("Pivots PP")');
        assert.deepStrictEqual(codes(analyzeDocument(doc)), []);
    });

    test('does not flag assignment in single-line if body ending with a function call', () => {
        const doc = makeDoc('if (flag) x = 1; doWork()');
        assert.deepStrictEqual(codes(analyzeDocument(doc)), []);
    });

    test('does not flag assignment in single-line while body ending with a function call', () => {
        const doc = makeDoc('while (running) step = next()');
        assert.deepStrictEqual(codes(analyzeDocument(doc)), []);
    });

    test('handles nested parentheses in condition followed by assignment in body', () => {
        const doc = makeDoc('if (check(a, b(1)) && ready()) result = compute(2)');
        assert.deepStrictEqual(codes(analyzeDocument(doc)), []);
    });

    test('handles closing parenthesis inside a string literal within the condition', () => {
        const doc = makeDoc('if (hasMarker(")")) flag = true; done()');
        assert.deepStrictEqual(codes(analyzeDocument(doc)), []);
    });

    test('does not flag = inside escaped quotes in a condition without comparison', () => {
        const doc = makeDoc('if (setRed("a \\"=\\" b"))');
        assert.deepStrictEqual(codes(analyzeDocument(doc)), []);
    });

    test('does not flag intentional double-parenthesized assignment in condition', () => {
        const doc = makeDoc('if ((ticket = OrderSend(req, res))) { }');
        assert.deepStrictEqual(codes(analyzeDocument(doc)), []);
    });

    test('still flags assignment inside a non-outer-wrapped sub-expression', () => {
        const doc = makeDoc('if ((a) && (b = 1)) { }');
        assert.deepStrictEqual(codes(analyzeDocument(doc)), ['assignment-in-condition']);
    });

    test('still flags real assignment in condition on a single-line if statement', () => {
        const line = 'if (x = 5) return;';
        const doc = makeDoc(line);
        const diags = analyzeDocument(doc);
        assert.deepStrictEqual(codes(diags), ['assignment-in-condition']);
        // Range must cover only `if (x = 5)`, not the trailing ` return;`
        assert.strictEqual(diags[0].range.start.character, 0);
        assert.strictEqual(diags[0].range.end.character, 'if (x = 5)'.length);
    });

    test('checks multiple if statements on the same line independently', () => {
        const line = 'if (ok) done = true; else if (flag = 1) reset();';
        const doc = makeDoc(line);
        const diags = analyzeDocument(doc);
        assert.deepStrictEqual(codes(diags), ['assignment-in-condition']);
        const expectedStart = line.indexOf('if (flag = 1)');
        assert.strictEqual(diags[0].range.start.character, expectedStart);
        assert.strictEqual(diags[0].range.end.character, expectedStart + 'if (flag = 1)'.length);
    });

    test('does not match #if preprocessor directives', () => {
        assert.deepStrictEqual(extractControlConditions('#if (DEBUG = 1)'), []);
        assert.deepStrictEqual(extractControlConditions('  #  if (DEBUG = 1)'), []);
    });

    test('does not flag intentional assignment compared with standalone < or >', () => {
        const gtDoc = makeDoc('if ((handle = FileOpen("data.csv", FILE_READ)) > 0) { }');
        assert.deepStrictEqual(codes(analyzeDocument(gtDoc)), []);

        const ltDoc = makeDoc('while ((n = readNext()) < limit) { }');
        assert.deepStrictEqual(codes(analyzeDocument(ltDoc)), []);
    });

    test('still flags assignment when ->, <<, or >> appear in condition (not comparison operators)', () => {
        const arrowDoc = makeDoc('if (ptr->val = 1) { }');
        assert.deepStrictEqual(codes(analyzeDocument(arrowDoc)), ['assignment-in-condition']);

        const shlDoc = makeDoc('if (mask = 1 << 3) { }');
        assert.deepStrictEqual(codes(analyzeDocument(shlDoc)), ['assignment-in-condition']);

        const shrDoc = makeDoc('if (half = total >> 1) { }');
        assert.deepStrictEqual(codes(analyzeDocument(shrDoc)), ['assignment-in-condition']);
    });

    test('skips incomplete multi-line conditions without crashing or false positives', () => {
        const doc = makeDoc('if (a &&\n    b) { x = 1; }');
        assert.deepStrictEqual(codes(analyzeDocument(doc)), []);
    });
});

suite('lightweightDiagnostics — MinimalMode and setting policy', () => {
    function makeConfig(values) {
        return {
            get: (key, fallback) => (key in values ? values[key] : fallback)
        };
    }

    test('enabled by default when MinimalMode is false', () => {
        assert.strictEqual(isLightweightDiagnosticsEnabled(makeConfig({})), true);
    });

    test('disabled when Diagnostics.Lightweight is false', () => {
        assert.strictEqual(
            isLightweightDiagnosticsEnabled(makeConfig({ 'Diagnostics.Lightweight': false })),
            false
        );
    });

    test('disabled when MinimalMode is true even if Diagnostics.Lightweight is true', () => {
        assert.strictEqual(
            isLightweightDiagnosticsEnabled(makeConfig({ MinimalMode: true, 'Diagnostics.Lightweight': true })),
            false
        );
    });
});
