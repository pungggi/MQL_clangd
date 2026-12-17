'use strict';
const vscode = require('vscode');

// Lightweight diagnostics collection (separate from MetaEditor diagnostics)
// NOTE: This is lazy-initialized to avoid accessing vscode APIs at module load time
let _lightweightDiagnostics = null;
function getLightweightDiagnostics() {
    if (!_lightweightDiagnostics) {
        _lightweightDiagnostics = vscode.languages.createDiagnosticCollection('mql-lightweight');
    }
    return _lightweightDiagnostics;
}

// Debounce timers per document
const diagnosticTimers = new Map();
const DEBOUNCE_DELAY = 600; // ms

/**
 * Determine whether lightweight diagnostics are enabled for the given config.
 * Disabled when MinimalMode is active or Diagnostics.Lightweight is false.
 * @param {object} [config]
 * @returns {boolean}
 */
function isLightweightDiagnosticsEnabled(config) {
    const cfg = config || vscode.workspace.getConfiguration('mql_tools');
    if (typeof cfg.get === 'function') {
        if (cfg.get('MinimalMode', false) === true) return false;
        return cfg.get('Diagnostics.Lightweight', true) !== false;
    }
    if (cfg.MinimalMode) return false;
    return cfg.Diagnostics?.Lightweight !== false;
}

/**
 * Replace string and char literal contents with spaces while keeping quote
 * delimiters and exact column positions. Prevents `=` or parentheses inside
 * literals (including escaped quotes) from confusing condition scanning.
 * @param {string} line
 * @returns {string}
 */
function maskLiteralsInLine(line) {
    let out = '';
    let quote = null;
    for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (quote) {
            if (ch === '\\' && i + 1 < line.length) {
                out += '  ';
                i++;
                continue;
            }
            if (ch === quote) {
                quote = null;
                out += ch;
            } else {
                out += ' ';
            }
        } else if (ch === '"' || ch === '\'') {
            quote = ch;
            out += ch;
        } else {
            out += ch;
        }
    }
    return out;
}

/**
 * Return true when `expr` is wrapped in a single matching outer pair of
 * parentheses, e.g. `(x = func())` — the C/MQL convention for intentional
 * assignment inside `if ((x = func()))`. Returns false for `(a) && (b = 1)`.
 * @param {string} expr - Trimmed condition text (with literals already masked)
 * @returns {boolean}
 */
function isFullyParenthesized(expr) {
    if (!expr.startsWith('(') || !expr.endsWith(')')) return false;
    let depth = 0;
    for (let i = 0; i < expr.length; i++) {
        if (expr[i] === '(') depth++;
        else if (expr[i] === ')') {
            depth--;
            if (depth === 0) {
                return i === expr.length - 1;
            }
        }
    }
    return false;
}

/**
 * Extract every balanced `if (...)` / `while (...)` condition on a single
 * comment-stripped line, along with exact `[start, end]` column offsets.
 * Stops at the matching `)` for each condition so statements in the body on
 * the same line (e.g. `if(cond) foo(); bar = true; baz()`) are never included.
 * @param {string} codeLine
 * @returns {Array<{keyword: string, condition: string, start: number, end: number}>}
 */
function extractControlConditions(codeLine) {
    const masked = maskLiteralsInLine(codeLine);
    const results = [];
    const headerRegex = /\b(if|while)[ \t]*\(/g;
    let match;
    while ((match = headerRegex.exec(masked)) !== null) {
        const start = match.index;
        // Skip preprocessor directives like `#if (...)` or `#  if (...)`
        if (masked.slice(0, start).trim() === '#') continue;

        const openParen = start + match[0].length - 1;
        let depth = 1;
        let pos = openParen + 1;
        while (pos < masked.length && depth > 0) {
            if (masked[pos] === '(') depth++;
            else if (masked[pos] === ')') depth--;
            pos++;
        }
        // Unbalanced on this line (multi-line condition or partial typing): skip
        if (depth !== 0) continue;

        const closeParen = pos - 1;
        results.push({
            keyword: match[1],
            condition: masked.slice(openParen + 1, closeParen),
            start,
            end: closeParen + 1
        });
        // Advance past this condition so any subsequent if/while on the same
        // line is scanned cleanly without re-entering nested parens.
        headerRegex.lastIndex = closeParen + 1;
    }
    return results;
}

/**
 * Analyze document and return lightweight diagnostics
 * @param {vscode.TextDocument} document
 * @returns {vscode.Diagnostic[]}
 */
function analyzeDocument(document) {
    const diagnostics = [];
    const text = document.getText();
    const lines = text.split('\n');

    // Track multi-line state across the entire document
    let inMultiLineString = false;
    let multiLineStringStartLine = -1;
    let inBlockComment = false;

    for (let i = 0; i < lines.length; i++) {
        // Strip trailing \r to handle CRLF line endings
        const line = lines[i].replace(/\r$/, '');
        const trimmed = line.trim();

        // --- Character scanner: always runs to maintain state ---
        // Tracks block comments, strings, char literals, and escape sequences.
        // Also builds `codeLine`: a copy of `line` with comment characters
        // replaced by spaces, preserving column positions for diagnostic ranges.
        let inString = inMultiLineString;
        let escaped = false;
        let quoteCount = 0;
        const hasLineContinuation = line.endsWith('\\');
        // Lines that began inside a multi-line string are not analyzable as code
        // (strings are not blanked in codeLine, so we'd otherwise treat string
        // content as if it were source).
        const lineStartedInMultilineString = inMultiLineString;
        let codeLine = '';

        for (let j = 0; j < line.length; j++) {
            const char = line[j];

            // Handle block comment state
            if (inBlockComment) {
                codeLine += ' ';
                if (char === '*' && j < line.length - 1 && line[j + 1] === '/') {
                    codeLine += ' ';
                    inBlockComment = false;
                    j++; // skip the '/'
                }
                continue;
            }

            // Skip escaped characters inside strings
            if (escaped) {
                escaped = false;
                codeLine += char;
                continue;
            }

            if (inString && char === '\\') {
                escaped = true;
                codeLine += char;
                continue;
            }

            // Outside strings: detect comment starts
            if (!inString) {
                // Single-line comment: blank out the rest of the line
                if (char === '/' && j < line.length - 1 && line[j + 1] === '/') {
                    codeLine += ' '.repeat(line.length - j);
                    break;
                }
                // Block comment start
                if (char === '/' && j < line.length - 1 && line[j + 1] === '*') {
                    inBlockComment = true;
                    codeLine += '  ';
                    j++; // skip the '*'
                    continue;
                }
                // Character literal containing a double quote: skip '"'
                if (char === '\'' && j + 2 < line.length && line[j + 1] === '"' && line[j + 2] === '\'') {
                    codeLine += line.substring(j, j + 3);
                    j += 2; // skip the '"' and closing '
                    continue;
                }
            }

            // Track string boundaries
            if (char === '"') {
                quoteCount++;
                if (!inString) {
                    inString = true;
                    if (multiLineStringStartLine === -1) {
                        multiLineStringStartLine = i;
                    }
                } else {
                    inString = false;
                }
            }
            codeLine += char;
        }

        // Update multi-line string state for next iteration
        if (!inMultiLineString && inString) {
            inMultiLineString = true;
        } else if (inMultiLineString && !inString) {
            inMultiLineString = false;
            multiLineStringStartLine = -1;
        }

        // --- Skip diagnostics for non-code lines ---
        // Lines wholly inside a multi-line string, or with no real code after
        // comment-stripping (pure comment / blank / mid-block-comment lines),
        // are not analyzable.
        const codeTrimmed = codeLine.trim();
        if (lineStartedInMultilineString || codeTrimmed === '') continue;

        // CHECK 1: Semicolon after closing brace (common typo, not struct/class/enum)
        // The struct/class/enum guard runs on the comment-stripped line so
        // leading comments like `/*...*/ struct Foo { ... };` are recognized.
        if (/\}\s*;/.test(codeLine) && !/^(struct|class|enum)/.test(codeTrimmed)) {
            const m = codeLine.match(/\}\s*;/);
            const col = m.index + m[0].lastIndexOf(';');
            const diag = new vscode.Diagnostic(
                new vscode.Range(i, col, i, col + 1),
                'Possibly unnecessary semicolon after closing brace',
                vscode.DiagnosticSeverity.Hint
            );
            diag.source = 'mql-lightweight';
            diag.code = 'unnecessary-semicolon';
            diagnostics.push(diag);
        }

        // CHECK 2: Assignment in condition (= instead of ==)
        // Only inspects the balanced (...) condition of each if/while on the
        // line — never statements after the closing parenthesis. Skips
        // intentional idioms like `if ((x = func()) != 0)` and `if ((x = func()))`.
        for (const cond of extractControlConditions(codeLine)) {
            const conditionTrimmed = cond.condition.trim();
            if (!conditionTrimmed || isFullyParenthesized(conditionTrimmed)) continue;
            // Has a single = (not ==, !=, <=, >=)
            const hasAssignment = /[^=!<>]=[^=]/.test(cond.condition);
            // Has a comparison operator (==, !=, <=, >=, or standalone < / >
            // excluding ->, <<, >>) — intentional assignment-and-compare idiom
            // such as `if ((handle = FileOpen(...)) > 0)` or `if ((x = f()) != 0)`.
            const hasComparison = /(?:[=!<>]=|(?<![<-])<(?!<)|(?<![>-])>(?!>))/.test(cond.condition);
            // Simple assignment like if(x=5) but NOT if((x=5)!=0)
            if (hasAssignment && !hasComparison) {
                const diag = new vscode.Diagnostic(
                    new vscode.Range(i, cond.start, i, cond.end),
                    'Possible assignment in condition (did you mean "==" instead of "="?)',
                    vscode.DiagnosticSeverity.Warning
                );
                diag.source = 'mql-lightweight';
                diag.code = 'assignment-in-condition';
                diagnostics.push(diag);
            }
        }

        // CHECK 3: Unclosed string literal check
        // Skip MQL directives that commonly have unbalanced quotes
        if (/^#(property|import|resource)\s/.test(trimmed)) continue;

        // Report suspicious patterns on this line
        // Only report if:
        // 1. We have odd quote count
        // 2. No line continuation
        // 3. Not inside a multi-line string that started earlier
        // 4. Not a #define macro (which often has odd quote patterns)
        if (!inMultiLineString && quoteCount % 2 !== 0 && !hasLineContinuation) {
            // Skip lines that look like macro definitions
            if (!/^\s*#\s*define\s/.test(line)) {
                const diag = new vscode.Diagnostic(
                    new vscode.Range(i, 0, i, line.length),
                    'Possible unclosed string literal',
                    vscode.DiagnosticSeverity.Warning
                );
                diag.source = 'mql-lightweight';
                diag.code = 'unclosed-string';
                diagnostics.push(diag);
            }
        }
    }
    
    // After processing all lines, check if there's an unclosed multi-line string
    if (inMultiLineString && multiLineStringStartLine >= 0) {
        const diag = new vscode.Diagnostic(
            new vscode.Range(multiLineStringStartLine, 0, multiLineStringStartLine, lines[multiLineStringStartLine].length),
            'Unclosed string literal (started here)',
            vscode.DiagnosticSeverity.Error
        );
        diag.source = 'mql-lightweight';
        diag.code = 'unclosed-string';
        diagnostics.push(diag);
    }

    // CHECK 4: Common MQL function typos
    const commonTypos = {
        'Ordersend': 'OrderSend', 'ordersend': 'OrderSend',
        'Orderclose': 'OrderClose', 'Symbolinfo': 'SymbolInfo',
        'symbolinfo': 'SymbolInfo', 'Accountinfo': 'AccountInfo',
        'accountinfo': 'AccountInfo', 'Positionget': 'PositionGet',
        'Iclose': 'iClose', 'Iopen': 'iOpen', 'Ihigh': 'iHigh', 'Ilow': 'iLow'
    };

    for (const [typo, correct] of Object.entries(commonTypos)) {
        const regex = new RegExp(`\\b${typo}\\b`, 'g');
        let match;
        while ((match = regex.exec(text)) !== null) {
            // Find line number for this match
            const pos = document.positionAt(match.index);
            const line = pos.line;
            const col = pos.character;
            diagnostics.push(new vscode.Diagnostic(
                new vscode.Range(line, col, line, col + typo.length),
                `Typo: '${typo}' should be '${correct}'`,
                vscode.DiagnosticSeverity.Error
            ));
        }
    }

    return diagnostics;
}

function clearAllLightweightDiagnostics() {
    for (const timer of diagnosticTimers.values()) {
        clearTimeout(timer);
    }
    diagnosticTimers.clear();
    if (_lightweightDiagnostics) {
        _lightweightDiagnostics.clear();
    }
}

/**
 * Update diagnostics for a document (debounced)
 * @param {vscode.TextDocument} document
 */
function updateDiagnostics(document) {
    if (!isLightweightDiagnosticsEnabled()) {
        const existingTimer = diagnosticTimers.get(document.uri);
        if (existingTimer) {
            clearTimeout(existingTimer);
            diagnosticTimers.delete(document.uri);
        }
        if (_lightweightDiagnostics) {
            _lightweightDiagnostics.delete(document.uri);
        }
        return;
    }
    const existingTimer = diagnosticTimers.get(document.uri);
    if (existingTimer) clearTimeout(existingTimer);
    const newTimer = setTimeout(() => {
        diagnosticTimers.delete(document.uri);
        if (!isLightweightDiagnosticsEnabled()) {
            if (_lightweightDiagnostics) {
                _lightweightDiagnostics.delete(document.uri);
            }
            return;
        }
        const diagnostics = analyzeDocument(document);
        getLightweightDiagnostics().set(document.uri, diagnostics);
    }, DEBOUNCE_DELAY);
    diagnosticTimers.set(document.uri, newTimer);
}

function clearDiagnostics(document) {

    const existingTimer = diagnosticTimers.get(document.uri);

    if (existingTimer) {

        clearTimeout(existingTimer);

        diagnosticTimers.delete(document.uri);

    }

    if (_lightweightDiagnostics) {
        _lightweightDiagnostics.delete(document.uri);
    }

}

/**
 * Register lightweight diagnostics handlers
 * @param {vscode.ExtensionContext} context
 */
function registerLightweightDiagnostics(context) {
    context.subscriptions.push(
        vscode.workspace.onDidChangeTextDocument((event) => {
            const ext = event.document.fileName.toLowerCase();
            if (ext.endsWith('.mq4') || ext.endsWith('.mq5') || ext.endsWith('.mqh')) {
                updateDiagnostics(event.document);
            }
        })
    );
    context.subscriptions.push(
        vscode.workspace.onDidOpenTextDocument((document) => {
            const ext = document.fileName.toLowerCase();
            if (ext.endsWith('.mq4') || ext.endsWith('.mq5') || ext.endsWith('.mqh')) {
                updateDiagnostics(document);
            }
        })
    );
    context.subscriptions.push(
        vscode.workspace.onDidCloseTextDocument((document) => {
            clearDiagnostics(document);
        })
    );
    if (typeof vscode.workspace.onDidChangeConfiguration === 'function') {
        context.subscriptions.push(
            vscode.workspace.onDidChangeConfiguration((event) => {
                if (!event.affectsConfiguration('mql_tools.MinimalMode') &&
                    !event.affectsConfiguration('mql_tools.Diagnostics.Lightweight')) {
                    return;
                }
                if (!isLightweightDiagnosticsEnabled()) {
                    clearAllLightweightDiagnostics();
                    return;
                }
                (vscode.workspace.textDocuments || []).forEach((document) => {
                    const ext = document.fileName.toLowerCase();
                    if (ext.endsWith('.mq4') || ext.endsWith('.mq5') || ext.endsWith('.mqh')) {
                        updateDiagnostics(document);
                    }
                });
            })
        );
    }
    // Dispose the diagnostic collection on extension shutdown. Reset the cached
    // instance too, so a re-activation creates a fresh collection instead of
    // writing into a disposed one.
    context.subscriptions.push({
        dispose: () => {
            clearAllLightweightDiagnostics();
            if (_lightweightDiagnostics) {
                _lightweightDiagnostics.dispose();
                _lightweightDiagnostics = null;
            }
        }
    });
    if (isLightweightDiagnosticsEnabled()) {
        vscode.workspace.textDocuments.forEach((document) => {
            const ext = document.fileName.toLowerCase();
            if (ext.endsWith('.mq4') || ext.endsWith('.mq5') || ext.endsWith('.mqh')) {
                updateDiagnostics(document);
            }
        });
    }
}

// Export getter function instead of the collection itself
// Pure helpers are exported for unit testing.
module.exports = {
    registerLightweightDiagnostics,
    getLightweightDiagnostics,
    analyzeDocument,
    isLightweightDiagnosticsEnabled,
    extractControlConditions
};
