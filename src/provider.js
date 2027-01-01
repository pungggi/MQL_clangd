'use strict';
const vscode = require('vscode');
const pathModule = require('path');
const fs = require('fs');
const lg = require('./language');
const { resolvePathRelativeToWorkspace } = require('./createProperties');
const { getMql5DocLang, loadMql5DocsMap } = require('./help');
const err_codes = require('../data/error-codes.json');
let _obj_items = null;
function getObjItems() {
    if (!_obj_items) _obj_items = require('../data/items.json');
    return _obj_items;
}
const colorW = require('../data/color.json');

/**
 * Build an MQL5 online documentation URL for the given keyword, or return null.
 */
function getMql5DocsUrl(keyword) {
    const docsMap = loadMql5DocsMap();
    const keyLower = keyword.toLowerCase();
    let docPath = docsMap[keyLower];
    if (!docPath) return null;
    if (Array.isArray(docPath)) docPath = docPath[0];
    if (!docPath) return null;
    const lang = getMql5DocLang();
    if (docPath.includes('/')) {
        return `https://www.mql5.com/${lang}/docs/${docPath}`;
    }
    return `https://www.mql5.com/${lang}/docs/${docPath}/${keyLower}`;
}

// Lazy-initialized VS Code-dependent values (must not access vscode at module load time)
let _language = null;
function getLanguage() {
    if (!_language) {
        _language = vscode.env.language;
    }
    return _language;
}

let _miniIconPath = null;
function getMiniIconPath() {
    if (!_miniIconPath) {
        _miniIconPath = vscode.Uri.file(pathModule.join(__dirname, '../', 'images', 'mql_icon_mini.png'));
    }
    return _miniIconPath;
}

// =============================================================================
// DOCUMENT SYMBOL EXTRACTION - For document-aware completion
// =============================================================================

// Cache: uri -> { version, symbols }
const _symbolCache = new Map();

/**
 * Extract symbols (variables, functions, defines, classes, structs) from document
 * @param {vscode.TextDocument} document
 * @returns {{ variables: Array, functions: Array, defines: Array, classes: Array, inputs: Array }}
 */
function extractDocumentSymbols(document) {
    const key = document.uri.toString();
    const cached = _symbolCache.get(key);
    if (cached && cached.version === document.version) {
        return cached.symbols;
    }

    const text = document.getText();
    const symbols = {
        variables: [],
        functions: [],
        defines: [],
        classes: [],
        inputs: []
    };

    // MQL types for matching
    const mqlTypes = 'int|uint|long|ulong|short|ushort|char|uchar|double|float|string|bool|datetime|color|void';

    // Extract input/sinput parameters (highest priority for EA developers)
    const inputRegex = new RegExp(`^\\s*(input|sinput)\\s+(?:${mqlTypes})\\s+([a-zA-Z_][a-zA-Z0-9_]*)`, 'gm');
    let match;
    while ((match = inputRegex.exec(text)) !== null) {
        symbols.inputs.push({
            name: match[2],
            type: match[1],
            line: document.positionAt(match.index).line
        });
    }

    // Extract global/local variables (exclude function parameters and inputs)
    const varRegex = new RegExp(`(?<!input\\s+)(?<!sinput\\s+)\\b(${mqlTypes})\\s+([a-zA-Z_][a-zA-Z0-9_]*)\\s*(?:=|;|,|\\[)`, 'gm');
    while ((match = varRegex.exec(text)) !== null) {
        const varName = match[2];
        // Avoid duplicates and exclude common MQL keywords that look like variables
        if (!symbols.variables.find(v => v.name === varName) &&
            !symbols.inputs.find(i => i.name === varName) &&
            !['true', 'false', 'NULL', 'EMPTY', 'EMPTY_VALUE', 'CLR_NONE'].includes(varName)) {
            symbols.variables.push({
                name: varName,
                type: match[1],
                line: document.positionAt(match.index).line
            });
        }
    }

    // Extract function definitions
    const funcRegex = new RegExp(`^\\s*(?:static\\s+)?(?:virtual\\s+)?(?:${mqlTypes})\\s+([a-zA-Z_][a-zA-Z0-9_]*)\\s*\\([^)]*\\)\\s*(?:\\{|$)`, 'gm');
    while ((match = funcRegex.exec(text)) !== null) {
        const funcName = match[1];
        // Exclude MQL standard event handlers from completion (they're already defined)
        if (!['OnInit', 'OnDeinit', 'OnTick', 'OnTimer', 'OnTrade', 'OnTradeTransaction',
            'OnBookEvent', 'OnChartEvent', 'OnCalculate', 'OnTester', 'OnTesterInit',
            'OnTesterDeinit', 'OnTesterPass', 'OnStart'].includes(funcName)) {
            symbols.functions.push({
                name: funcName,
                line: document.positionAt(match.index).line
            });
        }
    }

    // Extract #define macros
    const defineRegex = /^#define\s+([a-zA-Z_][a-zA-Z0-9_]*)/gm;
    while ((match = defineRegex.exec(text)) !== null) {
        symbols.defines.push({
            name: match[1],
            line: document.positionAt(match.index).line
        });
    }

    // Extract class/struct names
    const classRegex = /^\s*(?:class|struct)\s+([a-zA-Z_][a-zA-Z0-9_]*)/gm;
    while ((match = classRegex.exec(text)) !== null) {
        symbols.classes.push({
            name: match[1],
            line: document.positionAt(match.index).line
        });
    }

    _symbolCache.set(key, { version: document.version, symbols });
    return symbols;
}

/**
 * Clear symbol cache for a specific document
 * @param {string} uri
 */
function clearSymbolCache(uri) {
    _symbolCache.delete(uri);
}



/**
 * Get include directory path based on file extension and workspace
 * @param {vscode.TextDocument} document
 * @returns {string|null}
 */
function getIncludeDir(document) {
    const config = vscode.workspace.getConfiguration('mql_tools');
    const workspaceName = vscode.workspace.name || '';
    const filePath = document.fileName.toUpperCase();

    // Determine if MQL4 or MQL5
    const isMQL4 = workspaceName.toUpperCase().includes('MQL4') ||
        filePath.includes('MQL4') ||
        document.fileName.endsWith('.mq4');

    const rawIncDir = isMQL4 ? config.Metaeditor.Include4Dir : config.Metaeditor.Include5Dir;
    const wsFolder = vscode.workspace.getWorkspaceFolder(document.uri) || (vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders[0]);
    const workspaceFolderPath = wsFolder && wsFolder.uri ? wsFolder.uri.fsPath : '';
    const incDir = resolvePathRelativeToWorkspace(rawIncDir, workspaceFolderPath);

    if (incDir && incDir.length > 0) {
        // Check if incDir already ends with Include or we need to append it
        const includeSubDir = pathModule.join(incDir, 'Include');
        if (fs.existsSync(includeSubDir)) {
            return includeSubDir;
        } else if (fs.existsSync(incDir)) {
            return incDir;
        }
    }

    return null;
}

/**
 * Recursively get .mqh files from a directory
 * @param {string} dir - Directory path
 * @param {string} baseDir - Base directory for relative path calculation
 * @param {number} depth - Current recursion depth
 * @param {number} maxDepth - Maximum recursion depth
 * @returns {Array<{name: string, relativePath: string}>}
 */
// eslint-disable-next-line no-unused-vars
function getMqhFiles(dir, baseDir, depth = 0, maxDepth = 3) {
    const files = [];
    if (depth > maxDepth) return files;

    try {
        const entries = fs.readdirSync(dir, { withFileTypes: true });
        for (const entry of entries) {
            const fullPath = pathModule.join(dir, entry.name);
            if (entry.isDirectory()) {
                files.push(...getMqhFiles(fullPath, baseDir, depth + 1, maxDepth));
            } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.mqh')) {
                const relativePath = pathModule.relative(baseDir, fullPath).replace(/\\/g, '/');
                files.push({
                    name: entry.name,
                    relativePath: relativePath
                });
            }
        }
    } catch (e) {
        // Directory not accessible, ignore
    }

    return files;
}

/**
 * Get entries (folders and .mqh files) for a specific directory level
 * Used for hierarchical include completion
 * @param {string} baseDir - Base include directory
 * @param {string} currentPath - Current path being typed (e.g., "Arrays/" or "")
 * @returns {Array<{name: string, isFolder: boolean, relativePath: string}>}
 */
function getIncludeEntries(baseDir, currentPath = '') {
    const entries = [];
    // Path traversal protection
    if (pathModule.isAbsolute(currentPath) || currentPath.includes('..') || (process.platform !== 'win32' && currentPath.includes('\\'))) {
        return [];
    }
    let resolvedBaseDir, targetDir;
    try {
        resolvedBaseDir = fs.realpathSync(pathModule.resolve(baseDir));
        targetDir = fs.realpathSync(pathModule.resolve(baseDir, currentPath));
        if (!(targetDir.startsWith(resolvedBaseDir + pathModule.sep) || targetDir === resolvedBaseDir)) {
            return [];
        }
    } catch (e) {
        return [];
    }

    try {
        const dirEntries = fs.readdirSync(targetDir, { withFileTypes: true });
        for (const entry of dirEntries) {
            if (entry.isDirectory()) {
                // Add folder with trailing slash
                entries.push({
                    name: entry.name,
                    isFolder: true,
                    relativePath: currentPath + entry.name + '/'
                });
            } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.mqh')) {
                // Add .mqh file
                entries.push({
                    name: entry.name,
                    isFolder: false,
                    relativePath: currentPath + entry.name
                });
            }
        }
    } catch (e) {
        // Directory not accessible, ignore
    }

    // Sort: folders first, then files
    entries.sort((a, b) => {
        if (a.isFolder && !b.isFolder) return -1;
        if (!a.isFolder && b.isFolder) return 1;
        return a.name.localeCompare(b.name);
    });

    return entries;
}


function Hover_log() {
    return {
        provideHover(document, position) {
            const word = document.lineAt(position.line).text;
            // Access obj_hover dynamically from extension module
            const ext = require('./extension');
            const obj_hover = ext.obj_hover || {};

            if (!(word in obj_hover)) return undefined;

            const link = (typeof obj_hover[word].link == 'undefined') ? '' : obj_hover[word].link,
                loclang = getLanguage() === 'zh-tw' ? 'zh-cn' : getLanguage();

            if (loclang in err_codes)
                var local = err_codes[loclang][obj_hover[word].number];

            if (!local && !link)
                return undefined;

            const contents = new vscode.MarkdownString(`${local ? local : `[${lg['hover_log']}](${link})`}`);

            if (local) {
                if (link) {
                    contents.supportHtml = true;
                    contents.appendMarkdown(`<hr>\n\n[${lg['hover_log']}](${link})`);
                }
            }
            return new vscode.Hover(contents);
        }
    };
}

function DefinitionProvider() {
    return {
        provideDefinition(document, position) {
            const word = document.lineAt(position.line).text;
            // Access obj_hover dynamically from extension module
            const ext = require('./extension');
            const obj_hover = ext.obj_hover || {};

            if (!(word in obj_hover)) return undefined;

            const link = (typeof obj_hover[word].link == 'undefined') ? '' : obj_hover[word].link;

            if (!link) return undefined;

            const baseMatch = link.match(/.+(?=#)/g);
            const fileLink = baseMatch ? baseMatch[0] : link;

            let fragment1 = 0;
            let fragment2 = 0;
            if (baseMatch) {
                const fragmentMatch = link.match(/(?<=#)(\d+),(\d+)$/m);
                if (fragmentMatch) {
                    fragment1 = parseInt(fragmentMatch[1], 10);
                    fragment2 = parseInt(fragmentMatch[2], 10);
                }
            }

            const fileUriMatch = fileLink.match(/(?<=file:\/\/\/).+/);
            const uri = fileUriMatch
                ? vscode.Uri.file(fileUriMatch[0].replace(/%20/g, ' '))
                : vscode.Uri.parse(fileLink);

            const pos = new vscode.Position(+fragment1 <= 0 ? 0 : +fragment1 - 1, +fragment2 <= 0 ? 0 : +fragment2 - 1);

            return new vscode.Location(uri, pos);
        }
    };
}

function Hover_MQL() {
    return {
        provideHover(document, position) {
            const loclang = getLanguage() === 'zh-tw' ? 'zh-cn' : getLanguage();
            const range = document.getWordRangeAtPosition(position);
            const word = document.getText(range);

            if (!word) return undefined;

            // =================================================================
            // PRIORITY 1: Check local document symbols first
            // =================================================================
            const docSymbols = extractDocumentSymbols(document);

            // Check if it's a local input parameter
            const inputMatch = docSymbols.inputs.find(i => i.name === word);
            if (inputMatch) {
                const contents = new vscode.MarkdownString();
                contents.appendCodeblock(`${inputMatch.type} ${inputMatch.name}`, 'cpp');
                contents.appendMarkdown(`**Input Parameter** (line ${inputMatch.line + 1})\n\n`);
                contents.appendMarkdown('User-configurable parameter for this EA/Indicator.');
                return new vscode.Hover(contents, range);
            }

            // Check if it's a local #define
            const defineMatch = docSymbols.defines.find(d => d.name === word);
            if (defineMatch) {
                const contents = new vscode.MarkdownString();
                contents.appendCodeblock(`#define ${defineMatch.name}`, 'cpp');
                contents.appendMarkdown(`**Macro** (line ${defineMatch.line + 1})`);
                return new vscode.Hover(contents, range);
            }

            // Check if it's a local function
            const funcMatch = docSymbols.functions.find(f => f.name === word);
            if (funcMatch) {
                const contents = new vscode.MarkdownString();
                contents.appendMarkdown(`**Local Function** (line ${funcMatch.line + 1})`);
                return new vscode.Hover(contents, range);
            }

            // Check if it's a local class/struct
            const classMatch = docSymbols.classes.find(c => c.name === word);
            if (classMatch) {
                const contents = new vscode.MarkdownString();
                contents.appendMarkdown(`**Class/Struct** (line ${classMatch.line + 1})`);
                return new vscode.Hover(contents, range);
            }

            // =================================================================
            // PRIORITY 2: Check MQL library items
            // =================================================================
            if (!(word in getObjItems())) return undefined;

            const item = getObjItems()[word];
            const contents = new vscode.MarkdownString();
            contents.supportHtml = true;

            // Get localized description
            const dl = item.description[loclang] || item.description.en || '';

            // FUNCTIONS (group 2) - Compact documentation (no redundancy)
            if (item.group === 2) {
                const cleanDesc = dl.replace(/^\([^)]+\)\s*/, '').trim();

                if (cleanDesc) {
                    contents.appendMarkdown(`${cleanDesc}\n\n`);
                }

                // Parameters (compact)
                const params = item.parameters[loclang] || item.parameters.en || [];
                if (params.length > 0) {
                    params.forEach(param => {
                        const re = /(.+?(?= {2}))(.+)/;
                        const match = param.match(re);
                        if (match) {
                            const paramName = match[1].trim();
                            const paramDesc = match[2].trim();
                            contents.appendMarkdown(`- \`${paramName}\` ${paramDesc}\n`);
                        } else {
                            // Fallback if strict format not found
                            contents.appendMarkdown(`- ${param}\n`);
                        }
                    });
                }

                const docsUrl = getMql5DocsUrl(word);
                if (docsUrl) {
                    contents.appendMarkdown(`\n\n[MQL Online](${docsUrl})`);
                }

                return new vscode.Hover(contents, range);
            }

            // CONSTANTS/ENUMS (group 15, 6, etc.) - Compact hover
            const example = item.code?.map(m => m.label)[0] || word;
            contents.appendCodeblock(example, 'cpp');

            if (dl) {
                contents.appendMarkdown(dl);
            }

            // Color preview for color constants
            if (item.group === 15 && word in colorW) {
                const clrRGB = colorW[word].split(',');
                const hexColor = rgbaToHex(+clrRGB[0], +clrRGB[1], +clrRGB[2]);
                contents.appendMarkdown(`\n\n<span style="background-color:#${hexColor};padding:2px 20px;">&nbsp;</span> \`#${hexColor}\``);
            }

            const docsUrl = getMql5DocsUrl(word);
            if (docsUrl) {
                contents.appendMarkdown(`\n\n[MQL Online](${docsUrl})`);
            }

            return new vscode.Hover(contents, range);
        }
    };
}

function ItemProvider() {
    return {
        provideCompletionItems(document, position, _token, _context) {
            const loclang = getLanguage() === 'zh-tw' ? 'zh-cn' : getLanguage();
            const line = document.lineAt(position).text;
            const linePrefix = line.substring(0, position.character);
            const range = document.getWordRangeAtPosition(position);
            const prefix = document.getText(range)?.toLowerCase() || '';

            const completionItems = [];

            // =================================================================
            // INCLUDE COMPLETION - Hierarchical navigation (folders first)
            // =================================================================
            const includeMatch = linePrefix.match(/#include\s*[<"]([^>"]*)?$/);
            if (includeMatch) {
                const partialPath = includeMatch[1] || '';
                const incDir = getIncludeDir(document);

                if (incDir) {
                    // Get entries for current directory level
                    const entries = getIncludeEntries(incDir, partialPath);

                    for (const entry of entries) {
                        if (entry.isFolder) {
                            // Folder - show with folder icon, insert just the folder name
                            const item = new vscode.CompletionItem(entry.name, vscode.CompletionItemKind.Folder);
                            item.detail = 'Folder';
                            item.insertText = entry.name + '/';
                            item.sortText = '0' + entry.name; // Folders first
                            item.command = { command: 'editor.action.triggerSuggest', title: 'Re-trigger' };
                            completionItems.push(item);
                        } else {
                            // File - show with file icon
                            const item = new vscode.CompletionItem(entry.name, vscode.CompletionItemKind.File);
                            item.detail = 'Include file';
                            item.insertText = entry.name;
                            item.sortText = '1' + entry.name; // Files after folders
                            completionItems.push(item);
                        }
                    }
                }

                // Also suggest local .mqh files from workspace root (flat, for quick access)
                if (!partialPath) {
                    const workspaceFolders = vscode.workspace.workspaceFolders;
                    if (workspaceFolders) {
                        const wsRoot = workspaceFolders[0].uri.fsPath;
                        const localEntries = getIncludeEntries(wsRoot, '');
                        for (const entry of localEntries.filter(e => !e.isFolder).slice(0, 10)) {
                            const item = new vscode.CompletionItem(entry.name, vscode.CompletionItemKind.File);
                            item.detail = 'Local file';
                            item.insertText = entry.name;
                            item.sortText = '2' + entry.name;
                            if (!completionItems.find(i => i.label === entry.name)) {
                                completionItems.push(item);
                            }
                        }
                    }
                }

                return completionItems;
            }

            // Early return for empty prefix (except for include completion above)
            if (!prefix) return [];

            // =================================================================
            // DOCUMENT SYMBOLS COMPLETION - Variables, functions, defines from current file
            // =================================================================
            const docSymbols = extractDocumentSymbols(document);

            // Input parameters (highest priority for EA developers)
            for (const input of docSymbols.inputs) {
                if (input.name.toLowerCase().startsWith(prefix)) {
                    const item = new vscode.CompletionItem(input.name, vscode.CompletionItemKind.Field);
                    item.detail = `${input.type} (input parameter)`;
                    item.sortText = '00' + input.name; // Highest priority
                    item.documentation = new vscode.MarkdownString(`**Input Parameter**\n\nDeclared at line ${input.line + 1}`);
                    completionItems.push(item);
                }
            }

            // Variables from document
            for (const variable of docSymbols.variables) {
                if (variable.name.toLowerCase().startsWith(prefix)) {
                    const item = new vscode.CompletionItem(variable.name, vscode.CompletionItemKind.Variable);
                    item.detail = `${variable.type} (local)`;
                    item.sortText = '01' + variable.name;
                    item.documentation = new vscode.MarkdownString(`**Variable**\n\nType: \`${variable.type}\`\nLine: ${variable.line + 1}`);
                    completionItems.push(item);
                }
            }

            // Functions from document
            for (const func of docSymbols.functions) {
                if (func.name.toLowerCase().startsWith(prefix)) {
                    const item = new vscode.CompletionItem(func.name, vscode.CompletionItemKind.Function);
                    item.detail = 'function (local)';
                    item.sortText = '02' + func.name;
                    item.insertText = new vscode.SnippetString(func.name + '($0)');
                    item.documentation = new vscode.MarkdownString(`**Local Function**\n\nDefined at line ${func.line + 1}`);
                    completionItems.push(item);
                }
            }

            // #define macros from document
            for (const define of docSymbols.defines) {
                if (define.name.toLowerCase().startsWith(prefix)) {
                    const item = new vscode.CompletionItem(define.name, vscode.CompletionItemKind.Constant);
                    item.detail = '#define (local)';
                    item.sortText = '03' + define.name;
                    item.documentation = new vscode.MarkdownString(`**Macro Definition**\n\nDefined at line ${define.line + 1}`);
                    completionItems.push(item);
                }
            }

            // Classes/Structs from document
            for (const cls of docSymbols.classes) {
                if (cls.name.toLowerCase().startsWith(prefix)) {
                    const item = new vscode.CompletionItem(cls.name, vscode.CompletionItemKind.Class);
                    item.detail = 'class/struct (local)';
                    item.sortText = '04' + cls.name;
                    item.documentation = new vscode.MarkdownString(`**Class/Struct**\n\nDefined at line ${cls.line + 1}`);
                    completionItems.push(item);
                }
            }

            // =================================================================
            // MQL LIBRARY COMPLETION - From getObjItems() (standard MQL functions, constants, etc.)
            // =================================================================
            const docSymbolNames = new Set([
                ...docSymbols.inputs.map(i => i.name),
                ...docSymbols.variables.map(v => v.name),
                ...docSymbols.functions.map(f => f.name),
                ...docSymbols.defines.map(d => d.name),
                ...docSymbols.classes.map(c => c.name)
            ]);

            const mqlItems = Object.values(getObjItems())
                .filter(item => item.label.toLowerCase().startsWith(prefix))
                .filter(item => !docSymbolNames.has(item.label)) // Avoid duplicates with local symbols
                .map(match => {
                    const item = new vscode.CompletionItem(match.label, match.group);
                    item.insertText = new vscode.SnippetString(match.body);
                    item.detail = match.description[loclang] ? match.description[loclang] : match.description.en;
                    item.sortText = '10' + match.label; // Lower priority than local symbols
                    const contents = new vscode.MarkdownString();
                    contents.appendCodeblock(match.code.map(m => m.label)[0]);
                    if (match.group === 15) {
                        if (match.label in colorW) {
                            let clrRGB = colorW[match.label].split(',');
                            contents.appendMarkdown(
                                `<span style="background-color:#${rgbaToHex(+clrRGB[0], +clrRGB[1], +clrRGB[2])};">${Array.from({ length: 55 }, () => '&nbsp;').join('')}</span><br>\n`);
                            contents.supportHtml = true;
                        }
                    }
                    contents.appendMarkdown(`![](${getMiniIconPath()})`);
                    item.documentation = contents;
                    return item;
                });

            completionItems.push(...mqlItems);

            return completionItems;
        }
    };
}

function HelpProvider() {
    return {
        provideSignatureHelp(document, position, _token, context) {
            const loclang = getLanguage() === 'zh-tw' ? 'zh-cn' : getLanguage(),
                line = document.lineAt(position).text.substring(0, position.character);

            if (line.lastIndexOf('//') >= 0)
                return undefined;

            let i = position.character - 1,
                bracketCount = 0;
            while (i >= 0) {
                const char = line.substring(i, i + 1);
                if (char == '(') {
                    if (bracketCount == 0)
                        break;
                }
                else if (char == ')') {
                    bracketCount++;
                }
                i--;
            }

            const nf = line.substring(0, i).match(/(?:\w+)(?=$)/gm);
            if (!nf)
                return undefined;
            const FunctionName = nf[0];
            const objItems = getObjItems();
            const fnItem = objItems[FunctionName];

            if (!fnItem)
                return undefined;
            if (fnItem.group !== 2)
                return undefined;

            const sig = new vscode.SignatureHelp();

            sig.signatures = fnItem.code.map((str) => {
                if (/(?<=\().+(?=\))/.exec(str.label))
                    var jh = /(?<=\().+(?=\))/.exec(str.label)[0].split(',');
                else jh = [str.label];
                const arrParam = jh,
                    paramDescription = fnItem.parameters[loclang] ? fnItem.parameters[loclang] : fnItem.parameters.en,
                    mdSig = new vscode.MarkdownString(`<span style="color:#d19a66;"><i> ${str.description[loclang] ? str.description[loclang] : str.description.en ? str.description.en : ''} </i></span>`);

                mdSig.supportHtml = true;

                const info = new vscode.SignatureInformation(str.label, mdSig);

                info.parameters = arrParam.map((item) => {
                    if (/(?:.*\s)(.+)/g.exec(item))
                        var xc = /(?:.*\s)(.+)/g.exec(item)[1];
                    else xc = item;
                    const npt = xc,
                        reg = /((?:^\w+|^\w+\[\])(?=\s))+(?= {2})(.+)/m,
                        prm = paramDescription.find(name =>
                            (reg.exec(name) !== null ? reg.exec(name)[1] : '') == npt
                        ),
                        des = reg.exec(prm) !== null ? reg.exec(prm)[2] : '',
                        r = /(\[)(.+?)(\])(.*)/,
                        md = new vscode.MarkdownString(
                            `<span style="color:#ffd700e6;">${des.replace(r, '$1')}</span><span style="color:#C678DD;">${des.replace(r, '$2')}</span>` +
                            `<span style="color:#ffd700e6;">${des.replace(r, '$3')}</span><span style="color:#05AD97;">${des.replace(r, '$4')}</span>`);
                    md.supportHtml = true;
                    return (new vscode.ParameterInformation(item, md));
                });
                return (info);
            });

            sig.activeSignature = context.triggerKind === 1 || (context.triggerKind === 2 && context.isRetrigger === false) ? 0 : context.activeSignatureHelp.activeSignature;
            let ui = (line.substring(i + 1).match(/(?:\w+|'\w+')(?:,|\s+,)/g) || []).length,
                pr = fnItem.pr;

            if (pr > 0)
                if (ui > pr - 1)
                    ui = pr - 1;

            sig.activeParameter = ui;

            return sig;
        }
    };
}

function ColorProvider() {
    return {
        provideDocumentColors(document) {
            // High CPU Protection: Skip color parsing for very large files
            if (document.lineCount > 10000) return [];

            const text = document.getText();
            const matches = text.matchAll(/\bC'\d{1,3},\d{1,3},\d{1,3}'|\bC'0x[A-Fa-f0-9]{2},0x[A-Fa-f0-9]{2},0x[A-Fa-f0-9]{2}'|\b0x(?:[A-Fa-f0-9]{2})?(?:[A-Fa-f0-9]{6})\b/g),
                ret = Array.from(matches).map(match => {
                    const colorName = match[0];
                    let clrRGB, hx, lr, lx;

                    hx = colorName.match(/\b0x(?:[A-Fa-f0-9]{2})?(?:[A-Fa-f0-9]{6})\b/);
                    if (hx) {
                        clrRGB = hexToRgbA(hx[0]);
                    }

                    else if (colorName.includes('C\'')) {
                        lr = colorName.match(/(?<=C')\d{1,3},\d{1,3},\d{1,3}(?=')/);
                        if (lr) {
                            clrRGB = lr[0].split(',');
                            clrRGB.push(255);
                        }
                        else {
                            lx = colorName.match(/(?<=C')0x[A-Fa-f0-9]{2},0x[A-Fa-f0-9]{2},0x[A-Fa-f0-9]{2}(?=')/);
                            if (lx) {
                                clrRGB = lx[0].split(',').map(m => parseInt(m));
                                clrRGB.push(255);
                            }
                        }
                    }

                    if (clrRGB) {
                        return (new vscode.ColorInformation(new vscode.Range(
                            document.positionAt(match.index),
                            document.positionAt(match.index + match[0].length)
                        ),
                        new vscode.Color(clrRGB[0] / 255, clrRGB[1] / 255, clrRGB[2] / 255, round(clrRGB[3] / 255))));
                    }
                });

            // Optimized word filtering to avoid expensive re-scanning of the entire document
            const words = text.matchAll(/\w+/g);
            for (const item of words) {
                if (item[0] in colorW) {
                    const rgbCol = colorW[item[0]].split(',');
                    ret.push(new vscode.ColorInformation(new vscode.Range(
                        document.positionAt(item.index),
                        document.positionAt(item.index + item[0].length)
                    ),
                    new vscode.Color(rgbCol[0] / 255, rgbCol[1] / 255, rgbCol[2] / 255, 1)));
                }
            }

            return ret.filter(c => !!c);
        },

        provideColorPresentations(color, context) {
            const colorName = context.document.getText(context.range),
                red = color.red * 255,
                green = color.green * 255,
                blue = color.blue * 255,
                alpha = color.alpha * 255;

            if (colorName.match(/(?<=\b0x)(?:[A-Fa-f0-9]{2})?(?:[A-Fa-f0-9]{6})\b/)) {
                return [new vscode.ColorPresentation(`0x${rgbaToHex(blue, green, red, round(alpha, 0))}`)];
            }
            else if (colorName.includes('C\'')) {
                if (colorName.match(/(?<=C')\d{1,3},\d{1,3},\d{1,3}(?=')/)) {
                    const clrRGB = `${red},${green},${blue}`;

                    for (let arg in colorW) {
                        if (colorW[arg] === clrRGB)
                            return [new vscode.ColorPresentation(arg)];

                    }
                    return [new vscode.ColorPresentation(`C'${clrRGB}'`)];
                }
                else if (colorName.match(/(?<=C')0x[A-Fa-f0-9]{2},0x[A-Fa-f0-9]{2},0x[A-Fa-f0-9]{2}(?=')/)) {
                    return [new vscode.ColorPresentation(`C'${dToHex(red, green, blue)}'`)];
                }
            }
            else if (colorName in colorW) {
                const clrRGB = `${red},${green},${blue}`;

                for (let arg in colorW) {
                    if (colorW[arg] === clrRGB)
                        return [new vscode.ColorPresentation(arg)];

                }
                return [new vscode.ColorPresentation(`C'${clrRGB}'`)];
            }
        }
    };
}

function hexToRgbA(hexColor) {
    return [
        hexColor & 0xFF, (hexColor >> 8) & 0xFF, (hexColor >> 16) & 0xFF, (hexColor >> 24) & 0xFF ? ((hexColor >> 24) & 0xFF) : 255
    ];
}

/**
 * Converts RGBA values to a hex string for MQL.
 * MQL colors are packed as 32-bit integers (ARGB).
 * slice offsets handle different alpha transparency levels:
 * - alpha == 255: slice(2) to drop the leading '1' and 'ff' alpha for a 6-digit hex color.
 * - alpha == 0: slice(3) to drop '100' for a fully transparent hex color.
 * - alpha < 128: slice(1) to drop the '1' added for padding.
 * - alpha >= 128: slice(0) as the value is already 8 hex digits (due to sign bit).
 * @param {number} red 
 * @param {number} green 
 * @param {number} blue 
 * @param {number} alpha 
 */
function rgbaToHex(red, green, blue, alpha = 255) {
    // Pack into 32-bit: Alpha (24-31), Red (16-23), Green (8-15), Blue (0-7)
    const rgb = (alpha << 24) | (red << 16) | (green << 8) | (blue << 0);
    // Use 0x100000000 to ensure positive result and consistent string length for slicing
    return (0x100000000 + rgb).toString(16).slice(alpha == 255 ? 2 : alpha == 0 ? 3 : (alpha < 128 ? 1 : 0));
}

function dToHex(r, g, b) {
    return [r, g, b].map(x => {
        const hex = x.toString(16);
        return hex.length === 1 ? '0x0' + hex : '0x' + hex;
    }).join();
}

function round(num, precision = 2) {
    // Rounding with explicit Number conversion for exponent string to avoid implicit coercion
    return Number(Math.round(Number(String(num) + 'e' + precision)) + 'e' + -precision);
}


// =============================================================================
// DOCUMENT SYMBOL PROVIDER - Outline view, Breadcrumbs, Go to Symbol
// =============================================================================

/**
 * Returns a copy of `text` with comment characters replaced by spaces,
 * preserving all newlines so that character offsets and line numbers remain
 * identical to the original.  This prevents the symbol regexes from matching
 * function-like patterns that appear inside // or block comments.
 */
function stripMQLComments(text) {
    let result = '';
    let i = 0;
    const len = text.length;
    let inLineComment = false;
    let inBlockComment = false;
    let inString = false;

    while (i < len) {
        const ch = text[i];
        if (inLineComment) {
            if (ch === '\n') { inLineComment = false; result += '\n'; }
            else { result += ' '; }
            i++;
        } else if (inBlockComment) {
            if (ch === '*' && i + 1 < len && text[i + 1] === '/') {
                result += '  '; i += 2; inBlockComment = false;
            } else if (ch === '\n') { result += '\n'; i++; }
            else { result += ' '; i++; }
        } else if (inString) {
            if (ch === '\\' && i + 1 < len) { result += ch + text[i + 1]; i += 2; }
            else { if (ch === '"') inString = false; result += ch; i++; }
        } else {
            if (ch === '"') { inString = true; result += ch; i++; }
            else if (ch === '/' && i + 1 < len && text[i + 1] === '/') {
                inLineComment = true; result += '  '; i += 2;
            } else if (ch === '/' && i + 1 < len && text[i + 1] === '*') {
                inBlockComment = true; result += '  '; i += 2;
            } else { result += ch; i++; }
        }
    }
    return result;
}

/**
 * Replace the contents of string and char literals with spaces (quotes and line
 * structure stay intact). Brace and parenthesis scanning then ignores
 * characters such as `{` or `)` that only appear inside literals.
 * Literals never span lines, so an unterminated quote is left untouched.
 */
function maskStringLiterals(text) {
    return text.replace(
        /"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g,
        literal => literal[0] + ' '.repeat(literal.length - 2) + literal[literal.length - 1]
    );
}

/**
 * Offset of the `)` that closes the `(` at `openIndex`, or -1 when unbalanced.
 * Expects literal-masked text so parentheses inside strings are not counted.
 * Lets a parameter list span lines and contain nested parentheses such as
 * `int b = (int)true`.
 */
function findMatchingParen(maskedText, openIndex) {
    let depth = 0;
    for (let i = openIndex; i < maskedText.length; i++) {
        if (maskedText[i] === '(') depth++;
        else if (maskedText[i] === ')' && --depth === 0) return i;
    }
    return -1;
}

/**
 * Words that can precede `identifier(` at the start of a statement without
 * being a return type. The function regex accepts any identifier as return
 * type (enums, classes, structs), so statements like `return Foo(x);` or
 * `else Foo(y);` inside a body must be rejected here.
 */
const NON_RETURN_TYPE_KEYWORDS = new Set([
    'return', 'else', 'new', 'delete', 'case', 'goto', 'typedef', 'throw', 'do',
    'if', 'for', 'while', 'switch', 'sizeof', 'break', 'continue', 'static', 'virtual', 'export'
]);

/**
 * Read the Outline options. Both default to true, so only an explicit `false`
 * turns them off (this also keeps partial test/config mocks working).
 */
function readOutlineOptions() {
    const config = vscode.workspace.getConfiguration('mql_tools');
    return {
        groupEventHandlers: config.get('Outline.GroupEventHandlers') !== false,
        showFunctionParameters: config.get('Outline.ShowFunctionParameters') !== false,
        showFunctionReturnTypes: config.get('Outline.ShowFunctionReturnTypes') !== false,
        sortGroupChildren: config.get('Outline.SortGroupChildren') === true
    };
}

/**
 * The predefined MQL5 event-handler functions. Top-level functions whose name
 * is in this set are collected under an "Event Handlers" Outline group; any
 * other On*-prefixed function (e.g. a user helper like OnboardUser) stays a
 * normal top-level function.
 * https://www.mql5.com/en/docs/event_handlers
 */
const MQL_EVENT_HANDLERS = new Set([
    'OnStart',
    'OnInit',
    'OnDeinit',
    'OnTick',
    'OnCalculate',
    'OnTimer',
    'OnTrade',
    'OnTradeTransaction',
    'OnBookEvent',
    'OnChartEvent',
    'OnTester',
    'OnTesterInit',
    'OnTesterDeinit',
    'OnTesterPass'
]);

/**
 * Wrap a list of sibling symbols in a single collapsible group node.
 * The group's range spans all children (first child start → last child end)
 * so VS Code can map cursor position to the group for breadcrumbs and
 * "reveal in outline". Returns null for an empty list so callers can skip
 * empty categories with a simple .filter(Boolean).
 *
 * @param {string} name                Group label (e.g. "Includes").
 * @param {vscode.DocumentSymbol[]} children  Sibling symbols, in file order.
 * @param {string} [detailOverride]     Detail label; defaults to the child count.
 *                                      Pass an explicit value when the count
 *                                      should reflect something other than the
 *                                      number of direct children (e.g. the total
 *                                      input count for a sectioned Inputs group).
 * @returns {vscode.DocumentSymbol|null}
 */
function buildSymbolGroup(name, children, detailOverride, options = {}) {
    if (!children || children.length === 0) return null;

    let startLine = children[0].range.start.line;
    let endLine = children[0].range.end.line;
    let endChar = children[0].range.end.character;
    for (const child of children) {
        if (child.range.start.line < startLine) startLine = child.range.start.line;
        const eLine = child.range.end.line;
        const eChar = child.range.end.character;
        // VS Code ranges are end-exclusive, so the group end must reach the
        // last child's actual end column — ending at column 0 would drop that
        // line and break breadcrumbs / reveal-in-outline for the final child.
        if (eLine > endLine || (eLine === endLine && eChar > endChar)) {
            endLine = eLine;
            endChar = eChar;
        }
    }

    // VS Code resolves the symbol under the cursor (Follow Cursor, breadcrumbs)
    // by taking the FIRST top-level item whose range contains the position. A
    // group whose children sit far apart (macros anywhere in the file) or
    // inside function bodies would therefore shadow every function between
    // them. Such a "scattered" group keeps only the position of its first
    // child: enough for the Outline to place it, too little to shadow anything.
    // The Event Handlers group is exempt: its children are functions, so the
    // cursor sits INSIDE them and the full span is the point.
    let scattered = false;
    if (!options.functional) {
        const bodyRanges = options.functionRanges || [];
        for (let i = 0; i < children.length && !scattered; i++) {
            const line = children[i].range.start.line;
            if (i > 0 && line - children[i - 1].range.end.line > SCATTERED_GROUP_GAP_LINES) scattered = true;
            if (bodyRanges.some(r => line > r.startLine && line <= r.endLine)) scattered = true;
        }
    }

    const range = scattered
        ? new vscode.Range(startLine, 0, startLine, 0)
        : new vscode.Range(startLine, 0, endLine, endChar);
    const selectionRange = new vscode.Range(startLine, 0, startLine, 0);
    const group = new vscode.DocumentSymbol(
        name,
        detailOverride !== undefined ? detailOverride : String(children.length),
        vscode.SymbolKind.Namespace,
        range,
        selectionRange
    );
    group.children.push(...children);
    group.scattered = scattered;
    group.functional = Boolean(options.functional);
    return group;
}

/**
 * A group whose children sit more than this many lines apart counts as
 * "scattered" (see buildSymbolGroup).
 */
const SCATTERED_GROUP_GAP_LINES = 30;

/**
 * Recursively sort a symbol's children (and their descendants) by name, in
 * place. Backs the optional `mql_tools.Outline.SortGroupChildren` setting.
 * Note: VS Code's own Outline "Sort By" mode takes precedence; this only
 * affects the order under the default "Position" sort.
 */
function sortSymbolTreeByName(symbol) {
    if (!symbol.children || symbol.children.length === 0) return;
    symbol.children.sort((a, b) => a.name.localeCompare(b.name));
    for (const child of symbol.children) sortSymbolTreeByName(child);
}

/**
 * Build the "Inputs" Outline group. When the source uses `input group "..."`
 * section directives, inputs are nested under one sub-node per section
 * (mirroring the MT5 inputs dialog); inputs declared before the first section
 * sit directly under "Inputs". Without any section directive the inputs are a
 * flat list. The group detail always shows the total input count.
 *
 * @param {vscode.DocumentSymbol[]} inputSymbols      Input field symbols, file order.
 * @param {{name:string,line:number}[]} sections      `input group` directives, file order.
 * @returns {vscode.DocumentSymbol|null}
 */
function buildInputsGroup(inputSymbols, sections, functionRanges) {
    if (inputSymbols.length === 0) return null;
    if (!sections || sections.length === 0) {
        return buildSymbolGroup('Inputs', inputSymbols, undefined, { functionRanges });
    }

    const ordered = [...sections].sort((a, b) => a.line - b.line);
    const buckets = ordered.map(s => ({ name: s.name, line: s.line, items: [] }));
    const ungrouped = [];

    for (const sym of inputSymbols) {
        const ln = sym.range.start.line;
        // Assign each input to the most recent preceding section directive.
        let target = null;
        for (const b of buckets) {
            if (b.line < ln) target = b; else break;
        }
        (target ? target.items : ungrouped).push(sym);
    }

    const children = [...ungrouped];
    for (const b of buckets) {
        const node = buildSymbolGroup(b.name, b.items, undefined, { functionRanges });
        if (node) children.push(node); // skip empty sections
    }
    if (children.length === 0) return null;

    return buildSymbolGroup('Inputs', children, String(inputSymbols.length), { functionRanges });
}

/**
 * Provides document symbols for MQL files (Outline view, Breadcrumbs, Go to Symbol)
 * Shows: #property, #include, #define, input/sinput, functions, classes/structs
 */
function MQLDocumentSymbolProvider() {
    return {
        provideDocumentSymbols(document, _token) {
            const symbols = [];
            const text = document.getText();
            const lines = text.split('\n');
            // Work on comment-stripped text so that function-like patterns inside
            // /* */ blocks or // comments don't produce phantom outline entries.
            // Character offsets and line numbers are identical to `text`.
            const strippedText = stripMQLComments(text);
            const strippedLines = strippedText.split('\n');
            // Literal-masked copy for brace/parenthesis scanning (offsets unchanged).
            const codeText = maskStringLiterals(strippedText);
            const codeLines = codeText.split('\n');

            // Track class/struct ranges for nesting functions
            const classRanges = [];

            // =========================================================
            // PREPROCESSOR + INPUTS - Collected into separate arrays so each
            // category can be wrapped in its own collapsible group node below.
            // =========================================================
            const propertySymbols = [];
            const includeSymbols = [];
            const macroSymbols = [];          // #define constants and function-like macros
            const importSymbols = [];
            const inputSymbols = [];
            const inputSections = [];          // `input group "..."` section directives
            const eventSymbols = [];
            const options = readOutlineOptions();

            // #property directives
            // `[ \t]` (not `\s`): a value-less line such as `#property indicator_chart_window`
            // must not consume the newline and swallow the next #property into its value.
            const propertyRegex = /^#property[ \t]+(\w+)[ \t]*(.*)/gm;
            let match;
            while ((match = propertyRegex.exec(strippedText)) !== null) {
                const pos = document.positionAt(match.index);
                const line = document.lineAt(pos.line);
                const propName = match[1];
                const propValue = match[2].trim().replace(/^"(.+)"$/, '$1');

                const symbol = new vscode.DocumentSymbol(
                    `#property ${propName}`,
                    propValue,
                    vscode.SymbolKind.Property,
                    line.range,
                    line.range
                );
                propertySymbols.push(symbol);
            }

            // #include directives
            const includeRegex = /^#include\s*[<"]([^>"]+)[>"]/gm;
            while ((match = includeRegex.exec(strippedText)) !== null) {
                const pos = document.positionAt(match.index);
                const line = document.lineAt(pos.line);
                const includePath = match[1];

                const symbol = new vscode.DocumentSymbol(
                    `#include <${includePath}>`,
                    '',
                    vscode.SymbolKind.Module,
                    line.range,
                    line.range
                );
                includeSymbols.push(symbol);
            }

            // #define macros, both forms share one "Macros" group. A `(` immediately
            // after the name (no space) marks a function-like macro (Function icon).
            // Indentation and `# define` are accepted because the preprocessor allows them.
            const defineRegex = /^[ \t]*#[ \t]*define[ \t]+([a-zA-Z_][a-zA-Z0-9_]*)(\([^)]*\))?(?:[ \t]+(.*))?/gm;
            while ((match = defineRegex.exec(strippedText)) !== null) {
                const pos = document.positionAt(match.index);
                const line = document.lineAt(pos.line);
                const defineName = match[1];
                const macroParams = match[2] || ''; // "(a,b)" for function-like macros
                const defineValue = match[3] ? match[3].trim() : '';

                if (macroParams) {
                    macroSymbols.push(new vscode.DocumentSymbol(
                        `${defineName}${macroParams}`,
                        defineValue,
                        vscode.SymbolKind.Function,
                        line.range,
                        line.range
                    ));
                } else {
                    macroSymbols.push(new vscode.DocumentSymbol(
                        defineName,
                        defineValue,
                        vscode.SymbolKind.Constant,
                        line.range,
                        line.range
                    ));
                }
            }

            // #import directives
            const importRegex = /^#import\s*"([^"]+)"/gm;
            while ((match = importRegex.exec(strippedText)) !== null) {
                const pos = document.positionAt(match.index);
                const line = document.lineAt(pos.line);
                const importPath = match[1];

                const symbol = new vscode.DocumentSymbol(
                    `#import "${importPath}"`,
                    '',
                    vscode.SymbolKind.Module,
                    line.range,
                    line.range
                );
                importSymbols.push(symbol);
            }

            // =========================================================
            // INPUT PARAMETERS - Critical for EA/Indicator configuration
            // =========================================================
            // `input group "..."` section directives — used to nest inputs by
            // section, mirroring the MT5 inputs dialog. The `group` keyword sits
            // where a type would be, so the input-field regex below never
            // matches these lines.
            const inputGroupRegex = /^[ \t]*input[ \t]+group[ \t]+"([^"]*)"/gm;
            while ((match = inputGroupRegex.exec(strippedText)) !== null) {
                const pos = document.positionAt(match.index);
                inputSections.push({ name: match[1] || '(unnamed)', line: pos.line });
            }

            // Any identifier is a valid type (enums, classes), and an optional
            // `(name = "...")` attribute may sit between the keyword and the type.
            // `input group "..."` never matches: a string cannot be a variable name.
            const inputRegex = /^[ \t]*(input|sinput)(?:[ \t]*\((?:[^)"]|"[^"]*")*\))?[ \t]+([a-zA-Z_][a-zA-Z0-9_]*)[ \t]+([a-zA-Z_][a-zA-Z0-9_]*)(?:[ \t]*=[ \t]*([^;\n]+))?/gm;
            while ((match = inputRegex.exec(strippedText)) !== null) {
                const pos = document.positionAt(match.index);
                const line = document.lineAt(pos.line);
                const inputType = match[1]; // input or sinput
                const varType = match[2];
                const varName = match[3];
                const defaultValue = match[4] ? match[4].trim() : '';

                const symbol = new vscode.DocumentSymbol(
                    varName,
                    `${inputType} ${varType}${defaultValue ? ' = ' + defaultValue : ''}`,
                    vscode.SymbolKind.Field,
                    line.range,
                    line.range
                );
                inputSymbols.push(symbol);
            }

            // =========================================================
            // ENUMS
            // =========================================================
            // `[ \t]*` keeps the leading anchor on the `enum` line (so match.index
            // never jumps to a preceding blank line), but the trailing `\s*\{`
            // intentionally allows the opening brace on a following line — the
            // common MQL style (`enum NAME` then `{` on the next line).
            const enumRegex = /^[ \t]*enum[ \t]+([a-zA-Z_][a-zA-Z0-9_]*)\s*\{/gm;
            while ((match = enumRegex.exec(strippedText)) !== null) {
                const pos = document.positionAt(match.index);
                const startLine = pos.line;

                // Find closing brace — `foundOpen` handles the brace being on the
                // enum line OR a later line (brace-count on comment-stripped lines).
                let braceCount = 0;
                let foundOpen = false;
                let endLine = startLine;
                for (let i = startLine; i < strippedLines.length; i++) {
                    const lineText = codeLines[i];
                    for (const char of lineText) {
                        if (char === '{') { braceCount++; foundOpen = true; }
                        else if (char === '}') braceCount--;
                    }
                    if (foundOpen && braceCount === 0) { endLine = i; break; }
                }

                const range = new vscode.Range(startLine, 0, endLine, lines[endLine]?.length || 0);
                const symbol = new vscode.DocumentSymbol(
                    match[1],
                    'enum',
                    vscode.SymbolKind.Enum,
                    range,
                    document.lineAt(startLine).range
                );
                symbols.push(symbol);
            }

            // =========================================================
            // CLASSES AND STRUCTS
            // =========================================================
            const classRegex = /^[ \t]*(class|struct)[ \t]+([a-zA-Z_][a-zA-Z0-9_]*)(?:[ \t]*:[ \t]*(?:public|protected|private)?[ \t]*([a-zA-Z_][a-zA-Z0-9_]*))?[ \t]*\{?/gm;
            while ((match = classRegex.exec(strippedText)) !== null) {
                const pos = document.positionAt(match.index);
                const startLine = pos.line;
                const kind = match[1]; // class or struct
                const name = match[2];
                const baseClass = match[3] || '';

                // Find closing brace for class
                let braceCount = 0;
                let foundOpen = false;
                let endLine = startLine;
                for (let i = startLine; i < strippedLines.length; i++) {
                    const lineText = codeLines[i];
                    for (const char of lineText) {
                        if (char === '{') {
                            braceCount++;
                            foundOpen = true;
                        } else if (char === '}') {
                            braceCount--;
                        }
                    }
                    if (foundOpen && braceCount === 0) {
                        endLine = i;
                        break;
                    }
                }

                const range = new vscode.Range(startLine, 0, endLine, lines[endLine]?.length || 0);
                const symbol = new vscode.DocumentSymbol(
                    name,
                    baseClass ? `extends ${baseClass}` : kind,
                    kind === 'class' ? vscode.SymbolKind.Class : vscode.SymbolKind.Struct,
                    range,
                    document.lineAt(startLine).range
                );

                classRanges.push({ symbol, startLine, endLine });
                symbols.push(symbol);
            }

            // =========================================================
            // FUNCTIONS - Including methods inside classes
            // =========================================================
            // Any identifier is accepted as return type (ENUM_TIMEFRAMES, CFoo*,
            // user structs); statements such as `return Foo(x);` are filtered out via
            // NON_RETURN_TYPE_KEYWORDS. Running on the literal-masked text keeps strings
            // out of the scan, the leading `[ \\t]*` anchors match.index on the signature
            // line, and the parameter list is then read up to the MATCHING parenthesis
            // (multi-line lists and defaults such as `= (int)true` included).
            const funcRegex = /^[ \t]*(?:(?:static|virtual|export)[ \t]+)*([A-Za-z_]\w*)(?:([ \t]*[*&]+)[ \t]*|[ \t]+)([A-Za-z_]\w*)[ \t]*\(/gm;
            // Line ranges of the functions accepted so far. Candidates inside one of
            // these bodies are statements, not signatures (see the check below).
            const functionRanges = [];
            while ((match = funcRegex.exec(codeText)) !== null) {
                if (NON_RETURN_TYPE_KEYWORDS.has(match[1])) continue;
                const openIndex = match.index + match[0].length - 1;
                const closeIndex = findMatchingParen(codeText, openIndex);
                if (closeIndex < 0) continue;
                // Resume after the parameter list so its defaults are never re-scanned.
                funcRegex.lastIndex = closeIndex + 1;

                const pos = document.positionAt(match.index);
                const startLine = pos.line;
                // A statement such as `CFoo local(1);` has the same `Type name(` shape as
                // a signature. Accepted functions precede their bodies, so the enclosing
                // range is already known here; a body line is never a new function.
                if (functionRanges.some(r => startLine > r.startLine && startLine <= r.endLine)) continue;
                const returnType = match[1] + (match[2] ? match[2].replace(/\s+/g, '') : '');
                const funcName = match[3];
                // Collapse internal whitespace (incl. newlines) so a multi-line
                // signature renders as a single tidy detail label.
                const params = strippedText.slice(openIndex + 1, closeIndex).replace(/\s+/g, ' ').trim();

                // Find function body end (brace-count on comment-stripped lines)
                let braceCount = 0;
                let foundOpen = false;
                let endLine = startLine;
                for (let i = startLine; i < strippedLines.length; i++) {
                    const lineText = codeLines[i];
                    for (const char of lineText) {
                        if (char === '{') {
                            braceCount++;
                            foundOpen = true;
                        } else if (char === '}') {
                            braceCount--;
                        }
                    }
                    if (foundOpen && braceCount === 0) {
                        endLine = i;
                        break;
                    }
                    // Forward declaration (no body)
                    if (!foundOpen && lineText.includes(';')) {
                        endLine = i;
                        break;
                    }
                }

                const range = new vscode.Range(startLine, 0, endLine, lines[endLine]?.length || 0);
                functionRanges.push({ startLine, endLine });
                // The detail column is built from two independent switches so the
                // return type can be hidden while parameters stay visible.
                const detail = (options.showFunctionReturnTypes ? returnType : '')
                    + (options.showFunctionParameters ? `(${params})` : '');
                const funcSymbol = new vscode.DocumentSymbol(
                    funcName,
                    detail,
                    vscode.SymbolKind.Function,
                    range,
                    document.lineAt(startLine).range
                );

                // Check if function is inside a class
                const parentClass = classRanges.find(c =>
                    startLine > c.startLine && startLine < c.endLine
                );

                if (parentClass) {
                    // Add as child of class
                    funcSymbol.kind = vscode.SymbolKind.Method;
                    parentClass.symbol.children.push(funcSymbol);
                } else if (options.groupEventHandlers && MQL_EVENT_HANDLERS.has(funcName)) {
                    // Predefined MQL5 event handler → "Event Handlers" group
                    eventSymbols.push(funcSymbol);
                } else {
                    symbols.push(funcSymbol);
                }
            }

            // =========================================================
            // GROUPING - Wrap the flat preprocessor/input categories, plus
            // the predefined MQL5 event handlers, in collapsible group nodes
            // so the Outline reads like a tree. Enums, classes and ordinary
            // (non-handler) functions stay top-level — functions are
            // navigated most, so we avoid an extra expand to reach them.
            // A group is emitted only when it has members; its range spans
            // its children so breadcrumbs and "reveal in outline" work.
            // =========================================================
            const groupOptions = { functionRanges };
            const groups = [
                buildSymbolGroup('Properties', propertySymbols, undefined, groupOptions),
                buildSymbolGroup('Includes', includeSymbols, undefined, groupOptions),
                buildSymbolGroup('Imports', importSymbols, undefined, groupOptions),
                buildSymbolGroup('Macros', macroSymbols, undefined, groupOptions),
                buildInputsGroup(inputSymbols, inputSections, functionRanges),
                buildSymbolGroup('Event Handlers', eventSymbols, undefined, { functional: true })
            ].filter(Boolean);

            // Optional: sort each group's children alphabetically. Effective
            // only under VS Code's default "Position" Outline sort (its own
            // "Sort By" mode otherwise wins).
            if (options.sortGroupChildren) {
                for (const group of groups) sortSymbolTreeByName(group);
            }

            // VS Code resolves the symbol under the cursor (Follow Cursor,
            // breadcrumbs) by taking the FIRST top-level item whose range
            // contains the position. Order: plain symbols, then compact groups
            // (their span is just their cluster), then the function-bearing
            // Event Handlers group, then the scattered groups whose ranges were
            // cut back to their first child. Display order is unaffected: VS
            // Code sorts the Outline by position.
            const byPosition = (a, b) => a.range.start.line - b.range.start.line;
            const scattered = groups.filter(g => g.scattered).sort(byPosition);
            const functional = groups.filter(g => !g.scattered && g.functional).sort(byPosition);
            const compact = groups.filter(g => !g.scattered && !g.functional).sort(byPosition);
            return [...symbols.sort(byPosition), ...compact, ...functional, ...scattered];
        }
    };
}

module.exports = {
    Hover_log,
    DefinitionProvider,
    Hover_MQL,
    ItemProvider,
    HelpProvider,
    ColorProvider,
    MQLDocumentSymbolProvider,
    getObjItems,
    extractDocumentSymbols,
    clearSymbolCache,
    getIncludeDir
};
