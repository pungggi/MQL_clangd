'use strict';

const mqlLogger = require('./logger');

/**
 * Build a serializer for async work. Tasks handed to the returned function
 * start only after every previous task finished (success or failure). Used to
 * keep concurrent CreateProperties runs from racing on compile_commands.json,
 * .clangd and workspace settings. Pure helper, exported for unit tests.
 */
function createSerialQueue() {
    let tail = Promise.resolve();
    return function enqueue(task) {
        const run = tail.then(task);
        // Keep the chain alive when a task rejects. The caller still observes
        // the rejection through the promise returned from enqueue().
        tail = run.then(() => undefined, () => undefined);
        return run;
    };
}
const vscode = require('vscode');
const fs = require('fs');
const pathModule = require('path');
const crypto = require('crypto');
const { parseIncludes, resolveIncludePath } = require('./compileTargetResolver');
const { ensureUtf8Mirror } = require('./utf8Mirror');
const { decodeTextBuffer } = require('./textDecoding');

/**
 * Normalizes paths for clangd (forward slashes).
 * @param {string} p
 */
function normalizePath(p) {
    if (!p) return '';
    return p.replace(/\\/g, '/');
}

/**
 * Expand a minimal, supported subset of VS Code variables in user-provided paths.
 * We intentionally keep this small and predictable.
 *
 * Supported:
 * - ${workspaceFolder}
 * - ${workspaceFolderBasename}
 *
 * @param {string} inputPath
 * @param {string} workspaceFolderPath
 * @returns {string}
 */
function expandWorkspaceVariables(inputPath, workspaceFolderPath) {
    if (typeof inputPath !== 'string') return inputPath;
    const trimmed = inputPath.trim();

    if (!workspaceFolderPath) return trimmed;

    return trimmed
        .replace(/\$\{workspaceFolder\}/gi, workspaceFolderPath)
        .replace(/\$\{workspaceFolderBasename\}/gi, pathModule.basename(workspaceFolderPath));
}

// ============================================================================
// CLANGD KNOWN FALSE-POSITIVE SUPPRESSIONS
// Shared with the CodeActionProvider so it can suggest re-running config.
// ============================================================================
const CLANGD_BASE_SUPPRESSIONS = [
    'pp_file_not_found',
    'err_pp_file_not_found',
    'err_cannot_open_file',
    'unsupported_encoding',
    'unsupported_bom',
    'bad_cxx_cast_generic',
    'lexing_error',
    'character_too_large',
    'pp_invalid_directive',
    'unknown_directive',
    'pp_import_directive_ms',
    'typecheck_incomplete_array_needs_initializer',
    'illegal_decl_array_of_references',
    'typecheck_subscript_not_integer',
    'flexible_array_not_at_end',
    'typecheck_invalid_operands',
    'typecheck_decl_incomplete_type',
    'typecheck_convert_incompatible_pointer',
    'typecheck_invalid_lvalue_addrof',
    'increment_decrement_enum',
    'init_conversion_failed',
    'reference_bind_drops_quals',
    'lvalue_reference_bind_to_temporary',
    'err_lvalue_reference_bind_to_unrelated',
    'ovl_no_conversion_in_cast',
    'ovl_no_viable_conversion_in_cast',
    'ovl_no_viable_function_in_call',
    'ovl_no_viable_function_in_init',
    'ovl_no_viable_member_function_in_call',
    'ovl_diff_return_type',
    'ovl_ambiguous_call',
    'ovl_ambiguous_conversion',
    'ovl_ambiguous_conversion_in_cast',
    'ovl_ambiguous_oper_binary',
    'ovl_ambiguous_oper_unary',
    'ambig_derived_to_base_conv',
    'ovl_deleted_special_init',
    'ovl_no_viable_subscript',
    'error_subscript_overload',
    'missing_default_ctor',
    'ctor_conv_to_void_ptr',
    'member_init_from_this',
    'mem_init_not_member_or_class',
    'uninitialized_member_in_ctor',
    'access_dtor',
    'allocation_of_abstract_type',
    'incomplete_base_class',
    'function_marked_override_not_overriding',
    'undeclared_var_use',
    'undeclared_var_use_suggest',
    'redefinition',
    'param_default_argument_redefinition',
    'bad_parameter_name_template_id',
    'non-pod-varargs',
    'duplicate_case',
    'writable-strings',
    'conditional_ambiguous',
    'err_typecheck_member_reference_suggestion',
    'invalid_non_static_member_use',
    'err_field_incomplete_or_sizeless',
    'new_incomplete_or_sizeless_type',
    'sizeof_alignof_incomplete_or_sizeless_type',
    'err_typecheck_bool_condition',
    'err_typecheck_ambiguous_condition',
    'tautological-constant-out-of-range-compare',
    'unknown_typename',
    'no_template',
    'no_template_suggest',
    'unknown_type_or_class_name_suggest',
    'ref_non_value',
    'expected_lparen_after_type',
    'invalid_token_after_toplevel_declarator',
    'expected_unqualified_id',
    'unexpected_unqualified_id',
    'expected_param_declarator',
    'missing_param',
    'expected_type',
    'typename_requires_specqual',
    'unexpected_typedef',
    'expected_class_name',
    'template_missing_args',
    'member_with_template_arguments',
    'missing_type_specifier',
    'expected_semi_decl_list',
    'member_redeclared',
    'expected_after',
    'extraneous_closing_brace',
    'expected_qualified_after_typename',
    'override_keyword_only_allowed_on_virtual_member_functions',
    'auto_not_allowed',
    'invalid_decl_spec_combination',
    'expected_fn_body',
    'typename_nested_not_found',
    'member_function_call_bad_type',
    'member_call_without_object',
    'typecheck_unary_expr',
    'typecheck_convert_incompatible',
    'typecheck_member_reference_struct_union',
    'typecheck_nonviable_condition',
    'typecheck_call_too_many_args_at_most',
    'typecheck_call_too_many_args_suggest',
    'typecheck_call_too_few_args_at_least',
    'typecheck_call_too_few_args_suggest',
    'base_class_has_flexible_array_member',
    'flexible_array_has_nontrivial_dtor',
    'unknown_typename_suggest',
    'impcast_complex_scalar',
    'ovl_no_viable_oper',
    'ovl_ambiguous_member_call',
    'typecheck_subscript_value',
    'ovl_ambiguous_init',
    'reference_bind_failed',
    'typecheck_call_too_many_args',
    'typecheck_call_too_few_args_at_least_one',
    'excess_initializers',
    'typecheck_expression_not_modifiable_lvalue',
    'incomplete_member_access',
    'incomplete_type',
    'typecheck_incomplete_tag',
    'constructor_return_type',
    'destructor_return_type',
    'pp_including_mainfile_in_preamble',
    'pp_include_too_deep',
    'expected_expression',
    'constructor_redeclared',
    'bound_member_function',
    'static_out_of_line',
    'no_member_suggest',
    'no_member',
    'expected',
    'err_member_reference_needs_call',
    'member_reference_needs_call',
    'expected_arrow_after_this',
    'err_expected_arrow_after_this',
    'extraneous_token_before_semi',
    'expected_semi_after_expr',
    // Alglib / Standard Library false positives (stub mismatches)
    'member_def_does_not_match_ret_type',
    'member_decl_does_not_match',
    'ovl_no_oper',
    // MQL const semantics differ from C++ - const params can be reassigned
    'typecheck_assign_const',
    // Clangd driver error when compile command produces multiple jobs
    'fe_expected_compiler_job',
    // MQL syntax differences can desync clang's C++ parser and cascade into
    // spurious "Function definition is not allowed here" on valid MQL functions
    'function_definition_not_allowed',
    // False positive for MQL struct pack(8) alignment syntax
    'typecheck_decl_incomplete_type'
];

/**
 * Resolve a configured path value against the current workspace folder.
 * - Expands ${workspaceFolder} variables.
 * - If the result is relative, resolves it against workspaceFolderPath.
 * - If the result is absolute, normalizes/removes '..' segments.
 *
 * @param {string} inputPath
 * @param {string} workspaceFolderPath
 * @returns {string}
 */
function resolvePathRelativeToWorkspace(inputPath, workspaceFolderPath) {
    if (typeof inputPath !== 'string') return inputPath;
    const expanded = expandWorkspaceVariables(inputPath, workspaceFolderPath);
    if (!expanded) return expanded;

    if (pathModule.isAbsolute(expanded)) {
        return pathModule.resolve(expanded);
    }

    if (!workspaceFolderPath) return expanded;
    return pathModule.resolve(workspaceFolderPath, expanded);
}

/**
 * Checks if a file extension is a valid MQL source extension.
 * Source extensions are .mq4, .mq5, and .mqh.
 * Compiled extensions (.ex4, .ex5) are NOT source extensions.
 * @param {string} ext - The file extension to check (e.g., '.mq4')
 * @returns {boolean} - True if it's a source extension, false otherwise
 */
function isSourceExtension(ext) {
    if (!ext) return false;
    const normalized = ext.toLowerCase();
    return ['.mq4', '.mq5', '.mqh'].includes(normalized);
}

/**
 * Checks if a file extension should have a direct compile_commands.json entry.
 * Headers rely on clangd fallback or inferred commands and must not be treated
 * as standalone translation units.
 * @param {string} ext - The file extension to check (e.g., '.mq5')
 * @returns {boolean} - True for .mq4/.mq5, false otherwise
 */
function isTranslationUnitExtension(ext) {
    if (!ext) return false;
    const normalized = ext.toLowerCase();
    return normalized === '.mq4' || normalized === '.mq5';
}

/**
 * Recursively walk the #include tree of an entry-point file in DFS post-order
 * (matching MQL's inline concatenation: a header's own includes appear before
 * it) and return, for each header, the list of headers that precede it.
 *
 * @param {string} entryPointPath  Absolute path to the .mq4/.mq5 file
 * @param {string} workspaceRoot   Workspace root directory
 * @param {string} [includeDir]    External MetaEditor Include directory
 * @returns {Promise<Map<string, string[]>>} normalizedHeaderPath → preceding header abs paths
 */
async function buildIncludeChain(entryPointPath, workspaceRoot, includeDir) {
    const flatOrder = [];
    const visited = new Set();
    const entryNorm = pathModule.normalize(entryPointPath).toLowerCase();
    visited.add(entryNorm);

    async function walk(filePath) {
        let content;
        try {
            const buf = await fs.promises.readFile(filePath);
            content = decodeTextBuffer(buf);
        } catch {
            return; // file unreadable — skip
        }
        const includes = parseIncludes(content);
        const fileDir = pathModule.dirname(filePath);

        for (const inc of includes) {
            const candidates = resolveIncludePath(inc, fileDir, workspaceRoot, includeDir);
            if (candidates.length === 0) continue;
            const resolved = candidates[0];
            const norm = pathModule.normalize(resolved).toLowerCase();
            if (visited.has(norm)) continue;
            visited.add(norm);
            // Recurse into the header first (post-order — a header's own
            // includes appear before it, matching MQL's inline concatenation)
            await walk(resolved);
            flatOrder.push(resolved);
        }
    }

    await walk(entryPointPath);

    // Build the result: for each header, preceding = everything before it in flatOrder
    const result = new Map();
    const precedingSoFar = [];
    for (let i = 0; i < flatOrder.length; i++) {
        const norm = normalizePath(flatOrder[i]);
        result.set(norm, [...precedingSoFar]);
        precedingSoFar.push(norm);
    }
    return result;
}

/**
 * Build a compile_commands.json entry for a .mqh header file with
 * -include flags for all preceding sibling headers from its parent TU.
 *
 * @param {string} headerPath         Absolute path to the .mqh file
 * @param {string[]} sharedFlags      Base compiler flags (same as TU entries)
 * @param {string[]} precedingHeaders Abs paths of headers preceding this one
 * @param {string} workspacePath      Workspace root path
 * @param {'mql4'|'mql5'} [mqlVersion='mql5']  MQL version of the parent entry point
 * @returns {{directory: string, arguments: string[], file: string}}
 */
function buildHeaderCompileEntry(headerPath, sharedFlags, precedingHeaders, workspacePath, mqlVersion) {
    const normalizedPath = normalizePath(headerPath);
    const isMql4 = mqlVersion === 'mql4';
    const args = ['clang++'];
    const flags = Array.isArray(sharedFlags) ? sharedFlags : [];

    // Find where the compat header -include flag ends up so we insert
    // sibling -include flags after it
    let compatInserted = false;
    for (const flag of flags) {
        if (!flag) continue;

        // Replace -xc++ with -xc++-header for header files
        if (flag === '-xc++') {
            args.push('-xc++-header');
            continue;
        }

        // Swap MQL version defines to match the parent entry point
        if (isMql4 && flag === '-D__MQL5__') {
            args.push('-D__MQL4__');
            continue;
        }
        if (!isMql4 && flag === '-D__MQL4__') {
            args.push('-D__MQL5__');
            continue;
        }

        args.push(flag);

        // After the compat header -include, insert sibling -include flags
        if (!compatInserted && flag.startsWith('-include')) {
            compatInserted = true;
            for (const h of precedingHeaders) {
                args.push(`-include${normalizePath(h)}`);
            }
        }
    }

    // If no compat header was found (unlikely), append sibling includes at end
    if (!compatInserted) {
        for (const h of precedingHeaders) {
            args.push(`-include${normalizePath(h)}`);
        }
    }

    args.push(isMql4 ? '-D__MQL4_BUILD__' : '-D__MQL5_BUILD__');
    args.push('-c');
    args.push(normalizedPath);

    return {
        directory: normalizePath(workspacePath),
        arguments: args,
        file: normalizedPath
    };
}

const AUTO_FORWARDS_DIR = '.mql-auto-forwards';

const FUNCTION_LIKE_KEYWORDS = new Set([
    'if', 'for', 'while', 'switch', 'return', 'do', 'else', 'catch',
    'sizeof', 'typeof', 'static_cast', 'dynamic_cast', 'const_cast', 'reinterpret_cast',
    'operator', 'new', 'delete'
]);

// MetaTrader-defined event handlers. The terminal calls these directly; users
// never need a forward declaration for them, and emitting one only adds noise
// to the generated auto-forwards header.
const MQL_EVENT_HANDLERS = new Set([
    'OnStart',
    'OnInit', 'OnDeinit',
    'OnTick', 'OnTimer', 'OnTrade', 'OnTradeTransaction',
    'OnBookEvent', 'OnChartEvent',
    'OnCalculate',
    'OnTester', 'OnTesterInit', 'OnTesterPass', 'OnTesterDeinit',
    // Legacy MQL4 names
    'init', 'deinit', 'start'
]);

/**
 * Replace comment and string/char-literal contents with spaces, preserving
 * character positions and newlines. Lets a downstream scanner work on offsets
 * that still line up with the original text for `#line` directives.
 */
function maskCommentsAndStrings(text) {
    const out = new Array(text.length);
    let i = 0;
    while (i < text.length) {
        const c = text[i];
        const n = text[i + 1];
        if (c === '/' && n === '/') {
            while (i < text.length && text[i] !== '\n') {
                out[i] = ' ';
                i++;
            }
        } else if (c === '/' && n === '*') {
            const end = text.indexOf('*/', i + 2);
            const stop = end < 0 ? text.length : end + 2;
            for (let j = i; j < stop; j++) {
                out[j] = text[j] === '\n' ? '\n' : ' ';
            }
            i = stop;
        } else if (c === '"' || c === '\'') {
            const quote = c;
            out[i] = ' ';
            i++;
            while (i < text.length && text[i] !== quote) {
                if (text[i] === '\\' && i + 1 < text.length) {
                    out[i] = ' ';
                    out[i + 1] = text[i + 1] === '\n' ? '\n' : ' ';
                    i += 2;
                } else {
                    out[i] = text[i] === '\n' ? '\n' : ' ';
                    i++;
                }
            }
            if (i < text.length) {
                out[i] = ' ';
                i++;
            }
        } else {
            out[i] = c;
            i++;
        }
    }
    return out.join('');
}

function lineOf(text, pos) {
    let line = 1;
    const limit = Math.min(pos, text.length);
    for (let i = 0; i < limit; i++) {
        if (text[i] === '\n') line++;
    }
    return line;
}

/**
 * Find every top-level (brace-depth 0) function definition in MQL source and
 * return its signature plus the 1-based line where the name token begins.
 * Used to build the auto-forwards header so a child `.mqh` can see functions
 * whose bodies live in the parent `.mq4`/`.mq5`.
 */
function extractTopLevelFunctionDefs(text) {
    const masked = maskCommentsAndStrings(text);
    const out = [];
    let depth = 0;
    let i = 0;
    while (i < masked.length) {
        const c = masked[i];
        if (c === '{') { depth++; i++; continue; }
        if (c === '}') { depth--; i++; continue; }
        if (depth !== 0 || !/[A-Za-z_]/.test(c)) { i++; continue; }

        const idMatch = masked.slice(i).match(/^([A-Za-z_][A-Za-z0-9_]*)/);
        if (!idMatch) { i++; continue; }
        const name = idMatch[1];
        const idEnd = i + name.length;

        let k = idEnd;
        while (k < masked.length && /\s/.test(masked[k])) k++;
        if (masked[k] !== '(') { i = idEnd; continue; }
        if (FUNCTION_LIKE_KEYWORDS.has(name)) { i = idEnd; continue; }
        if (MQL_EVENT_HANDLERS.has(name)) { i = idEnd; continue; }

        // Skip out-of-line class member definitions like `void CFoo::bar() {…}`.
        // The forward decl `void bar();` (with `CFoo::` stripped, or kept verbatim)
        // is invalid outside the class, and clang would error on the auto-forwards
        // include and poison every descendant TU.
        let preCheck = i - 1;
        while (preCheck >= 0 && /\s/.test(masked[preCheck])) preCheck--;
        if (preCheck >= 1 && masked[preCheck] === ':' && masked[preCheck - 1] === ':') {
            i = idEnd;
            continue;
        }

        let pd = 1;
        let j = k + 1;
        while (j < masked.length && pd > 0) {
            if (masked[j] === '(') pd++;
            else if (masked[j] === ')') pd--;
            j++;
        }
        if (pd !== 0) { i = idEnd; continue; }
        const params = masked.slice(k + 1, j - 1);

        let p = j;
        while (p < masked.length && /\s/.test(masked[p])) p++;
        if (masked.startsWith('const', p) && !/[\w]/.test(masked[p + 5] || '')) {
            p += 5;
            while (p < masked.length && /\s/.test(masked[p])) p++;
        }
        if (masked[p] !== '{') { i = j; continue; }

        let m = i - 1;
        while (m >= 0 && /\s/.test(masked[m])) m--;
        const tokensEnd = m + 1;
        while (m >= 0) {
            const cc = masked[m];
            if (cc === ';' || cc === '}' || cc === '{' || cc === '#') break;
            m--;
        }
        const returnTypeRaw = masked.slice(m + 1, tokensEnd).trim();
        if (!returnTypeRaw || /[(),;{}:]/.test(returnTypeRaw)) {
            i = p;
            continue;
        }

        out.push({
            name,
            returnType: returnTypeRaw.replace(/\s+/g, ' '),
            params: params.replace(/\s+/g, ' ').trim(),
            line: lineOf(masked, i)
        });

        // Skip past the function body so we don't recurse into it.
        let bd = 1;
        let q = p + 1;
        while (q < masked.length && bd > 0) {
            if (masked[q] === '{') bd++;
            else if (masked[q] === '}') bd--;
            q++;
        }
        i = q;
        depth = 0;
    }
    return out;
}

/**
 * Storage-class / qualifier words that may precede the type of a file-scope
 * variable. `sinput` is MQL's `static` (the compat header maps it).
 */
const VAR_SPEC_KEYWORDS = new Set([
    'static', 'sinput', 'extern', 'inline', 'const', 'volatile',
    'unsigned', 'signed', 'long', 'short'
]);

/**
 * Built-in MQL types whose file-scope variables get an `extern` forward in the
 * auto-forwards header (plus the standard ENUM_* types, see below). User types
 * (own enums, classes, structs) are deliberately left out: they are declared
 * later in the file or in included headers, and a forward naming a type clang
 * does not know yet would make it reject the declaration (and every one after
 * it in the header).
 */
const VAR_BASE_TYPES = new Set([
    'bool', 'char', 'uchar', 'short', 'ushort', 'int', 'uint', 'long', 'ulong',
    'float', 'double', 'string', 'datetime', 'color'
]);

// Standard MQL enums (ENUM_TIMEFRAMES, ENUM_APPLIED_PRICE, ...) follow the
// ENUM_ prefix and are declared by the compat header, so clang knows them
// before the file starts. A user enum that happens to carry that prefix is not
// known yet; clang then reports one error for the forward and moves on, which
// leaves the variable exactly where it was without a forward.
// The lookahead keeps the type from swallowing a variable name that starts
// with ENUM_ (`int ENUM_STATUS_OK` must stay an int called ENUM_STATUS_OK).
const VAR_STANDARD_ENUM_TYPE = 'ENUM_[A-Z0-9_]+(?!\\w)';

let standardEnumTypesCache = null;

/**
 * The ENUM_* types the compat header declares, read once from the shipped
 * file. Only those may appear in a forward: the header is included before the
 * auto-forwards, so clang already knows them. An own enum that merely carries
 * the prefix is not known yet, and with -fms-compatibility clang even
 * "corrects" a near miss such as ENUM_TIMEFRAME to ENUM_TIMEFRAMES, which
 * then rejects the real definition (Grok review, PR #87). An empty set when
 * the header cannot be read keeps those variables without a forward.
 * @returns {Set<string>}
 */
function loadStandardEnumTypes() {
    if (standardEnumTypesCache) return standardEnumTypesCache;
    const types = new Set();
    try {
        const headerPath = pathModule.join(__dirname, '..', 'files', 'mql_clangd_compat.h');
        const header = fs.readFileSync(headerPath, 'utf8');
        for (const m of header.matchAll(/^\s*enum\s+(ENUM_[A-Z0-9_]+)/gm)) types.add(m[1]);
    } catch {
        // fall through: no ENUM forwards
    }
    standardEnumTypesCache = types;
    return types;
}

/** Names that never introduce a variable, whatever follows them. */
const VAR_NAME_KEYWORDS = new Set([
    ...FUNCTION_LIKE_KEYWORDS,
    'typedef', 'class', 'struct', 'enum', 'union', 'namespace', 'template',
    'using', 'input', 'friend', 'public', 'private', 'protected', 'operator'
]);

const VAR_DECL_RE = new RegExp(
    '^[ \\t]*'
    + `((?:(?:${[...VAR_SPEC_KEYWORDS].join('|')})\\s+)*)`   // 1: specifiers / qualifiers
    + `((?:(?:${[...VAR_BASE_TYPES].join('|')})|${VAR_STANDARD_ENUM_TYPE})\\s*(?:[*&]\\s*)?)+` // 2: base type(s)
    + '([A-Za-z_]\\w*)'                                     // 3: name
    + '\\s*((?:\\[[^\\]\\n]*\\])*)'                          // 4: array dimensions
    + '\\s*([=;,])',                                         // 5: what follows
    'gm'
);
const VAR_NEXT_DECL_RE = /^\s*,?\s*([A-Za-z_]\w*)\s*((?:\[[^\]\n]*\])*)\s*([=;,])/;

/**
 * Blank every brace-enclosed body (function bodies, class/enum bodies, array
 * initializers) and every parenthesized region (parameter lists, initializer
 * expressions) with spaces, so only file-scope declaration text remains.
 * Offsets and line structure are unchanged, so `lineOf` still reports the
 * real line.
 */
function maskBraceBodies(masked) {
    const out = masked.split('');
    let braces = 0;
    let parens = 0;
    for (let i = 0; i < masked.length; i++) {
        const c = masked[i];
        if (c === '{') { braces++; out[i] = ' '; continue; }
        if (c === '}') { if (braces > 0) braces--; out[i] = ' '; continue; }
        if (c === '(') { parens++; out[i] = ' '; continue; }
        if (c === ')') { if (parens > 0) parens--; out[i] = ' '; continue; }
        if ((braces > 0 || parens > 0) && c !== '\n') out[i] = ' ';
    }
    return out.join('');
}

/**
 * Skip an initializer: everything up to the next `,` or `;` that sits outside
 * parentheses (braces are already blanked). Returns the offset of that
 * separator, or -1.
 */
function skipInitializer(masked, from) {
    let paren = 0;
    for (let i = from; i < masked.length; i++) {
        const c = masked[i];
        if (c === '(') paren++;
        else if (c === ')') paren--;
        else if (paren === 0 && (c === ',' || c === ';')) return i;
    }
    return -1;
}

/**
 * Array dimensions we can repeat in a forward: nothing (`[]`) or a plain
 * integer literal. A macro or constant used as a bound is not defined yet at
 * the top of the file where the header is included, so such variables get no
 * forward at all (clang would reject the declaration).
 */
function isPlainDimension(dims) {
    return dims === '' || dims === '[]' || /^\[\d+\]$/.test(dims);
}

/**
 * Find every file-scope variable of a built-in type in MQL source and return
 * `{ name, type, dims, line }` for the auto-forwards header.
 *
 * Why: MQL resolves names across the whole file, so a function may use a
 * global that is defined further down. C++ requires the declaration first;
 * clang then reports an undeclared identifier and drops the surrounding
 * statement, which also kills Go to Definition for the other names in it.
 * An `extern` declaration fixes that; `-fms-compatibility` (always set by the
 * extension) lets it coexist with a later `static` definition.
 *
 * Names declared more than once (for example in `#ifdef __MQL4__ / #else`
 * branches with different types) get no forward: we cannot know which branch
 * is active, and a wrong type would make clang reject the header.
 * @param {string} text
 * @param {Set<string>} [standardEnumTypes]  ENUM_* types clang knows (defaults
 *        to the ones declared by the compat header)
 */
function extractTopLevelVariableDefs(text, standardEnumTypes = loadStandardEnumTypes()) {
    const masked = maskCommentsAndStrings(text);
    const top = maskBraceBodies(masked);
    const out = [];
    let match;
    VAR_DECL_RE.lastIndex = 0;
    while ((match = VAR_DECL_RE.exec(top)) !== null) {
        const specTokens = (match[1] || '').trim().split(/\s+/).filter(Boolean);
        const typeTokens = specTokens.filter(t => t !== 'static' && t !== 'sinput' && t !== 'extern' && t !== 'inline');
        const baseType = match[2].replace(/\s+/g, '');
        const type = `${typeTokens.join(' ')}${typeTokens.length ? ' ' : ''}${baseType}`;
        // An ENUM_* type is only valid in the forward if the compat header
        // declares it; every declarator of this statement shares the type.
        const typeKnown = !/^ENUM_/.test(baseType) || standardEnumTypes.has(baseType.replace(/[*&]+$/, ''));

        let name = match[3];
        let dims = match[4] || '';
        let sep = match[5];
        let cursor = match.index + match[0].length;
        let nameIndex = match.index + match[0].match(/^[ \t]*/)[0].length + match[1].length + match[2].length;

        // A declaration may list several declarators: `int a, b = 1, c[2];`
        for (;;) {
            // A file-scope prototype (`double Helper(double a, double b);`) looks
            // like a variable once the parameter list is blanked. The function
            // forwards already cover it, so that declarator is skipped while the
            // rest of the statement (`int Helper(int x), scale = 1;`) is kept.
            const isPrototype = /^\s*(?:\[[^\]\n]*\])*\s*\(/.test(masked.slice(nameIndex + name.length));
            // Whitespace inside the brackets is dropped: only `[]` and integer
            // literals pass isPlainDimension, so no tokens can merge.
            const cleanDims = dims.replace(/\s+/g, '');
            if (!isPrototype && !VAR_NAME_KEYWORDS.has(name) && isPlainDimension(cleanDims)) {
                // Every eligible declarator counts for the duplicate check below,
                // also one with an unknown ENUM type: `#ifdef` branches may declare
                // the same name with a standard and an own enum type, and the
                // standard one must then not be forwarded either.
                out.push({ name, type, dims: cleanDims, line: lineOf(masked, nameIndex), typeKnown });
            }
            if (sep === '=') {
                const stop = skipInitializer(top, cursor);
                if (stop < 0 || top[stop] === ';') break;
                cursor = stop;
            } else if (sep === ';') {
                break;
            }
            // sep is ',' (possibly at `cursor` itself): read the next declarator.
            const next = VAR_NEXT_DECL_RE.exec(top.slice(cursor));
            if (!next) break;
            nameIndex = cursor + next[0].match(/^\s*,?\s*/)[0].length;
            name = next[1];
            dims = next[2] || '';
            sep = next[3];
            cursor += next[0].length;
        }
    }
    // Drop names declared more than once (conditional compilation with different
    // types): a forward with the wrong type would be rejected by clang. Then
    // drop the declarations whose ENUM type the compat header does not declare.
    const seen = new Map();
    for (const v of out) seen.set(v.name, (seen.get(v.name) || 0) + 1);
    const result = out.filter(v => v.typeKnown && seen.get(v.name) === 1);
    for (const v of result) delete v.typeKnown;
    return result;
}

/**
 * Strip default values from a parameter list at top-level (paren/angle/bracket
 * depth 0). MQL5 errors if a default is repeated at the definition site, so
 * the forward declaration must not carry one.
 */
function stripParamDefaults(params) {
    if (!params) return params;
    const groups = [];
    let depth = 0;
    let start = 0;
    for (let i = 0; i < params.length; i++) {
        const c = params[i];
        if (c === '(' || c === '<' || c === '[') depth++;
        else if (c === ')' || c === '>' || c === ']') depth--;
        else if (c === ',' && depth === 0) {
            groups.push(params.slice(start, i));
            start = i + 1;
        }
    }
    groups.push(params.slice(start));

    return groups
        .map(g => g.trim())
        .filter(Boolean)
        .map(g => {
            let d = 0;
            for (let i = 0; i < g.length; i++) {
                const c = g[i];
                if (c === '(' || c === '<' || c === '[') d++;
                else if (c === ')' || c === '>' || c === ']') d--;
                else if (c === '=' && d === 0) return g.slice(0, i).trim();
            }
            return g;
        })
        .join(', ');
}

/**
 * Stable hash of an entry-point path. Used to disambiguate generated filenames
 * and include-guard macros when two entry points share a basename, or when
 * paths share a long common prefix (workspace root, home dir, …).
 */
function entryPathHash(entryPath) {
    return crypto.createHash('sha1').update(normalizePath(entryPath)).digest('hex');
}

/**
 * Build the auto-forwards header content for an entry-point file.
 * `#line N "<entryPath>"` directives record the real `.mq4`/`.mq5` source
 * location of every forward (the extension follows them when clangd lands on
 * a forward, see autoForwardsRedirect.js).
 * @param {string} entryPath
 * @param {Array<{name: string, returnType: string, params: string, line: number}>} defs  function definitions
 * @param {Array<{name: string, type: string, dims: string, line: number}>} [vars]  file-scope variables of built-in types
 */
function buildAutoForwardsContent(entryPath, defs, vars = []) {
    const forwardPath = normalizePath(entryPath);
    const guard = 'MQL_AUTO_FORWARDS_INCLUDED_' + entryPathHash(entryPath).slice(0, 16).toUpperCase();
    const lines = [];
    lines.push(`#ifndef ${guard}`);
    lines.push(`#define ${guard}`);
    lines.push('// Auto-generated by MQL Clangd. Do not edit — regenerated by "MQL: Create Configuration".');
    lines.push(`// Forward declarations for top-level functions in ${forwardPath}`);
    lines.push('');
    for (const def of defs) {
        const params = stripParamDefaults(def.params);
        lines.push(`#line ${def.line} "${forwardPath}"`);
        lines.push(`${def.returnType} ${def.name}(${params});`);
    }
    for (const v of vars) {
        lines.push(`#line ${v.line} "${forwardPath}"`);
        lines.push(`extern ${v.type} ${v.name}${v.dims};`);
    }
    lines.push('');
    lines.push('#endif');
    lines.push('');
    return lines.join('\n');
}

/**
 * Generate (or refresh) the per-entry-point auto-forwards header.
 * Returns the absolute path of the generated file, or null on failure.
 *
 * The filename embeds a short hash of the entry-point path so that two
 * `.mq5` files sharing a basename (e.g. `Experts/Foo.mq5` and
 * `Indicators/Foo.mq5`) do not overwrite each other's forwards header.
 *
 * Compares against any existing content and skips the write when unchanged.
 * Avoids mtime churn that would otherwise force a clangd reindex on every
 * `MQL: Create Configuration` invocation even when nothing changed.
 *
 * @param {string} entryPath
 * @param {string} workspacePath
 * @param {{ onlyIfExists?: boolean }} [options]  with `onlyIfExists` an entry
 *        point that has no header yet (not part of the configuration) is left
 *        alone and null is returned; used by the on-save refresh
 */
async function generateAutoForwardsHeader(entryPath, workspacePath, options = {}) {
    // Serialized per entry point (also against Create Configuration's runs): two
    // quick saves must not finish out of order and leave stale #line values.
    return serializeAutoForwardsRefresh(entryPath, async () => {
        try {
            const base = pathModule.basename(entryPath, pathModule.extname(entryPath));
            const shortHash = entryPathHash(entryPath).slice(0, 8);
            const dir = pathModule.join(workspacePath, AUTO_FORWARDS_DIR);
            const outPath = pathModule.join(dir, `${base}.${shortHash}.auto.mqh`);

            let existing = null;
            try {
                existing = await fs.promises.readFile(outPath, 'utf8');
            } catch (err) {
                // Only a missing file means "no header yet". Any other read error
                // (a reader holding the file on Windows) must not skip the refresh:
                // the content is then unknown and the header is rewritten.
                if (err.code !== 'ENOENT') existing = undefined;
            }
            if (existing === null && options.onlyIfExists) return null;

            // Read the entry file only now, after any earlier refresh finished.
            const buf = await fs.promises.readFile(entryPath);
            const text = decodeTextBuffer(buf);
            const defs = extractTopLevelFunctionDefs(text);
            const vars = extractTopLevelVariableDefs(text);

            await fs.promises.mkdir(dir, { recursive: true });

            const content = buildAutoForwardsContent(entryPath, defs, vars);

            if (existing !== content) {
                const replaced = await writeHeaderAtomically(outPath, content);
                // A header that could not be created is reported like the old
                // writeFile throw, so no compile_commands.json entry ends up with an
                // -include of a file that does not exist.
                if (!replaced && existing === null) return null;
            }
            return outPath;
        } catch (err) {
            mqlLogger.error(`MQL Tools: Failed to generate auto-forwards for ${entryPath}`, err);
            return null;
        }
    });
}

/**
 * Refreshes in flight per entry point (normalized path), newest last.
 * @type {Map<string, Promise<unknown>>}
 */
const autoForwardsRefreshes = new Map();

/**
 * Run `task` after every refresh already queued for `entryPath` has finished,
 * so the header on disk always comes from the refresh that started last.
 * @param {string} entryPath
 * @param {() => Promise<T>} task
 * @returns {Promise<T>}
 * @template T
 */
function serializeAutoForwardsRefresh(entryPath, task) {
    const key = normalizePath(entryPath).toLowerCase();
    const previous = autoForwardsRefreshes.get(key) || Promise.resolve();
    const current = previous.catch(() => undefined).then(task);
    autoForwardsRefreshes.set(key, current);
    current.finally(() => {
        if (autoForwardsRefreshes.get(key) === current) autoForwardsRefreshes.delete(key);
    });
    return current;
}

/** Rename attempts when the destination is briefly held open (Windows). */
const RENAME_ATTEMPTS = 5;
const RENAME_RETRY_MS = 40;

/**
 * Replace the header without a window in which a reader (clangd watches it)
 * sees a truncated file: write next to it, then rename over it. On Windows the
 * rename fails while another process holds the file open, so it is retried a
 * few times; if it still fails the existing header stays as it is (slightly
 * stale #line values until the next save) rather than exposing a half-written
 * file. Never falls back to writing the destination in place.
 * @param {string} outPath
 * @param {string} content
 * @returns {Promise<boolean>} whether the header was replaced
 */
async function writeHeaderAtomically(outPath, content) {
    const tmpPath = `${outPath}.${process.pid}.${Date.now().toString(36)}.tmp`;
    try {
        await fs.promises.writeFile(tmpPath, content);
        for (let attempt = 1; ; attempt++) {
            try {
                await fs.promises.rename(tmpPath, outPath);
                return true;
            } catch (err) {
                if (attempt >= RENAME_ATTEMPTS) throw err;
                await new Promise(resolve => setTimeout(resolve, RENAME_RETRY_MS));
            }
        }
    } catch (err) {
        await fs.promises.unlink(tmpPath).catch(() => undefined);
        mqlLogger.warn(`MQL Tools: auto-forwards header kept unchanged, could not replace ${outPath}`, err);
        return false;
    }
}

/**
 * For all entry-point files, build include chains and emit compile entries
 * for every .mqh file encountered.  When multiple entry points include the
 * same header, the entry providing the most preceding context wins.
 *
 * @param {string[]} entryPointPaths  Absolute paths of .mq4/.mq5 files
 * @param {string[]} sharedFlags      Base compiler flags
 * @param {string} workspacePath      Workspace root
 * @param {string} [includeDir]       External include directory
 * @returns {Promise<Array<{directory: string, arguments: string[], file: string}>>}
 */
async function buildAllHeaderEntries(entryPointPaths, sharedFlags, workspacePath, includeDir) {
    // Map<normalizedHeaderPath, { precedingHeaders: string[], mqlVersion: string }>
    const bestContext = new Map();

    for (const ep of entryPointPaths) {
        const epVersion = pathModule.extname(ep).toLowerCase() === '.mq4' ? 'mql4' : 'mql5';
        const autoForwardsPath = await generateAutoForwardsHeader(ep, workspacePath);
        const chain = await buildIncludeChain(ep, workspacePath, includeDir);
        for (const [headerNorm, preceding] of chain) {
            // Prepend the auto-forwards header so every descendant `.mqh` sees
            // function declarations defined in its parent `.mq4`/`.mq5`.
            const precedingWithForwards = autoForwardsPath
                ? [normalizePath(autoForwardsPath), ...preceding]
                : preceding;
            const existing = bestContext.get(headerNorm);
            if (!existing || precedingWithForwards.length > existing.precedingHeaders.length) {
                bestContext.set(headerNorm, { precedingHeaders: precedingWithForwards, mqlVersion: epVersion });
            }
        }
    }

    const entries = [];
    for (const [headerNorm, ctx] of bestContext) {
        entries.push(buildHeaderCompileEntry(headerNorm, sharedFlags, ctx.precedingHeaders, workspacePath, ctx.mqlVersion));
    }
    return entries;
}

// --- Include-change detection for auto-regeneration ---

/** @type {Map<string, string>} normalizedPath → JSON fingerprint of #include list */
const includeSnapshotCache = new Map();

/**
 * Quick-scan a file for #include directives and return a fingerprint string.
 * @param {string} filePath  Absolute path
 * @returns {Promise<string>} JSON array of include paths (order-preserved), or '' on error
 */
async function snapshotIncludes(filePath) {
    try {
        const buf = await fs.promises.readFile(filePath);
        const content = decodeTextBuffer(buf);
        return JSON.stringify(parseIncludes(content));
    } catch {
        return '';
    }
}

/**
 * Check whether the #include directives in a file have changed since the
 * last snapshot.  Updates the cache as a side effect.
 * First call for a given file returns false (establishes baseline).
 *
 * @param {string} filePath  Absolute path to the entry-point file
 * @returns {Promise<boolean>} true if includes changed
 */
async function haveIncludesChanged(filePath) {
    const norm = pathModule.normalize(filePath).toLowerCase();
    const current = await snapshotIncludes(filePath);
    const previous = includeSnapshotCache.get(norm);
    includeSnapshotCache.set(norm, current);
    if (previous === undefined) return false; // first check — baseline
    return current !== previous;
}

/**
 * Builds one compile_commands.json entry for a translation unit.
 * Returns null for headers so clangd can fall back to inferred commands.
 * @param {string} filePath
 * @param {string[]} sharedFlags
 * @param {string} workspacePath
 * @returns {{directory: string, arguments: string[], file: string} | null}
 */
function buildCompileCommandEntry(filePath, sharedFlags, workspacePath, precedingHeaders) {
    const normalizedFilePath = normalizePath(filePath);
    const ext = pathModule.extname(normalizedFilePath).toLowerCase();

    if (!isTranslationUnitExtension(ext)) {
        return null;
    }

    const args = ['clang++'];
    const flags = Array.isArray(sharedFlags) ? sharedFlags : [];
    const extraIncludes = Array.isArray(precedingHeaders) ? precedingHeaders : [];

    // Match the compat header `-include` flag specifically (not any `-include`)
    // so an unrelated `-include` added to sharedFlags later cannot accidentally
    // become the insertion anchor.
    const isCompatIncludeFlag = (flag) =>
        typeof flag === 'string' &&
        flag.startsWith('-include') &&
        /mql_clangd_compat\.h$/i.test(normalizePath(flag));

    let compatInserted = false;
    flags.forEach(flag => {
        if (!flag) {
            return;
        }

        if (ext === '.mq4' && flag === '-D__MQL5__') {
            args.push('-D__MQL4__');
            return;
        }

        if (ext === '.mq5' && flag === '-D__MQL4__') {
            args.push('-D__MQL5__');
            return;
        }

        args.push(flag);

        // After the compat header `-include`, inject auto-forwards so the
        // entry-point sees its own function declarations before parsing the
        // body. MQL allows forward use within a TU; C/C++ does not, so calls
        // above the definition site appear as undeclared identifiers without
        // this prefix.
        if (!compatInserted && isCompatIncludeFlag(flag)) {
            compatInserted = true;
            for (const h of extraIncludes) {
                args.push(`-include${normalizePath(h)}`);
            }
        }
    });

    if (!compatInserted) {
        for (const h of extraIncludes) {
            args.push(`-include${normalizePath(h)}`);
        }
    }

    args.push(ext === '.mq4' ? '-D__MQL4_BUILD__' : '-D__MQL5_BUILD__');

    // -c tells the driver to compile only (no linking), producing
    // exactly one compiler job. Some clangd versions fail when this is missing.
    args.push('-c');
    args.push(normalizedFilePath);

    return {
        directory: normalizePath(workspacePath),
        arguments: args,
        file: normalizedFilePath
    };
}

/**
 * Generates the portable switch string for MetaEditor commands.
 * Note: Returns the switch without leading space - callers should handle spacing.
 * @param {boolean} portableMode - Whether portable mode is enabled
 * @returns {string} - Empty string or '/portable'
 */
function generatePortableSwitch(portableMode) {
    return portableMode ? '/portable' : '';
}

/**
 * Generates an include flag for the compiler.
 * Uses normalized forward-slash paths for clangd compatibility.
 * @param {string} includePath - The include path
 * @returns {string} - The include flag (e.g., '-I/path/to/include')
 */
function generateIncludeFlag(includePath) {
    const normalized = normalizePath(includePath);
    return `-I${normalized}`;
}

/**
 * Generates the base compiler flags for clangd.
 * These are pure flags without path-dependent includes.
 * @param {Object} options - Optional configuration
 * @param {string} [options.compatHeaderPath] - Path to compatibility header
 * @param {string} [options.workspacePath] - Workspace path for include
 * @param {string} [options.includePath] - Include directory path
 * @returns {string[]} - Array of base compiler flags
 */
function generateBaseFlags(options = {}) {
    const flags = [
        '-xc++',
        '-std=c++17',
        '-D__MQL__',
        '-D__MQL5__',
        '-fms-extensions',
        '-fms-compatibility',
        '-ferror-limit=0',
        '-Wno-invalid-token-paste',
        '-Wno-unused-value',
        '-Wno-unknown-pragmas',
        '-Wno-writable-strings',
        '-Xclang', '-Wno-invalid-pp-directive',
        '-Wno-unknown-directives',
        '-Wno-language-extension-token'
    ];

    // Add optional path-dependent flags
    if (options.compatHeaderPath) {
        flags.splice(4, 0, `-include${options.compatHeaderPath}`);
    }
    if (options.workspacePath) {
        flags.push(`-I${normalizePath(options.workspacePath)}`);
    }
    if (options.includePath) {
        flags.push(`-I${normalizePath(options.includePath)}`);
    }

    return flags;
}

/**
 * Generates project-specific flags based on MQL version.
 * Transforms base flags for MQL4 projects (replaces __MQL5__ with __MQL4__).
 * @param {'mql4' | 'mql5'} projectType - The project type
 * @param {string[]} baseFlags - The base flags to transform
 * @returns {string[]} - Array of project-specific flags
 */
function generateProjectFlags(projectType, baseFlags) {
    const flags = [...baseFlags];

    if (projectType === 'mql4') {
        // Replace -D__MQL5__ with -D__MQL4__
        const mql5Index = flags.indexOf('-D__MQL5__');
        if (mql5Index !== -1) {
            flags[mql5Index] = '-D__MQL4__';
        }
        // Add MQL4-specific build flag
        flags.push('-D__MQL4_BUILD__');
    } else if (projectType === 'mql5') {
        // Add MQL5-specific build flag
        flags.push('-D__MQL5_BUILD__');
    }

    return flags;
}

/**
 * Detects the MQL version based on folder path and/or file extension.
 * Priority: file extension > folder path.
 * @param {string} folderPath - The folder path to check (optional)
 * @param {string} fileName - The file name to check (optional)
 * @returns {'mql4' | 'mql5' | null} - The detected MQL version or null if not determinable
 */
function detectMqlVersion(folderPath, fileName) {
    // Check file extension first (higher priority)
    if (fileName) {
        const ext = fileName.toLowerCase();
        if (ext.endsWith('.mq4')) {
            return 'mql4';
        }
        if (ext.endsWith('.mq5')) {
            return 'mql5';
        }
    }

    // Check folder path
    if (folderPath) {
        const upperPath = folderPath.toUpperCase();
        if (upperPath.includes('MQL4')) {
            return 'mql4';
        }
        if (upperPath.includes('MQL5')) {
            return 'mql5';
        }
    }

    // Default to mql5 if we have a path but can't determine version
    if (folderPath || fileName) {
        return 'mql5';
    }

    return null;
}

/**
 * Determines the dominant MQL version for a workspace by examining actual file extensions.
 * Counts .mq4 vs .mq5 files and returns the majority version.
 * Ties (equal counts) default to 'mql5'.
 * Falls back to folder-path heuristic if no translation units exist.
 * @param {Array<{fsPath: string}>} fileUris - Array of objects with fsPath property
 * @param {string} workspacePath - The workspace folder path (used as fallback)
 * @param {string} workspaceName - The workspace folder name (used as fallback)
 * @returns {'mql4' | 'mql5'}
 */
function detectWorkspaceMqlVersion(fileUris, workspacePath, workspaceName) {
    let mq4Count = 0;
    let mq5Count = 0;

    for (const uri of fileUris) {
        const ext = pathModule.extname(uri.fsPath).toLowerCase();
        if (ext === '.mq4') mq4Count++;
        else if (ext === '.mq5') mq5Count++;
    }

    if (mq4Count > mq5Count) return 'mql4';
    if (mq5Count > 0) return 'mql5';           // includes tie — mql5 wins
    // mq4Count === 0 && mq5Count === 0 → fall through to path heuristic

    // Fallback to path-based detection when no .mq4/.mq5 files exist
    if (workspaceName && workspaceName.toUpperCase().includes('MQL4')) return 'mql4';
    if (workspacePath && workspacePath.toUpperCase().includes('MQL4')) return 'mql4';
    return 'mql5';
}

/**
 * Merges new flags into existing ones, avoiding duplicates and empty strings.
 * @param {string[]} currentFlags 
 * @param {string[]} newFlags 
 */
function mergeFlags(currentFlags, newFlags) {
    const combined = Array.isArray(currentFlags) ? [...currentFlags] : [];
    const sanitizedNew = newFlags.filter(f => f && typeof f === 'string' && f.trim().length > 0);
    for (const flag of sanitizedNew) {
        if (!combined.includes(flag)) {
            combined.push(flag);
        }
    }
    return combined;
}

/**
 * Safely updates VS Code configuration to avoid errors if settings are not registered.
 * @param {string} section - The configuration section to update
 * @param {any} value - The value to set
 * @param {vscode.ConfigurationTarget} target - The configuration target
 * @param {boolean} [silent=false] - If true, don't log anything on failure
 */
async function safeConfigUpdate(section, value, target, silent = false) {
    const config = vscode.workspace.getConfiguration();
    const info = config.inspect(section);

    // Check if the setting is actually registered by verifying at least one value exists
    // config.inspect() returns an object even for unknown settings, but all values will be undefined
    const isRegistered = info && (
        info.defaultValue !== undefined ||
        info.globalValue !== undefined ||
        info.workspaceValue !== undefined ||
        info.workspaceFolderValue !== undefined ||
        info.defaultLanguageValue !== undefined ||
        info.globalLanguageValue !== undefined ||
        info.workspaceLanguageValue !== undefined ||
        info.workspaceFolderLanguageValue !== undefined
    );

    if (!isRegistered) {
        if (!silent) {
            mqlLogger.info(`MQL Tools: Optional setting "${section}" not available (extension may not be installed)`);
        }
        return;
    }

    try {
        await config.update(section, value, target);
    } catch (e) {
        if (!silent) {
            mqlLogger.error(`MQL Tools: Failed to update "${section}": ${e.message}`);
        }
    }
}

/**
 * Parses an existing .clangd file and extracts diagnostic suppressions.
 * @param {string} clangdFilePath - Path to the .clangd file
 * @returns {Promise<string[]>} - Array of existing suppressions (empty if file doesn't exist or has no suppressions)
 */
async function parseClangdSuppressions(clangdFilePath) {
    try {
        const content = await fs.promises.readFile(clangdFilePath, 'utf8');
        const suppressions = [];
        let inDiagnostics = false;
        let inSuppress = false;

        for (const rawLine of content.split(/\r?\n/)) {
            const line = rawLine.replace(/^\uFEFF/, '');
            const trimmed = line.trim();

            if (!trimmed || trimmed.startsWith('#')) {
                continue;
            }

            // Leaving the top-level Diagnostics block at any other column-0 key.
            if (!/^[ \t]/.test(line)) {
                inSuppress = false;
                inDiagnostics = /^Diagnostics:[ \t]*(?:#.*)?$/.test(trimmed);
                continue;
            }

            if (!inDiagnostics) {
                continue;
            }

            if (/^Suppress:[ \t]*/.test(trimmed)) {
                const inlineVal = trimmed.slice('Suppress:'.length).split('#')[0].trim();
                // Scalar/inline values (such as `Suppress: '*'`) do not open a block list.
                inSuppress = inlineVal === '';
                continue;
            }

            if (inSuppress) {
                if (!trimmed.startsWith('- ')) {
                    // Any non-list line ends the Suppress block list (e.g. ClangTidy:).
                    inSuppress = false;
                    continue;
                }
                const withoutComment = trimmed.substring(2).split('#')[0].trim();
                const cleaned = withoutComment.replace(/^["']/, '').replace(/["']$/, '').trim();
                // Ignore wildcard suppressions written by MinimalMode / SuppressAllDiagnostics
                // so disabling those settings later restores normal suppression lists.
                if (cleaned && cleaned !== '*') {
                    suppressions.push(cleaned);
                }
            }
        }

        return suppressions;
    } catch (err) {
        if (err.code === 'ENOENT') {
            return [];
        }
        mqlLogger.error('MQL Tools: Failed to parse .clangd suppressions', err);
        return [];
    }
}

/**
 * Merges extension-provided suppressions with custom suppressions from file.
 * @param {string[]} newSuppressions - Suppressions provided by the extension
 * @param {string[]} existingSuppressions - Suppressions found in the existing .clangd file
 * @returns {string[]} - Merged suppressions without duplicates
 */
function mergeClangdSuppressions(newSuppressions, existingSuppressions) {
    const newSet = new Set(newSuppressions);
    const merged = [...newSuppressions];

    for (const suppression of existingSuppressions) {
        if (suppression && !newSet.has(suppression)) {
            merged.push(suppression);
            newSet.add(suppression);
        }
    }

    return merged;
}

/**
 * Return true when clangd should suppress all diagnostics (`Suppress: '*'`)
 * while keeping navigation (Go to Definition, Hover, Completion) active.
 * @param {object} configMql - `mql_tools` configuration object
 * @returns {boolean}
 */
function shouldSuppressAllClangdDiagnostics(configMql) {
    if (!configMql) return false;
    if (typeof configMql.get === 'function') {
        return configMql.get('MinimalMode', false) === true ||
            configMql.get('Clangd.SuppressAllDiagnostics', false) === true;
    }
    return Boolean(configMql.MinimalMode || configMql.Clangd?.SuppressAllDiagnostics);
}

/**
 * Build the workspace `.clangd` file content.
 * @param {object} [options]
 * @param {boolean} [options.suppressAll=false] - Suppress all clangd diagnostics via `'*'`
 * @param {string[]} [options.suppressions=CLANGD_BASE_SUPPRESSIONS] - Diagnostic codes to suppress
 * @returns {string}
 */
function buildClangdConfigContent({ suppressAll = false, suppressions = CLANGD_BASE_SUPPRESSIONS } = {}) {
    const suppressBlock = suppressAll
        ? "  Suppress: '*'"
        : `  Suppress:\n${suppressions.map(s => `    - ${s}`).join('\n')}`;

    return `# MQL Clangd Configuration
# Auto-generated by MQL Clangd extension
# This file suppresses false-positive errors from clangd for MQL-specific syntax
#
# ============================================================================
# TO SUPPRESS ADDITIONAL WARNINGS:
# Add warning flags to the Suppress list below. Examples:
#   - -Wparentheses          # "Possible assignment in condition"
#   - -Wunused-variable      # Unused variable warnings
#   - -Wunused-parameter     # Unused parameter warnings
#
# Or use inline pragmas in your code:
#   #pragma clang diagnostic ignored "-Wparentheses"
# ============================================================================

Diagnostics:
${suppressBlock}

  ClangTidy:
    Remove:
      - modernize-*
      - cppcoreguidelines-*
      - readability-identifier-naming
      - bugprone-narrowing-conversions
      - cert-*
      - hicpp-*
      - performance-*
      - google-*
    
Hover:
    ShowAKA: No

CompileFlags:
  Add:
    # Suppress all warnings in .clangd config; targeted -Wno-* flags are already set in baseFlags
    - -Wno-everything

InlayHints:
  Enabled: Yes
  ParameterNames: Yes
  DeducedTypes: Yes
`;
}

/**
 * Main function to generate/update workspace properties for clangd.
 * @param {boolean} [force=false] - If true, force overwrite of existing config files
 */
async function runCreatePropertiesOnce(force = false, folderOverride = null) {
    if (!vscode.workspace.workspaceFolders || vscode.workspace.workspaceFolders.length === 0) {
        return { changed: false };
    }

    // True when any clangd-relevant artifact (compile_commands.json, .clangd)
    // actually changed on disk. Callers use this to decide whether the clangd
    // language server needs a restart to pick up the new inputs.
    let changed = false;

    const config = vscode.workspace.getConfiguration();
    const configMql = vscode.workspace.getConfiguration('mql_tools');

    // Use the folder captured when CreateProperties() was called; only fall
    // back to the live active editor when no override was supplied.
    const editor = folderOverride ? null : vscode.window.activeTextEditor;
    const workspaceFolder = folderOverride
        || ((editor && vscode.workspace.getWorkspaceFolder(editor.document.uri))
            ? vscode.workspace.getWorkspaceFolder(editor.document.uri)
            : vscode.workspace.workspaceFolders[0]);

    const workspacepath = workspaceFolder.uri.fsPath;
    const workspaceName = workspaceFolder.name;
    const incPath = pathModule.join(workspacepath, 'Include');

    // Path to MQL compatibility header for clangd
    const extensionPath = pathModule.join(__dirname, '..');
    const compatHeaderPath = normalizePath(pathModule.join(extensionPath, 'files', 'mql_clangd_compat.h'));

    // Scan for translation units FIRST to determine workspace MQL version
    let targetFiles = [];
    try {
        targetFiles = await vscode.workspace.findFiles(new vscode.RelativePattern(workspaceFolder, '**/*.{mq4,mq5}'));
    } catch (err) {
        mqlLogger.error('MQL Tools: Failed to scan workspace files', err);
    }

    const workspaceVersion = detectWorkspaceMqlVersion(targetFiles, workspacepath, workspaceName);
    const mqlDefine = workspaceVersion === 'mql4' ? '-D__MQL4__' : '-D__MQL5__';

    // Base flags for clangd to improve MQL support.
    const baseFlags = [
        '-xc++',
        '-std=c++17',
        '-D__MQL__',
        mqlDefine,
        `-include${compatHeaderPath}`,
        '-fms-extensions',           // Allow some non-standard C++ (like incomplete arrays)
        '-fms-compatibility',
        '-ferror-limit=0',           // Don't stop at 20 errors
        '-Wno-invalid-token-paste',
        '-Wno-unused-value',
        '-Wno-unknown-pragmas',
        '-Wno-writable-strings',     // Silences string literal to char* warnings
        '-Xclang', '-Wno-invalid-pp-directive', // Force silence #property errors
        '-Wno-unknown-directives',
        '-Wno-language-extension-token',
        `-I${normalizePath(workspacepath)}`,
        `-I${normalizePath(incPath)}`
    ];

    // Resolve both include dirs for per-file correctness in mixed workspaces
    const inc4Dir = resolvePathRelativeToWorkspace(configMql.Metaeditor.Include4Dir, workspacepath);
    const inc5Dir = resolvePathRelativeToWorkspace(configMql.Metaeditor.Include5Dir, workspacepath);

    // Route external include dirs through a UTF-8 mirror so clangd and the
    // include-chain walker see UTF-8 for MetaQuotes' UTF-16 library headers.
    const useUtf8Mirror = configMql.Clangd?.UseUtf8Mirror !== false;

    async function resolveExternalIncRoot(dir) {
        if (!dir || dir.length === 0) return null;
        const sub = pathModule.join(dir, 'Include');
        let resolved;
        if (fs.existsSync(sub)) resolved = sub;
        else if (fs.existsSync(dir)) resolved = dir;
        else return null;
        if (useUtf8Mirror) {
            try {
                return await ensureUtf8Mirror(resolved);
            } catch (err) {
                mqlLogger.warn(`MQL Tools: UTF-8 mirror failed for ${resolved}: ${err && err.message}`);
                return resolved;
            }
        }
        return resolved;
    }

    const [inc4Root, inc5Root] = await Promise.all([
        resolveExternalIncRoot(inc4Dir),
        resolveExternalIncRoot(inc5Dir)
    ]);
    const inc4Flag = inc4Root ? `-I${normalizePath(inc4Root)}` : null;
    const inc5Flag = inc5Root ? `-I${normalizePath(inc5Root)}` : null;
    const primaryIncFlag = workspaceVersion === 'mql4' ? inc4Flag : inc5Flag;

    const arrPath = [...baseFlags];
    if (primaryIncFlag) {
        arrPath.push(primaryIncFlag);
    }

    // Filter stale extension-managed flags before merging.  Pattern-based
    // removal catches old values (e.g. previous Include4Dir paths, old compat
    // header locations) that exact-value checks would miss.
    const currentFlagSet = new Set(arrPath);
    const existingFlags = (config.get('clangd.fallbackFlags') || [])
        .filter(f => {
            if (currentFlagSet.has(f)) return false;          // will be re-added by merge
            if (f === '-D__MQL4__' || f === '-D__MQL5__') return false;
            if (f.startsWith('-include') && f.includes('mql_clangd_compat')) return false;
            return true;
        });
    const mergedFlags = mergeFlags(existingFlags, arrPath);
    await safeConfigUpdate('clangd.fallbackFlags', mergedFlags, vscode.ConfigurationTarget.Workspace);
    // C_Cpp.intelliSenseEngine is optional - silent mode since C++ extension may not be installed.
    // Lowercase 'disabled' matches the current ms-vscode.cpptools enum schema.
    await safeConfigUpdate('C_Cpp.intelliSenseEngine', 'disabled', vscode.ConfigurationTarget.Workspace, true);

    // Resolve external include directory for include-chain resolution.
    // Reuses resolveExternalIncRoot so the chain walker reads the mirror too.
    // NOTE: ensureUtf8Mirror may return the original source directory on error
    // (e.g. if mirroring fails). In that case buildIncludeChain reads files with
    // decodeTextBuffer() which auto-detects UTF-16 LE, so it handles both
    // encodings correctly. The mirror primarily benefits clangd, which reads
    // files as UTF-8 by default.
    const resolvedExternalIncDir = (workspaceVersion === 'mql4' ? inc4Root : inc5Root) || undefined;

    // --- Generate compile_commands.json (reuse targetFiles from version detection scan) ---
    try {
        // 1. Build TU entries with auto-forwards injection so the entry-point
        // can call its own functions before their definitions (MQL allows
        // forward use in a TU; C/C++ does not — without the forward-decl
        // header clangd treats every above-the-line self-call as undeclared).
        const tuEntries = (await Promise.all(targetFiles.map(async (fileUri) => {
            const ext = pathModule.extname(fileUri.fsPath).toLowerCase();
            const autoFwd = await generateAutoForwardsHeader(fileUri.fsPath, workspacepath);
            const extraIncludes = autoFwd ? [autoFwd] : [];
            // Swap external include dir for files mismatching workspace version
            const neededIncFlag = ext === '.mq4' ? inc4Flag : inc5Flag;
            if (neededIncFlag !== primaryIncFlag) {
                const fileFlags = arrPath.filter(f => f !== primaryIncFlag);
                if (neededIncFlag) fileFlags.push(neededIncFlag);
                return buildCompileCommandEntry(fileUri.fsPath, fileFlags, workspacepath, extraIncludes);
            }
            return buildCompileCommandEntry(fileUri.fsPath, arrPath, workspacepath, extraIncludes);
        }))).filter(Boolean);

        // 2. Build header entries with -include injection for preceding siblings
        const headerEntries = await buildAllHeaderEntries(
            targetFiles.map(f => f.fsPath),
            arrPath,
            workspacepath,
            resolvedExternalIncDir
        );

        const compileCommands = [...tuEntries, ...headerEntries];

        if (compileCommands.length > 0) {
            const dbPath = pathModule.join(workspacepath, 'compile_commands.json');
            const dbContent = JSON.stringify(compileCommands, null, 4);
            let existingDb = null;
            try {
                existingDb = await fs.promises.readFile(dbPath, 'utf8');
            } catch {
                existingDb = null;
            }
            // Only write when the content differs. Rewriting an identical
            // database makes clangd reload its compilation database for nothing.
            if (existingDb !== dbContent) {
                await fs.promises.writeFile(dbPath, dbContent, 'utf8');
                changed = true;
            }

            // Cleanup conflicting files
            const legacyFlags = pathModule.join(workspacepath, 'compile_flags.txt');
            if (fs.existsSync(legacyFlags)) {
                await fs.promises.unlink(legacyFlags).catch(() => { });
            }
        }

        // Populate include snapshot cache for change detection
        // Seed entry-point files (.mq4/.mq5) from targetFiles
        for (const fileUri of targetFiles) {
            const snapshot = await snapshotIncludes(fileUri.fsPath);
            const norm = pathModule.normalize(fileUri.fsPath).toLowerCase();
            includeSnapshotCache.set(norm, snapshot);
        }
        // Seed .mqh headers discovered during include-chain building
        for (const entry of headerEntries) {
            const absPath = entry.file; // already absolute, forward-slashed
            const norm = pathModule.normalize(absPath).toLowerCase();
            if (!includeSnapshotCache.has(norm)) {
                const snapshot = await snapshotIncludes(absPath);
                includeSnapshotCache.set(norm, snapshot);
            }
        }
    } catch (err) {
        mqlLogger.error('MQL Tools: Failed to generate compile_commands.json', err);
    }

    const associations = { '*.mqh': 'cpp', '*.mq4': 'cpp', '*.mq5': 'cpp' };
    // NOTE: The former safeConfigUpdate('mql_tools.context', true, ...) write was
    // removed: that setting is not contributed in package.json, nothing reads it,
    // and the update call was a silent no-op behind the isRegistered guard.
    await safeConfigUpdate('files.associations', associations, vscode.ConfigurationTarget.Workspace);

    // --- Generate .clangd file for direct diagnostic suppression ---
    try {
        const clangdConfigPath = pathModule.join(workspacepath, '.clangd');
        const suppressAll = shouldSuppressAllClangdDiagnostics(configMql);
        const preserveSetting = configMql.Clangd?.PreserveSuppressions || 'prompt';
        let shouldPreserve = false;

        if (!force && !suppressAll) {
            if (preserveSetting === 'always') {
                shouldPreserve = true;
            } else if (preserveSetting === 'never') {
                shouldPreserve = false;
            } else {
                const existingFile = fs.existsSync(clangdConfigPath);
                if (existingFile) {
                    const choice = await vscode.window.showWarningMessage(
                        'An existing .clangd file was found. Do you want to preserve your custom diagnostic suppressions?',
                        'Merge Suppressions',
                        'Overwrite',
                        'Configure...'
                    );
                    if (choice === 'Configure...') {
                        await vscode.commands.executeCommand(
                            'workbench.action.openSettings',
                            'mql_tools.Clangd.PreserveSuppressions'
                        );
                        // Don't modify the file when user chooses to configure.
                        // compile_commands.json may already have been rewritten
                        // above, so report that instead of a bare undefined —
                        // regenerateProperties() relies on `changed` to decide
                        // whether clangd needs a restart.
                        return { changed };
                    }
                    shouldPreserve = choice === 'Merge Suppressions';
                }
            }
        }

        let finalSuppressions = CLANGD_BASE_SUPPRESSIONS;
        if (!suppressAll && shouldPreserve && fs.existsSync(clangdConfigPath)) {
            const existingSuppressions = await parseClangdSuppressions(clangdConfigPath);
            finalSuppressions = mergeClangdSuppressions(CLANGD_BASE_SUPPRESSIONS, existingSuppressions);
        }

        const clangdConfig = buildClangdConfigContent({ suppressAll, suppressions: finalSuppressions });
        let existingClangdConfig = null;
        try {
            existingClangdConfig = await fs.promises.readFile(clangdConfigPath, 'utf8');
        } catch {
            existingClangdConfig = null;
        }
        if (existingClangdConfig !== clangdConfig) {
            await fs.promises.writeFile(clangdConfigPath, clangdConfig, 'utf8');
            changed = true;
        }
    } catch (err) {
        mqlLogger.error('MQL Tools: Failed to generate .clangd', err);
    }

    // --- Generate .clang-format file for MQL-friendly formatting ---
    try {
        const clangFormatPath = pathModule.join(workspacepath, '.clang-format');
        const clangFormatMarker = '# MQL Clang-Format Configuration (generated)';
        const clangFormatConfig =
            `# MQL Clang-Format Configuration (generated)
# Auto-generated by MQL Clangd extension
# Prevents clang-format from breaking MQL-specific syntax like #property directives

BasedOnStyle: LLVM
Language: Cpp

# Indentation
IndentWidth: 4
TabWidth: 4
UseTab: Never

# Line length - reasonable for MQL code
ColumnLimit: 0

# Preprocessor formatting - CRITICAL for MQL #property directives
# Setting to None prevents clang-format from adding backslash line continuations
IndentPPDirectives: None

# Keep original line breaks where possible
BreakBeforeBraces: Attach
AllowShortFunctionsOnASingleLine: None
AllowShortIfStatementsOnASingleLine: Never
AllowShortLoopsOnASingleLine: false

# Pointer and reference alignment
PointerAlignment: Left
ReferenceAlignment: Left

# Spacing
SpaceAfterCStyleCast: false
SpaceBeforeParens: ControlStatements
SpacesInParentheses: false

# Include sorting - disabled to preserve MQL include order
SortIncludes: Never
`;

        // Check if file exists and preserve user config
        try {
            await fs.promises.access(clangFormatPath);
            // File exists, read it to check for MQL marker
            const existingConfig = await fs.promises.readFile(clangFormatPath, 'utf8');

            // Only overwrite if the file contains our marker or force flag is set
            if (existingConfig.includes(clangFormatMarker) || force) {
                await fs.promises.writeFile(clangFormatPath, clangFormatConfig, 'utf8');
                mqlLogger.info('MQL Tools: .clang-format file updated');
            } else {
                mqlLogger.info('MQL Tools: Preserving existing user .clang-format configuration');
            }
        } catch (accessErr) {
            // File doesn't exist, create it
            if (accessErr.code === 'ENOENT') {
                await fs.promises.writeFile(clangFormatPath, clangFormatConfig, 'utf8');
                mqlLogger.info('MQL Tools: .clang-format file created');
            } else {
                throw accessErr;
            }
        }
    } catch (err) {
        mqlLogger.error('MQL Tools: Failed to generate .clang-format', err);
    }

    return { changed };
}

/**
 * Secondary helper to update properties during compilation.
 */
function Cpp_prop(incDir) {
    if (!vscode.workspace.workspaceFolders || vscode.workspace.workspaceFolders.length === 0) return;

    const config = vscode.workspace.getConfiguration();
    const editor = vscode.window.activeTextEditor;
    const workspaceFolder = (editor && vscode.workspace.getWorkspaceFolder(editor.document.uri))
        ? vscode.workspace.getWorkspaceFolder(editor.document.uri)
        : vscode.workspace.workspaceFolders[0];

    const workspacepath = workspaceFolder.uri.fsPath;
    const incPath = pathModule.join(workspacepath, 'Include');

    // Allow ${workspaceFolder} and relative paths in settings.
    const resolvedIncDir = resolvePathRelativeToWorkspace(incDir, workspacepath);

    const extensionPath = pathModule.join(__dirname, '..');
    const compatHeaderPath = normalizePath(pathModule.join(extensionPath, 'files', 'mql_clangd_compat.h'));

    const baseFlags = [
        '-xc++',
        '-std=c++17',
        `-include${compatHeaderPath}`,
        '-fms-extensions',
        '-fms-compatibility',
        '-ferror-limit=0',
        '-Wno-unknown-pragmas',
        '-Wno-writable-strings',
        '-Xclang', '-Wno-invalid-pp-directive',
        '-Wno-unknown-directives',
        `-I${normalizePath(workspacepath)}`,
        `-I${normalizePath(incPath)}`
    ];

    // If user already points to an Include folder, don't append Include/Include.
    // Only add an -I flag if we have a non-empty, valid include directory.
    let arrPath = baseFlags;
    if (resolvedIncDir && typeof resolvedIncDir === 'string' && resolvedIncDir.length > 0) {
        const includeCandidate = pathModule.join(resolvedIncDir, 'Include');
        const includeDirForFlags = (fs.existsSync(includeCandidate)) ? includeCandidate : resolvedIncDir;
        const normalizedIncDir = normalizePath(includeDirForFlags);
        if (normalizedIncDir && normalizedIncDir.length > 0) {
            arrPath = [...baseFlags, `-I${normalizedIncDir}`];
        }
    }

    const existingFlags = config.get('clangd.fallbackFlags') || [];
    const mergedFlags = mergeFlags(existingFlags, arrPath);
    safeConfigUpdate('clangd.fallbackFlags', mergedFlags, vscode.ConfigurationTarget.Workspace);
    // C_Cpp.intelliSenseEngine is optional - silent mode since C++ extension may not be installed.
    // Lowercase 'disabled' matches the current ms-vscode.cpptools enum schema.
    safeConfigUpdate('C_Cpp.intelliSenseEngine', 'disabled', vscode.ConfigurationTarget.Workspace, true);
}

// Serialize CreateProperties: the startup migration, the configurations
// command, the .mqh structural watcher and the include-change save handler can
// all trigger a run, and concurrent runs raced on compile_commands.json,
// .clangd and workspace settings. Queued runs execute strictly one after
// another; every caller still gets its own result/rejection.
const enqueueCreateProperties = createSerialQueue();
function CreateProperties(force = false) {
    // Snapshot the target workspace folder NOW, at call time. Runs can wait in
    // the queue behind an earlier run; reading the active editor at dequeue
    // time would regenerate whichever folder happens to be active then
    // instead of the one the caller meant.
    const callerEditor = vscode.window.activeTextEditor;
    const callerFolder = (callerEditor && vscode.workspace.getWorkspaceFolder(callerEditor.document.uri))
        || (vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders[0])
        || null;
    return enqueueCreateProperties(() => runCreatePropertiesOnce(force, callerFolder));
}

module.exports = {
    CreateProperties,
    createSerialQueue,
    Cpp_prop,
    normalizePath,
    expandWorkspaceVariables,
    resolvePathRelativeToWorkspace,
    isSourceExtension,
    isTranslationUnitExtension,
    detectMqlVersion,
    detectWorkspaceMqlVersion,
    generateIncludeFlag,
    generateBaseFlags,
    generateProjectFlags,
    generatePortableSwitch,
    buildCompileCommandEntry,
    buildIncludeChain,
    buildHeaderCompileEntry,
    buildAllHeaderEntries,
    maskCommentsAndStrings,
    extractTopLevelFunctionDefs,
    extractTopLevelVariableDefs,
    stripParamDefaults,
    buildAutoForwardsContent,
    generateAutoForwardsHeader,
    serializeAutoForwardsRefresh,
    AUTO_FORWARDS_DIR,
    haveIncludesChanged,
    includeSnapshotCache,
    parseClangdSuppressions,
    mergeClangdSuppressions,
    shouldSuppressAllClangdDiagnostics,
    buildClangdConfigContent,
    safeConfigUpdate,
    CLANGD_BASE_SUPPRESSIONS
};
