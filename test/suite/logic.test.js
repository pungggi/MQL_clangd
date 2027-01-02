const assert = require('assert');
const { execSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Import functions from createProperties
// Import path and workspace resolution utilities from createProperties
const {
    normalizePath,
    expandWorkspaceVariables,
    resolvePathRelativeToWorkspace,
    isSourceExtension,
    isTranslationUnitExtension,
    detectMqlVersion,
    detectWorkspaceMqlVersion
} = require('../../src/createProperties');

// Import compiler flag generators from createProperties
const {
    generateIncludeFlag,
    generateBaseFlags,
    generateProjectFlags,
    generatePortableSwitch
} = require('../../src/createProperties');

// Import build and command entry builders from createProperties
const {
    buildCompileCommandEntry,
    buildIncludeChain,
    buildHeaderCompileEntry,
    buildAllHeaderEntries
} = require('../../src/createProperties');

// Import text processing utilities from createProperties
const {
    maskCommentsAndStrings,
    extractTopLevelFunctionDefs,
    extractTopLevelVariableDefs,
    serializeAutoForwardsRefresh,
    stripParamDefaults
} = require('../../src/createProperties');

// Import auto-forwards and caching utilities from createProperties
const {
    buildAutoForwardsContent,
    generateAutoForwardsHeader,
    AUTO_FORWARDS_DIR,
    haveIncludesChanged,
    includeSnapshotCache,
    parseClangdSuppressions,
    shouldSuppressAllClangdDiagnostics,
    buildClangdConfigContent,
    CLANGD_BASE_SUPPRESSIONS
} = require('../../src/createProperties');

// Import Wine helper functions
const { isWineEnabled, getWineBinary, getWinePrefix, getWineTimeout, validateWinePath, buildWineCmd, buildSpawnOptions, buildBatchContent, fromWineWindowsPath } = require('../../src/wineHelper');

// Import extension helpers
const { inferMqlDataDirFromPath } = require('../../src/extension');

function withPlatform(value, fn) {
    const original = process.platform;
    try {
        Object.defineProperty(process, 'platform', { value });
        return fn();
    } finally {
        Object.defineProperty(process, 'platform', { value: original });
    }
}

function withEnv(key, value, fn) {
    const original = process.env[key];
    try {
        if (value === undefined) {
            delete process.env[key];
        } else {
            process.env[key] = value;
        }
        return fn();
    } finally {
        if (original === undefined) {
            delete process.env[key];
        } else {
            process.env[key] = original;
        }
    }
}

suite('Pure Logic Unit Tests', () => {
    suite('Path Normalization', () => {
        test('should convert backslashes to forward slashes', () => {
            assert.strictEqual(normalizePath('C:\\Users\\Test'), 'C:/Users/Test');
            assert.strictEqual(normalizePath('folder\\subfolder'), 'folder/subfolder');
        });

        test('should handle empty strings', () => {
            assert.strictEqual(normalizePath(''), '');
        });

        test('should handle paths with mixed slashes', () => {
            assert.strictEqual(normalizePath('C:\\Users/Test\\file'), 'C:/Users/Test/file');
        });

        test('should handle already normalized paths', () => {
            assert.strictEqual(normalizePath('C:/Users/Test'), 'C:/Users/Test');
        });

        test('should handle UNC paths', () => {
            assert.strictEqual(normalizePath('\\\\server\\share'), '//server/share');
        });
    });

    suite('Workspace-relative Path Resolution', () => {
        test('should expand ${workspaceFolder} in paths', () => {
            const ws = path.resolve('test-workspace');
            const expanded = expandWorkspaceVariables('${workspaceFolder}/../MetaEditor64.exe', ws);
            assert.strictEqual(expanded, ws + '/../MetaEditor64.exe');
        });

        test('should resolve relative paths against workspace folder', () => {
            const ws = path.resolve('test-workspace');
            const resolved = resolvePathRelativeToWorkspace('../MetaEditor64.exe', ws);
            assert.strictEqual(resolved, path.resolve(ws, '../MetaEditor64.exe'));
        });

        test('should resolve ${workspaceFolder} paths to absolute paths', () => {
            const ws = path.resolve('test-workspace');
            const resolved = resolvePathRelativeToWorkspace('${workspaceFolder}/../MetaEditor64.exe', ws);
            assert.strictEqual(resolved, path.resolve(ws, '../MetaEditor64.exe'));
        });

        test('should preserve absolute paths (normalize with resolve)', () => {
            const ws = path.resolve('test-workspace');
            const abs = path.resolve(ws, 'bin', 'metaeditor64.exe');
            const resolved = resolvePathRelativeToWorkspace(abs, ws);
            assert.strictEqual(resolved, abs);
        });
    });

    suite('MQL Version Detection', () => {
        test('should detect MQL5 from folder path', () => {
            const mql5Path = 'C:/Users/Test/MQL5/Experts';
            assert.strictEqual(detectMqlVersion(mql5Path, null), 'mql5');
        });

        test('should detect MQL4 from folder path', () => {
            const mql4Path = 'C:/Users/Test/MQL4/Experts';
            assert.strictEqual(detectMqlVersion(mql4Path, null), 'mql4');
        });

        test('should detect MQL5 from .mq5 file extension', () => {
            assert.strictEqual(detectMqlVersion(null, 'test.mq5'), 'mql5');
            assert.strictEqual(detectMqlVersion('C:/Some/Path', 'expert.mq5'), 'mql5');
        });

        test('should detect MQL4 from .mq4 file extension', () => {
            assert.strictEqual(detectMqlVersion(null, 'test.mq4'), 'mql4');
            assert.strictEqual(detectMqlVersion('C:/Some/Path', 'expert.mq4'), 'mql4');
        });

        test('should prioritize file extension over folder path', () => {
            // File extension should take priority over folder path
            assert.strictEqual(detectMqlVersion('C:/Users/Test/MQL4/Experts', 'test.mq5'), 'mql5');
            assert.strictEqual(detectMqlVersion('C:/Users/Test/MQL5/Experts', 'test.mq4'), 'mql4');
        });

        test('should be case-insensitive for folder path detection', () => {
            assert.strictEqual(detectMqlVersion('C:/Users/Test/mql5/Experts', null), 'mql5');
            assert.strictEqual(detectMqlVersion('C:/Users/Test/mql4/Experts', null), 'mql4');
            assert.strictEqual(detectMqlVersion('C:/Users/Test/Mql5/Experts', null), 'mql5');
        });

        test('should return null when no path or filename provided', () => {
            assert.strictEqual(detectMqlVersion(null, null), null);
            assert.strictEqual(detectMqlVersion('', ''), null);
        });

        test('should default to mql5 when version cannot be determined from path', () => {
            assert.strictEqual(detectMqlVersion('C:/Users/Test/MyProject', 'test.mqh'), 'mql5');
        });
    });

    suite('Workspace MQL Version Detection', () => {
        function mockUri(fsPath) {
            return { fsPath };
        }

        test('should detect MQL4 workspace from majority of .mq4 files', () => {
            const files = [
                mockUri('C:/Project/Experts/EA1.mq4'),
                mockUri('C:/Project/Experts/EA2.mq4'),
                mockUri('C:/Project/Scripts/Script1.mq5'),
            ];
            assert.strictEqual(detectWorkspaceMqlVersion(files, 'C:/Project', 'MyProject'), 'mql4');
        });

        test('should detect MQL5 workspace from majority of .mq5 files', () => {
            const files = [
                mockUri('C:/Project/Experts/EA1.mq5'),
                mockUri('C:/Project/Experts/EA2.mq5'),
                mockUri('C:/Project/Scripts/Script1.mq4'),
            ];
            assert.strictEqual(detectWorkspaceMqlVersion(files, 'C:/Project', 'MyProject'), 'mql5');
        });

        test('should default to MQL5 when equal counts', () => {
            const files = [
                mockUri('C:/Project/Experts/EA1.mq4'),
                mockUri('C:/Project/Experts/EA2.mq5'),
            ];
            assert.strictEqual(detectWorkspaceMqlVersion(files, 'C:/Project', 'MyProject'), 'mql5');
        });

        test('should fall back to workspace name when no translation units found', () => {
            assert.strictEqual(detectWorkspaceMqlVersion([], 'C:/Project', 'MyMQL4Project'), 'mql4');
            assert.strictEqual(detectWorkspaceMqlVersion([], 'C:/Project', 'MyProject'), 'mql5');
        });

        test('should fall back to workspace path when name is generic', () => {
            assert.strictEqual(detectWorkspaceMqlVersion([], 'C:/MQL4/Project', 'Project'), 'mql4');
        });

        test('should prioritize file content over folder name', () => {
            const files = [
                mockUri('C:/MQL5/Experts/EA1.mq4'),
                mockUri('C:/MQL5/Experts/EA2.mq4'),
            ];
            assert.strictEqual(detectWorkspaceMqlVersion(files, 'C:/MQL5', 'MQL5'), 'mql4');
        });

        test('should handle empty file array with generic path', () => {
            assert.strictEqual(detectWorkspaceMqlVersion([], 'C:/Generic', 'Generic'), 'mql5');
        });

        test('should ignore non-translation-unit extensions in file list', () => {
            const files = [
                mockUri('C:/Project/Include/Helper.mqh'),
                mockUri('C:/Project/Experts/EA1.mq4'),
            ];
            assert.strictEqual(detectWorkspaceMqlVersion(files, 'C:/Project', 'MyProject'), 'mql4');
        });
    });

    suite('Include Path Generation', () => {
        test('should generate correct include flag format', () => {
            const includePath = 'C:/Users/Test/MQL5/Include';
            const flag = generateIncludeFlag(includePath);
            assert.strictEqual(flag, '-IC:/Users/Test/MQL5/Include');
        });

        test('should handle paths with spaces', () => {
            const includePath = 'C:/Users/Test User/MQL5/Include';
            const flag = generateIncludeFlag(includePath);
            assert.strictEqual(flag, '-IC:/Users/Test User/MQL5/Include');
        });

        test('should normalize backslashes to forward slashes', () => {
            const includePath = 'C:\\Users\\Test\\MQL5\\Include';
            const flag = generateIncludeFlag(includePath);
            assert.strictEqual(flag, '-IC:/Users/Test/MQL5/Include');
        });
    });

    suite('Compiler Flags', () => {
        test('should include required base flags', () => {
            const baseFlags = generateBaseFlags();
            assert.ok(baseFlags.includes('-xc++'), 'Base flags should include -xc++');
            assert.ok(baseFlags.includes('-std=c++17'), 'Base flags should include -std=c++17');
            assert.ok(baseFlags.includes('-ferror-limit=0'), 'Base flags should include -ferror-limit=0');
        });

        test('should include MQL5 define for MQL5 projects', () => {
            const baseFlags = generateBaseFlags();
            const mql5Flags = generateProjectFlags('mql5', baseFlags);
            assert.ok(mql5Flags.includes('-D__MQL5__'), 'MQL5 project flags should include -D__MQL5__');
            assert.ok(mql5Flags.includes('-D__MQL5_BUILD__'), 'MQL5 project flags should include -D__MQL5_BUILD__');
        });

        test('should include MQL4 define for MQL4 projects', () => {
            const baseFlags = generateBaseFlags();
            const mql4Flags = generateProjectFlags('mql4', baseFlags);
            assert.ok(mql4Flags.includes('-D__MQL4__'), 'MQL4 project flags should include -D__MQL4__');
            assert.ok(!mql4Flags.includes('-D__MQL5__'), 'MQL4 project flags should not include -D__MQL5__');
            assert.ok(mql4Flags.includes('-D__MQL4_BUILD__'), 'MQL4 project flags should include -D__MQL4_BUILD__');
        });
    });

    suite('File Extension Handling', () => {
        test('should recognize .mq4 files as source', () => {
            assert.ok(isSourceExtension('.mq4'));
        });

        test('should recognize .mq5 files as source', () => {
            assert.ok(isSourceExtension('.mq5'));
        });

        test('should recognize .mqh header files as source', () => {
            assert.ok(isSourceExtension('.mqh'));
        });

        test('should not recognize .ex4 compiled files as source', () => {
            assert.ok(!isSourceExtension('.ex4'));
        });

        test('should not recognize .ex5 compiled files as source', () => {
            assert.ok(!isSourceExtension('.ex5'));
        });

        test('should handle case-insensitive extensions', () => {
            assert.ok(isSourceExtension('.MQ4'));
            assert.ok(isSourceExtension('.MQ5'));
            assert.ok(isSourceExtension('.MQH'));
        });

        test('should return false for null/undefined/empty extensions', () => {
            assert.ok(!isSourceExtension(null));
            assert.ok(!isSourceExtension(undefined));
            assert.ok(!isSourceExtension(''));
        });

        test('should only treat .mq4 and .mq5 as translation units', () => {
            assert.ok(isTranslationUnitExtension('.mq4'));
            assert.ok(isTranslationUnitExtension('.mq5'));
            assert.ok(isTranslationUnitExtension('.MQ4'));
            assert.ok(isTranslationUnitExtension('.MQ5'));
            assert.ok(!isTranslationUnitExtension('.mqh'));
            assert.ok(!isTranslationUnitExtension('.ex5'));
            assert.ok(!isTranslationUnitExtension(null));
            assert.ok(!isTranslationUnitExtension(undefined));
            assert.ok(!isTranslationUnitExtension(''));
        });
    });

    suite('compile_commands entry generation', () => {
        test('should build a compile command entry for .mq5 files', () => {
            const flags = generateBaseFlags({
                workspacePath: 'C:/Workspace',
                includePath: 'C:/Workspace/Include'
            });

            const entry = buildCompileCommandEntry('C:/Workspace/Experts/TestEA.mq5', flags, 'C:/Workspace');

            assert.ok(entry);
            assert.strictEqual(entry.file, 'C:/Workspace/Experts/TestEA.mq5');
            assert.strictEqual(entry.directory, 'C:/Workspace');
            assert.ok(entry.arguments.includes('-D__MQL5__'));
            assert.ok(entry.arguments.includes('-D__MQL5_BUILD__'));
            assert.ok(entry.arguments.includes('-c'));
            assert.strictEqual(entry.arguments[entry.arguments.length - 1], 'C:/Workspace/Experts/TestEA.mq5');
        });

        test('should build a compile command entry for .mq4 files with the correct defines', () => {
            const flags = generateBaseFlags();
            const entry = buildCompileCommandEntry('C:/Workspace/Experts/TestEA.mq4', flags, 'C:/Workspace');

            assert.ok(entry);
            assert.ok(entry.arguments.includes('-D__MQL4__'));
            assert.ok(!entry.arguments.includes('-D__MQL5__'));
            assert.ok(entry.arguments.includes('-D__MQL4_BUILD__'));
        });

        test('should skip .mqh header files so clangd can use fallback or inferred commands', () => {
            const entry = buildCompileCommandEntry('C:/Workspace/Include/Trade.mqh', generateBaseFlags(), 'C:/Workspace');
            assert.strictEqual(entry, null);
        });

        test('should swap -D__MQL4__ to -D__MQL5__ for .mq5 files in MQL4 workspaces', () => {
            // Simulate flags from an MQL4-dominant workspace
            const flags = ['-xc++', '-std=c++17', '-D__MQL__', '-D__MQL4__'];
            const entry = buildCompileCommandEntry('C:/Workspace/Experts/TestEA.mq5', flags, 'C:/Workspace');

            assert.ok(entry);
            assert.ok(entry.arguments.includes('-D__MQL5__'));
            assert.ok(!entry.arguments.includes('-D__MQL4__'));
            assert.ok(entry.arguments.includes('-D__MQL5_BUILD__'));
            assert.ok(!entry.arguments.includes('-D__MQL4_BUILD__'));
        });
    });

    suite('Portable Switch Generation', () => {
        test('should return empty string when portable mode is disabled', () => {
            assert.strictEqual(generatePortableSwitch(false), '');
        });

        test('should return "/portable" when portable mode is enabled', () => {
            assert.strictEqual(generatePortableSwitch(true), '/portable');
        });
    });

    suite('Wine Helper Functions', () => {
        suite('isWineEnabled', () => {
            test('should return false on Windows platform', () => {
                withPlatform('win32', () => {
                    const config = { Wine: { Enabled: true } };
                    assert.strictEqual(isWineEnabled(config), false);
                });
            });

            test('should return false when Wine.Enabled is false', () => {
                withPlatform('darwin', () => {
                    const config = { Wine: { Enabled: false } };
                    assert.strictEqual(isWineEnabled(config), false);
                });
            });

            test('should return true on macOS when Wine.Enabled is true', () => {
                withPlatform('darwin', () => {
                    const config = { Wine: { Enabled: true } };
                    assert.strictEqual(isWineEnabled(config), true);
                });
            });

            test('should return true on Linux when Wine.Enabled is true', () => {
                withPlatform('linux', () => {
                    const config = { Wine: { Enabled: true } };
                    assert.strictEqual(isWineEnabled(config), true);
                });
            });

            test('should return false when Wine config is missing', () => {
                withPlatform('darwin', () => {
                    const config = {};
                    assert.strictEqual(isWineEnabled(config), false);
                });
            });

            test('should return false when Wine.Enabled is undefined', () => {
                withPlatform('darwin', () => {
                    const config = { Wine: {} };
                    assert.strictEqual(isWineEnabled(config), false);
                });
            });
        });

        suite('getWineBinary', () => {
            test('should return configured Wine.Binary value', () => {
                const config = { Wine: { Binary: '/usr/local/bin/wine64' } };
                assert.strictEqual(getWineBinary(config), '/usr/local/bin/wine64');
            });

            test('should return default "wine64" when Wine.Binary is not set', () => {
                const config = { Wine: {} };
                assert.strictEqual(getWineBinary(config), 'wine64');
            });

            test('should return default "wine64" when Wine config is missing', () => {
                const config = {};
                assert.strictEqual(getWineBinary(config), 'wine64');
            });

            test('should handle custom wine binary name', () => {
                const config = { Wine: { Binary: 'wine' } };
                assert.strictEqual(getWineBinary(config), 'wine');
            });

            test('should handle full path to wine binary', () => {
                const config = { Wine: { Binary: '/opt/wine-staging/bin/wine64' } };
                assert.strictEqual(getWineBinary(config), '/opt/wine-staging/bin/wine64');
            });

            test('should handle paths with spaces', () => {
                const config = { Wine: { Binary: '/Applications/My Wine/bin/wine64' } };
                assert.strictEqual(getWineBinary(config), '/Applications/My Wine/bin/wine64');
            });
        });

        suite('getWinePrefix', () => {
            test('should return configured Wine.Prefix value', () => {
                const config = { Wine: { Prefix: '/Users/test/.wine' } };
                assert.strictEqual(getWinePrefix(config), '/Users/test/.wine');
            });

            test('should expand a configured home-relative Wine.Prefix value', () => {
                const config = { Wine: { Prefix: '~/.wine-custom' } };
                assert.strictEqual(getWinePrefix(config), path.join(os.homedir(), '.wine-custom'));
            });

            test('should fall back to WINEPREFIX when Wine.Prefix is not set', () => {
                withEnv('WINEPREFIX', '/tmp/custom-wine-prefix', () => {
                    const config = { Wine: {} };
                    assert.strictEqual(getWinePrefix(config), '/tmp/custom-wine-prefix');
                });
            });

            test('should return the default ~/.wine path when Wine.Prefix and WINEPREFIX are not set', () => {
                withEnv('WINEPREFIX', undefined, () => {
                    const config = {};
                    assert.strictEqual(getWinePrefix(config), path.join(os.homedir(), '.wine'));
                });
            });

            test('should handle CrossOver bottles path', () => {
                const config = { Wine: { Prefix: '/Users/test/Library/Application Support/CrossOver/Bottles/MetaTrader' } };
                assert.strictEqual(getWinePrefix(config), '/Users/test/Library/Application Support/CrossOver/Bottles/MetaTrader');
            });
        });

        suite('getWineTimeout', () => {
            test('should return configured Wine.Timeout value', () => {
                const config = { Wine: { Timeout: 120000 } };
                assert.strictEqual(getWineTimeout(config), 120000);
            });

            test('should return default 60000 when Wine.Timeout is not set', () => {
                const config = { Wine: {} };
                assert.strictEqual(getWineTimeout(config), 60000);
            });

            test('should return default 60000 when Wine config is missing', () => {
                const config = {};
                assert.strictEqual(getWineTimeout(config), 60000);
            });

            test('should return default 60000 for invalid timeout values', () => {
                assert.strictEqual(getWineTimeout({ Wine: { Timeout: 0 } }), 60000);
                assert.strictEqual(getWineTimeout({ Wine: { Timeout: -1 } }), 60000);
                assert.strictEqual(getWineTimeout({ Wine: { Timeout: 'invalid' } }), 60000);
            });
        });

        suite('validateWinePath', () => {
            test('should accept Unix-style paths', () => {
                const result = validateWinePath('/Users/test/path/to/file.exe');
                assert.strictEqual(result.valid, true);
            });

            test('should accept Linux-style paths', () => {
                const result = validateWinePath('/home/user/.wine/drive_c/Program Files/MetaTrader 5/metaeditor64.exe');
                assert.strictEqual(result.valid, true);
            });

            test('should reject Windows-style paths with backslashes', () => {
                const result = validateWinePath('C:\\Program Files\\MetaTrader 5\\metaeditor64.exe');
                assert.strictEqual(result.valid, false);
                assert.ok(result.error.includes('Unix-style paths'));
            });

            test('should reject Windows-style paths with forward slashes', () => {
                const result = validateWinePath('C:/Program Files/MetaTrader 5/metaeditor64.exe');
                assert.strictEqual(result.valid, false);
            });

            test('should reject Windows-style paths with lowercase drive letter', () => {
                const result = validateWinePath('d:\\temp\\file.exe');
                assert.strictEqual(result.valid, false);
            });

            test('should return error for empty path', () => {
                const result = validateWinePath('');
                assert.strictEqual(result.valid, false);
            });

            test('should return error for null path', () => {
                const result = validateWinePath(null);
                assert.strictEqual(result.valid, false);
            });

            test('should return error for undefined path', () => {
                const result = validateWinePath(undefined);
                assert.strictEqual(result.valid, false);
            });
        });

        // Note: toWineWindowsPath is not tested here because it requires actual Wine installation
        // and executes external processes. It should be tested in integration tests or manually.
        // However, the error handling paths are covered by the validateWinePath tests above.

        suite('buildWineCmd', () => {
            test('should route through cmd /c with bat file path', () => {
                const result = buildWineCmd('wine64', 'C:\\Temp\\mql_compile_123.bat');
                assert.strictEqual(result.executable, 'wine64');
                assert.deepStrictEqual(result.args, [
                    'cmd', '/c',
                    'C:\\Temp\\mql_compile_123.bat',
                ]);
            });

            test('should accept different wine binaries', () => {
                const result = buildWineCmd('wine', 'Z:\\tmp\\script.bat');
                assert.strictEqual(result.executable, 'wine');
                assert.deepStrictEqual(result.args, ['cmd', '/c', 'Z:\\tmp\\script.bat']);
            });
        });

        suite('buildBatchContent', () => {
            test('should produce correct batch content with quoted exe and args', () => {
                const content = buildBatchContent('Z:\\MetaTrader\\metaeditor64.exe', [
                    '/compile:"Z:\\MQL5\\test.mq5"',
                    '/log:"Z:\\MQL5\\test.log"',
                ]);
                assert.ok(content.startsWith('@echo off\r\n'));
                assert.ok(content.includes('"Z:\\MetaTrader\\metaeditor64.exe"'));
                assert.ok(content.includes('/compile:"Z:\\MQL5\\test.mq5"'));
                assert.ok(content.includes('/log:"Z:\\MQL5\\test.log"'));
            });

            test('should handle empty args array', () => {
                const content = buildBatchContent('C:\\editor.exe', []);
                assert.ok(content.includes('"C:\\editor.exe"'));
                // Should just have the quoted exe with no trailing args
                const cmdLine = content.split('\r\n')[1];
                assert.strictEqual(cmdLine, '"C:\\editor.exe"');
            });

            test('should handle paths with spaces', () => {
                const content = buildBatchContent('C:\\Program Files\\MetaTrader 5\\metaeditor64.exe', [
                    '/compile:"Z:\\My Projects\\test file.mq5"',
                ]);
                assert.ok(content.includes('"C:\\Program Files\\MetaTrader 5\\metaeditor64.exe"'));
                assert.ok(content.includes('/compile:"Z:\\My Projects\\test file.mq5"'));
            });

            test('should use CRLF line endings for Windows batch files', () => {
                const content = buildBatchContent('C:\\editor.exe', ['/compile:"test"']);
                // Check that \r\n is used (not just \n)
                const parts = content.split('\r\n');
                assert.ok(parts.length >= 3, 'Should have at least 3 parts when split by CRLF');
                assert.strictEqual(parts[0], '@echo off');
            });
        });

        suite('buildSpawnOptions', () => {
            test('should enable windowsVerbatimArguments on win32', () => {
                withPlatform('win32', () => {
                    const opts = buildSpawnOptions();
                    assert.strictEqual(opts.shell, false);
                    assert.strictEqual(opts.windowsVerbatimArguments, true);
                });
            });

            test('should not set windowsVerbatimArguments on non-Windows platforms', () => {
                withPlatform('linux', () => {
                    const opts = buildSpawnOptions();
                    assert.strictEqual(opts.shell, false);
                    assert.ok(!('windowsVerbatimArguments' in opts));
                });
            });

            test('should include env when provided', () => {
                withPlatform('linux', () => {
                    const env = { FOO: 'bar' };
                    const opts = buildSpawnOptions({ env });
                    assert.strictEqual(opts.shell, false);
                    assert.deepStrictEqual(opts.env, env);
                });
            });
        });

        suite('fromWineWindowsPath (Issue #17)', () => {
            const PREFIX = '/home/user/Bottles/Meta-Trader';

            test('should convert C: drive path to Linux path under winePrefix', () => {
                const result = fromWineWindowsPath('C:\\Programs\\MetaTrader5\\MQL5\\Scripts\\foo.mq5', PREFIX);
                assert.strictEqual(result, `${PREFIX}/drive_c/Programs/MetaTrader5/MQL5/Scripts/foo.mq5`);
            });

            test('should convert non-C drives via dosdevices symlinks', () => {
                const result = fromWineWindowsPath('D:\\Some\\Path\\file.mq5', PREFIX);
                assert.strictEqual(result, `${PREFIX}/dosdevices/d:/Some/Path/file.mq5`);
            });

            test('should convert Z: drive via dosdevices/z: for Wine-generated host paths (falls back to dosdevices path when symlink absent)', () => {
                // In a real Wine setup dosdevices/z: → '/', so the result would be
                // '/home/user/project/file.mq5' (the canonical Linux path).
                // In this test environment the symlink does not exist, so fromWineWindowsPath
                // falls back to the old dosdevices path to preserve backwards compatibility.
                const result = fromWineWindowsPath('Z:\\home\\user\\project\\file.mq5', PREFIX);
                assert.strictEqual(result, `${PREFIX}/dosdevices/z:/home/user/project/file.mq5`);
            });

            test('should be case-insensitive for drive letter (uppercase)', () => {
                const result = fromWineWindowsPath('C:\\foo\\bar.mq5', PREFIX);
                assert.strictEqual(result, `${PREFIX}/drive_c/foo/bar.mq5`);
            });

            test('should be case-insensitive for drive letter (lowercase)', () => {
                const result = fromWineWindowsPath('c:\\foo\\bar.mq5', PREFIX);
                assert.strictEqual(result, `${PREFIX}/drive_c/foo/bar.mq5`);
            });

            test('should handle a leading slash before drive letter (pathToFileURL artefact)', () => {
                // url.pathToFileURL on some platforms may produce "/C:\..." style strings
                const result = fromWineWindowsPath('/C:\\Programs\\MT5\\file.mq5', PREFIX);
                assert.strictEqual(result, `${PREFIX}/drive_c/Programs/MT5/file.mq5`);
            });

            test('should handle path with position suffix (e.g. "(10,5)")', () => {
                // link_res in replaceLog includes the line/col position suffix
                const result = fromWineWindowsPath('C:\\MQL5\\Scripts\\foo.mq5(10,5)', PREFIX);
                assert.strictEqual(result, `${PREFIX}/drive_c/MQL5/Scripts/foo.mq5(10,5)`);
            });

            test('should return original path unchanged when winePrefix is empty string', () => {
                const winPath = 'C:\\Programs\\MetaTrader5\\MQL5\\Scripts\\foo.mq5';
                assert.strictEqual(fromWineWindowsPath(winPath, ''), winPath);
            });

            test('should return original path unchanged when winePrefix is undefined', () => {
                const winPath = 'C:\\Programs\\MetaTrader5\\MQL5\\Scripts\\foo.mq5';
                assert.strictEqual(fromWineWindowsPath(winPath, undefined), winPath);
            });

            test('should return original path unchanged when winPath is empty string', () => {
                assert.strictEqual(fromWineWindowsPath('', PREFIX), '');
            });

            test('should return path unchanged when it is already a Linux path', () => {
                const linuxPath = '/home/user/Bottles/Meta-Trader/drive_c/Programs/foo.mq5';
                assert.strictEqual(fromWineWindowsPath(linuxPath, PREFIX), linuxPath);
            });

            test('real-world case from Issue #17', () => {
                const winePrefix = '/home/username/Bottles/Meta-Trader';
                const winPath = 'C:\\Programs\\MetaTrader5\\MQL5\\Scripts\\CloseAllWindows.mq5';
                const expected = '/home/username/Bottles/Meta-Trader/drive_c/Programs/MetaTrader5/MQL5/Scripts/CloseAllWindows.mq5';
                assert.strictEqual(fromWineWindowsPath(winPath, winePrefix), expected);
            });

            test('should resolve Z: drive to canonical path when dosdevices/z: symlink exists', () => {
                const originalRealpathSync = fs.realpathSync;
                const testPrefix = '/tmp/wine-test-prefix';
                const canonicalBase = '/canonical/wine-root';
                const calls = [];
                try {
                    fromWineWindowsPath._driveRootCache.clear();
                    fs.realpathSync = input => {
                        calls.push(input);
                        return canonicalBase;
                    };

                    const result = fromWineWindowsPath('Z:\\subdir\\file.mq5', testPrefix);

                    assert.strictEqual(result, path.posix.join(canonicalBase, 'subdir/file.mq5'));
                    assert.strictEqual(calls.length, 1);
                    assert.match(calls[0].replace(/\\/g, '/'), /\/dosdevices\/z:$/);
                } finally {
                    fs.realpathSync = originalRealpathSync;
                    fromWineWindowsPath._driveRootCache.clear();
                }
            });

            test('should cache dosdevices symlink resolution across multiple calls', () => {
                const originalRealpathSync = fs.realpathSync;
                const testPrefix = '/tmp/wine-cache-prefix';
                const canonicalBase = '/canonical/wine-root';
                const calls = [];
                try {
                    fromWineWindowsPath._driveRootCache.clear();
                    fs.realpathSync = input => {
                        calls.push(input);
                        return canonicalBase;
                    };

                    const r1 = fromWineWindowsPath('Z:\\a\\b.mq5', testPrefix);
                    const r2 = fromWineWindowsPath('Z:\\c\\d.mq5', testPrefix);

                    assert.strictEqual(r1, path.posix.join(canonicalBase, 'a/b.mq5'));
                    assert.strictEqual(r2, path.posix.join(canonicalBase, 'c/d.mq5'));
                    assert.strictEqual(calls.length, 1);

                    const cacheKey = `${testPrefix}\0z`;
                    assert.strictEqual(fromWineWindowsPath._driveRootCache.get(cacheKey), canonicalBase);
                } finally {
                    fs.realpathSync = originalRealpathSync;
                    fromWineWindowsPath._driveRootCache.clear();
                }
            });
        });
    });
});

suite('inferMqlDataDirFromPath', () => {
    // Helper: create a temporary directory tree and return a cleanup function.
    function makeTmpTree(structure) {
        const base = path.join(os.tmpdir(), `mql-infer-${Date.now()}-${Math.random().toString(36).slice(2)}`);
        for (const [rel, isFile] of Object.entries(structure)) {
            const full = path.join(base, rel);
            if (isFile) {
                fs.mkdirSync(path.dirname(full), { recursive: true });
                fs.writeFileSync(full, '');
            } else {
                fs.mkdirSync(full, { recursive: true });
            }
        }
        return { base, cleanup: () => fs.rmSync(base, { recursive: true, force: true }) };
    }

    test('finds MQL5 folder with Include/ when walking up from a nested file', () => {
        const { base, cleanup } = makeTmpTree({
            'MQL5/Include': false,
            'MQL5/Experts/MyEA.mq5': true,
        });
        try {
            const result = inferMqlDataDirFromPath(path.join(base, 'MQL5/Experts/MyEA.mq5'), true);
            assert.strictEqual(result, path.join(base, 'MQL5'));
        } finally { cleanup(); }
    });

    test('finds MQL4 folder with Logs/ when walking up', () => {
        const { base, cleanup } = makeTmpTree({
            'MQL4/Logs': false,
            'MQL4/Experts/MyEA.mq4': true,
        });
        try {
            const result = inferMqlDataDirFromPath(path.join(base, 'MQL4/Experts/MyEA.mq4'), false);
            assert.strictEqual(result, path.join(base, 'MQL4'));
        } finally { cleanup(); }
    });

    test('returns null when source file is not under any MQL5/MQL4 folder', () => {
        const { base, cleanup } = makeTmpTree({ 'projects/foo.mq5': true });
        try {
            const result = inferMqlDataDirFromPath(path.join(base, 'projects/foo.mq5'), true);
            assert.strictEqual(result, null);
        } finally { cleanup(); }
    });

    test('requires Include/ or Logs/ marker – rejects a bare MQL5 folder', () => {
        // MQL5 dir exists but has no Include/ or Logs/ subdirectory.
        const { base, cleanup } = makeTmpTree({ 'MQL5/foo.mq5': true });
        try {
            const result = inferMqlDataDirFromPath(path.join(base, 'MQL5/foo.mq5'), true);
            assert.strictEqual(result, null);
        } finally { cleanup(); }
    });

    test('folder name matching is case-insensitive', () => {
        // Directory named 'mql5' (lowercase) should still be found.
        const { base, cleanup } = makeTmpTree({
            'mql5/Include': false,
            'mql5/script.mq5': true,
        });
        try {
            const result = inferMqlDataDirFromPath(path.join(base, 'mql5/script.mq5'), true);
            assert.strictEqual(result, path.join(base, 'mql5'));
        } finally { cleanup(); }
    });
});

suite('Compat Header Compilation', function () {
    // Spawns an external clang++ (PATH lookup + cold first launch) — the
    // default 2s mocha timeout is too tight on cold CI runners.
    this.timeout(30_000);

    const compatHeader = path.join(__dirname, '..', '..', 'files', 'mql_clangd_compat.h');

    function findClangPP() {
        try {
            const out = execSync('where clang++', { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
            return out.trim().split(/\r?\n/)[0];
        } catch { return null; }
    }

    function compileHeader(defines) {
        const clang = findClangPP();
        if (!clang) { return null; } // skip if clang++ not installed
        const tmpFile = path.join(os.tmpdir(), '_mql_compat_test.cpp');
        fs.writeFileSync(tmpFile, '// empty TU\n');
        const flags = [
            '--driver-mode=g++', '-fsyntax-only', '-xc++', '-std=c++17',
            ...defines,
            '-include', compatHeader,
            '-fms-extensions', '-fms-compatibility', '-ferror-limit=0',
            '-Wno-everything', tmpFile
        ].map(f => `"${f}"`).join(' ');
        try {
            execSync(`"${clang}" ${flags}`, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
            return [];
        } catch (e) {
            const stderr = (e.stderr || '').toString();
            return stderr.split(/\r?\n/).filter(l => l.includes('error:'));
        } finally {
            try { fs.unlinkSync(tmpFile); } catch { /* ignore */ }
        }
    }

    test('MQL4 mode: zero header errors', function () {
        const errors = compileHeader(['-D__MQL__', '-D__MQL4__', '-D__MQL4_BUILD__']);
        if (errors === null) { this.skip(); return; }
        assert.deepStrictEqual(errors, [], `Expected 0 header errors, got ${errors.length}:\n${errors.join('\n')}`);
    });

    test('MQL5 mode: zero header errors', function () {
        const errors = compileHeader(['-D__MQL__', '-D__MQL5__', '-D__MQL5_BUILD__']);
        if (errors === null) { this.skip(); return; }
        assert.deepStrictEqual(errors, [], `Expected 0 header errors, got ${errors.length}:\n${errors.join('\n')}`);
    });
});

// Helper to create temp directory trees for include-chain tests
function makeTmpProject(structure) {
    const base = path.join(os.tmpdir(), `mql-chain-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    for (const [rel, content] of Object.entries(structure)) {
        const full = path.join(base, rel);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, content);
    }
    return { base, cleanup: () => fs.rmSync(base, { recursive: true, force: true }) };
}

suite('buildIncludeChain', () => {
    test('simple linear chain: main→a→b', async () => {
        const { base, cleanup } = makeTmpProject({
            'main.mq5': '#include "a.mqh"\n',
            'a.mqh': '#include "b.mqh"\n',
            'b.mqh': '// leaf\n'
        });
        try {
            const chain = await buildIncludeChain(path.join(base, 'main.mq5'), base, '');
            // DFS pre-order: b first (leaf of a), then a
            const keys = Array.from(chain.keys());
            assert.strictEqual(keys.length, 2);
            assert.ok(keys[0].includes('b.mqh'), 'b.mqh should be first (leaf)');
            assert.ok(keys[1].includes('a.mqh'), 'a.mqh should be second');

            // b has no predecessors, a has b as predecessor
            const bPreceding = chain.get(keys[0]);
            assert.strictEqual(bPreceding.length, 0);
            const aPreceding = chain.get(keys[1]);
            assert.strictEqual(aPreceding.length, 1);
            assert.ok(aPreceding[0].includes('b.mqh'));
        } finally { cleanup(); }
    });

    test('nested includes: main→a(→a1)→b', async () => {
        const { base, cleanup } = makeTmpProject({
            'main.mq5': '#include "a.mqh"\n#include "b.mqh"\n',
            'a.mqh': '#include "a1.mqh"\n',
            'a1.mqh': '// leaf\n',
            'b.mqh': '// leaf\n'
        });
        try {
            const chain = await buildIncludeChain(path.join(base, 'main.mq5'), base, '');
            const keys = Array.from(chain.keys());
            // DFS pre-order: a1 (leaf of a), a, b
            assert.strictEqual(keys.length, 3);
            assert.ok(keys[0].includes('a1.mqh'));
            assert.ok(keys[1].includes('a.mqh'));
            assert.ok(keys[2].includes('b.mqh'));

            // b should have a1 and a as predecessors
            const bPreceding = chain.get(keys[2]);
            assert.strictEqual(bPreceding.length, 2);
        } finally { cleanup(); }
    });

    test('diamond dependency: shared.mqh included by both a and b, appears once at first encounter', async () => {
        const { base, cleanup } = makeTmpProject({
            'main.mq5': '#include "a.mqh"\n#include "b.mqh"\n',
            'a.mqh': '#include "shared.mqh"\n',
            'b.mqh': '#include "shared.mqh"\n',
            'shared.mqh': '// shared\n'
        });
        try {
            const chain = await buildIncludeChain(path.join(base, 'main.mq5'), base, '');
            const keys = Array.from(chain.keys());
            // shared appears once (via a), then a, then b
            assert.strictEqual(keys.length, 3);
            assert.ok(keys[0].includes('shared.mqh'));
            assert.ok(keys[1].includes('a.mqh'));
            assert.ok(keys[2].includes('b.mqh'));
        } finally { cleanup(); }
    });

    test('circular include protection: no infinite loop', async () => {
        const { base, cleanup } = makeTmpProject({
            'main.mq5': '#include "a.mqh"\n',
            'a.mqh': '#include "b.mqh"\n',
            'b.mqh': '#include "a.mqh"\n' // circular
        });
        try {
            const chain = await buildIncludeChain(path.join(base, 'main.mq5'), base, '');
            const keys = Array.from(chain.keys());
            assert.strictEqual(keys.length, 2);
        } finally { cleanup(); }
    });

    test('empty includes: returns empty map', async () => {
        const { base, cleanup } = makeTmpProject({
            'main.mq5': '// no includes\nvoid OnStart() {}\n'
        });
        try {
            const chain = await buildIncludeChain(path.join(base, 'main.mq5'), base, '');
            assert.strictEqual(chain.size, 0);
        } finally { cleanup(); }
    });

    test('unresolved include is skipped gracefully', async () => {
        const { base, cleanup } = makeTmpProject({
            'main.mq5': '#include "missing.mqh"\n#include "exists.mqh"\n',
            'exists.mqh': '// ok\n'
        });
        try {
            const chain = await buildIncludeChain(path.join(base, 'main.mq5'), base, '');
            assert.strictEqual(chain.size, 1);
            const keys = Array.from(chain.keys());
            assert.ok(keys[0].includes('exists.mqh'));
        } finally { cleanup(); }
    });

    // Regression: on case-insensitive filesystems (Windows, default macOS),
    // a `#include "Keys.mqh"` directive must resolve to the actual on-disk
    // casing (`keys.mqh`). Otherwise compile_commands.json stores the wrong
    // case and clangd — which looks up entries by the URI VS Code provides
    // (disk case) — misses, parses the header as a standalone TU, and loses
    // visibility of symbols declared in sibling/parent files.
    test('case-insensitive FS: include directive case must not override disk case', async function () {
        const probeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mql-case-probe-'));
        const probeLower = path.join(probeDir, 'probe.txt');
        fs.writeFileSync(probeLower, '');
        const caseInsensitive = fs.existsSync(path.join(probeDir, 'PROBE.TXT'));
        fs.rmSync(probeDir, { recursive: true, force: true });
        if (!caseInsensitive) {
            this.skip();
            return;
        }

        const { base, cleanup } = makeTmpProject({
            'main.mq5': '#include "Keys.mqh"\n',
            'keys.mqh': '// lowercase on disk, included with capital K\n'
        });
        try {
            const chain = await buildIncludeChain(path.join(base, 'main.mq5'), base, '');
            const keys = Array.from(chain.keys());
            assert.strictEqual(keys.length, 1);
            assert.ok(
                keys[0].endsWith('keys.mqh'),
                `expected lowercase disk name in chain key, got: ${keys[0]}`
            );
            assert.ok(
                !keys[0].endsWith('Keys.mqh'),
                `chain key must not preserve include-directive case: ${keys[0]}`
            );
        } finally { cleanup(); }
    });
});

suite('buildHeaderCompileEntry', () => {
    const sharedFlags = [
        '-xc++',
        '-std=c++17',
        '-includec:/ext/files/mql_clangd_compat.h',
        '-IC:/Workspace',
        '-IC:/Workspace/Include'
    ];

    test('replaces -xc++ with -xc++-header', () => {
        const entry = buildHeaderCompileEntry('C:/Workspace/test.mqh', sharedFlags, [], 'C:/Workspace');
        assert.ok(entry.arguments.includes('-xc++-header'), 'Should contain -xc++-header');
        assert.ok(!entry.arguments.includes('-xc++'), 'Should NOT contain -xc++');
    });

    test('inserts -include flags for preceding headers after compat header', () => {
        const preceding = ['C:/Workspace/a.mqh', 'C:/Workspace/b.mqh'];
        const entry = buildHeaderCompileEntry('C:/Workspace/c.mqh', sharedFlags, preceding, 'C:/Workspace');

        const compatIdx = entry.arguments.findIndex(a => a.includes('mql_clangd_compat.h'));
        const aIdx = entry.arguments.findIndex(a => a === '-includeC:/Workspace/a.mqh');
        const bIdx = entry.arguments.findIndex(a => a === '-includeC:/Workspace/b.mqh');

        assert.ok(compatIdx >= 0, 'Compat header should be present');
        assert.ok(aIdx > compatIdx, '-include a.mqh should come after compat header');
        assert.ok(bIdx > aIdx, '-include b.mqh should come after a.mqh');
    });

    test('compat header stays first -include (before sibling includes)', () => {
        const preceding = ['C:/Workspace/x.mqh'];
        const entry = buildHeaderCompileEntry('C:/Workspace/y.mqh', sharedFlags, preceding, 'C:/Workspace');

        const firstInclude = entry.arguments.find(a => a.startsWith('-include'));
        assert.ok(firstInclude.includes('mql_clangd_compat.h'), 'First -include should be the compat header');
    });

    test('-c flag and file path at end', () => {
        const entry = buildHeaderCompileEntry('C:/Workspace/test.mqh', sharedFlags, [], 'C:/Workspace');
        const args = entry.arguments;
        assert.strictEqual(args[args.length - 1], 'C:/Workspace/test.mqh');
        assert.strictEqual(args[args.length - 2], '-c');
    });

    test('directory is normalized workspace path', () => {
        const entry = buildHeaderCompileEntry('C:\\Workspace\\test.mqh', sharedFlags, [], 'C:\\Workspace');
        assert.strictEqual(entry.directory, 'C:/Workspace');
    });

    test('adds -D__MQL5_BUILD__ for .mqh files by default', () => {
        const entry = buildHeaderCompileEntry('C:/Workspace/test.mqh', sharedFlags, [], 'C:/Workspace');
        assert.ok(entry.arguments.includes('-D__MQL5_BUILD__'));
        assert.ok(!entry.arguments.includes('-D__MQL4_BUILD__'));
    });

    test('swaps to MQL4 defines when mqlVersion is mql4', () => {
        const entry = buildHeaderCompileEntry('C:/Workspace/test.mqh', [
            '-xc++', '-D__MQL5__', '-std=c++17'
        ], [], 'C:/Workspace', 'mql4');
        assert.ok(entry.arguments.includes('-D__MQL4__'), 'Should contain -D__MQL4__');
        assert.ok(!entry.arguments.includes('-D__MQL5__'), 'Should NOT contain -D__MQL5__');
        assert.ok(entry.arguments.includes('-D__MQL4_BUILD__'), 'Should contain -D__MQL4_BUILD__');
        assert.ok(!entry.arguments.includes('-D__MQL5_BUILD__'), 'Should NOT contain -D__MQL5_BUILD__');
    });

    test('swaps MQL4 to MQL5 defines in mixed workspace (reciprocal)', () => {
        const entry = buildHeaderCompileEntry('C:/Workspace/test.mqh', [
            '-xc++', '-D__MQL4__', '-std=c++17'
        ], [], 'C:/Workspace', 'mql5');
        assert.ok(entry.arguments.includes('-D__MQL5__'), 'Should contain -D__MQL5__');
        assert.ok(!entry.arguments.includes('-D__MQL4__'), 'Should NOT contain -D__MQL4__');
        assert.ok(entry.arguments.includes('-D__MQL5_BUILD__'), 'Should contain -D__MQL5_BUILD__');
        assert.ok(!entry.arguments.includes('-D__MQL4_BUILD__'), 'Should NOT contain -D__MQL4_BUILD__');
    });
});

suite('buildAllHeaderEntries', () => {
    test('multiple entry points: most-context-wins', async () => {
        // main1 includes a then b; main2 includes only b
        // b should get a as predecessor (from main1 which gives more context)
        const { base, cleanup } = makeTmpProject({
            'main1.mq5': '#include "a.mqh"\n#include "b.mqh"\n',
            'main2.mq5': '#include "b.mqh"\n',
            'a.mqh': '// a\n',
            'b.mqh': '// b\n'
        });
        try {
            const flags = ['-xc++', '-std=c++17'];
            const entries = await buildAllHeaderEntries(
                [path.join(base, 'main1.mq5'), path.join(base, 'main2.mq5')],
                flags,
                base,
                ''
            );

            // Should have entries for both a.mqh and b.mqh
            assert.strictEqual(entries.length, 2);

            const bEntry = entries.find(e => e.file.includes('b.mqh'));
            assert.ok(bEntry, 'Should have entry for b.mqh');
            // b.mqh from main1 has a.mqh as predecessor — most context wins
            const includeFlags = bEntry.arguments.filter(a => a.startsWith('-include') && a.includes('a.mqh'));
            assert.strictEqual(includeFlags.length, 1, 'b.mqh should have -include for a.mqh (most-context-wins)');
        } finally { cleanup(); }
    });

    test('returns empty array when no entry points have includes', async () => {
        const { base, cleanup } = makeTmpProject({
            'main.mq5': '// no includes\n'
        });
        try {
            const entries = await buildAllHeaderEntries(
                [path.join(base, 'main.mq5')],
                ['-xc++'],
                base,
                ''
            );
            assert.strictEqual(entries.length, 0);
        } finally { cleanup(); }
    });
});

suite('haveIncludesChanged', () => {
    test('first check returns false (baseline)', async () => {
        const { base, cleanup } = makeTmpProject({
            'test_snap.mq5': '#include "a.mqh"\n',
            'a.mqh': '// a\n'
        });
        try {
            includeSnapshotCache.clear();
            const filePath = path.join(base, 'test_snap.mq5');
            const result = await haveIncludesChanged(filePath);
            assert.strictEqual(result, false);
        } finally { cleanup(); }
    });

    test('same file returns false (no change)', async () => {
        const { base, cleanup } = makeTmpProject({
            'test_snap2.mq5': '#include "a.mqh"\n',
            'a.mqh': '// a\n'
        });
        try {
            includeSnapshotCache.clear();
            const filePath = path.join(base, 'test_snap2.mq5');
            await haveIncludesChanged(filePath); // baseline
            const result = await haveIncludesChanged(filePath);
            assert.strictEqual(result, false);
        } finally { cleanup(); }
    });

    test('added include returns true', async () => {
        const { base, cleanup } = makeTmpProject({
            'test_snap3.mq5': '#include "a.mqh"\n',
            'a.mqh': '// a\n',
            'b.mqh': '// b\n'
        });
        try {
            includeSnapshotCache.clear();
            const filePath = path.join(base, 'test_snap3.mq5');
            await haveIncludesChanged(filePath); // baseline
            // Modify the file to add an include
            fs.writeFileSync(filePath, '#include "a.mqh"\n#include "b.mqh"\n');
            const result = await haveIncludesChanged(filePath);
            assert.strictEqual(result, true);
        } finally { cleanup(); }
    });

    test('removed include returns true', async () => {
        const { base, cleanup } = makeTmpProject({
            'test_snap4.mq5': '#include "a.mqh"\n#include "b.mqh"\n',
            'a.mqh': '// a\n',
            'b.mqh': '// b\n'
        });
        try {
            includeSnapshotCache.clear();
            const filePath = path.join(base, 'test_snap4.mq5');
            await haveIncludesChanged(filePath); // baseline
            fs.writeFileSync(filePath, '#include "a.mqh"\n');
            const result = await haveIncludesChanged(filePath);
            assert.strictEqual(result, true);
        } finally { cleanup(); }
    });

    test('reordered includes returns true', async () => {
        const { base, cleanup } = makeTmpProject({
            'test_snap5.mq5': '#include "a.mqh"\n#include "b.mqh"\n',
            'a.mqh': '// a\n',
            'b.mqh': '// b\n'
        });
        try {
            includeSnapshotCache.clear();
            const filePath = path.join(base, 'test_snap5.mq5');
            await haveIncludesChanged(filePath); // baseline
            fs.writeFileSync(filePath, '#include "b.mqh"\n#include "a.mqh"\n');
            const result = await haveIncludesChanged(filePath);
            assert.strictEqual(result, true);
        } finally { cleanup(); }
    });

    test('non-include changes return false', async () => {
        const { base, cleanup } = makeTmpProject({
            'test_snap6.mq5': '#include "a.mqh"\nvoid OnStart() {}\n',
            'a.mqh': '// a\n'
        });
        try {
            includeSnapshotCache.clear();
            const filePath = path.join(base, 'test_snap6.mq5');
            await haveIncludesChanged(filePath); // baseline
            fs.writeFileSync(filePath, '#include "a.mqh"\nvoid OnStart() { Print("hello"); }\n');
            const result = await haveIncludesChanged(filePath);
            assert.strictEqual(result, false);
        } finally { cleanup(); }
    });
});

suite('maskCommentsAndStrings', () => {
    test('preserves length and newlines', () => {
        const src = 'int a;\n// comment\nint b;\n';
        const out = maskCommentsAndStrings(src);
        assert.strictEqual(out.length, src.length);
        assert.strictEqual(out.split('\n').length, src.split('\n').length);
    });
    test('blanks line comments but keeps the newline', () => {
        const src = 'x// hidden\ny';
        const out = maskCommentsAndStrings(src);
        assert.strictEqual(out, 'x         \ny');
    });
    test('blanks block comments across multiple lines', () => {
        const src = 'a/* line1\nline2 */b';
        const out = maskCommentsAndStrings(src);
        assert.ok(!out.includes('line1'));
        assert.ok(!out.includes('line2'));
        assert.strictEqual(out.length, src.length);
        assert.ok(out.includes('\n'));
    });
    test('blanks string contents', () => {
        const src = 'Print("trigger_Forward");';
        const out = maskCommentsAndStrings(src);
        assert.ok(!out.includes('trigger_Forward'));
        assert.ok(out.startsWith('Print('));
    });
    test('handles escape sequences inside strings', () => {
        const src = 'Print("a\\"b");';
        const out = maskCommentsAndStrings(src);
        assert.strictEqual(out.length, src.length);
        assert.ok(!out.includes('a'));
    });
});

suite('extractTopLevelVariableDefs', () => {
    test('forwards built-in file-scope variables and skips user types, inputs and locals', () => {
        // Same shape as the reporter's indicator in #83: a static array used
        // above its definition, a plain global, constants, comma lists.
        const src = [
            '#property strict',
            'input int inp = 1;',
            'input group "G"',
            'enum E { A, B };',
            'class CFoo { int m; };',
            'CTrade trade;',
            'static int tfsSecs[21] = { 60, 120 };',
            'datetime checktime = 0;',
            'const int N = 5;',
            'unsigned long flags, mask = 3;',
            'string names[3] = { "a", "b", "c" };',
            'int OnInit() { int local = 1; return local; }',
            'double prices[] = { 1.5, 2.5 };',
            'sinput bool dbg = true;',
            'E e = A;',
            'int x = MathMax(1, 2), y = x;'
        ].join('\n');
        assert.deepStrictEqual(extractTopLevelVariableDefs(src), [
            { name: 'tfsSecs', type: 'int', dims: '[21]', line: 7 },
            { name: 'checktime', type: 'datetime', dims: '', line: 8 },
            { name: 'N', type: 'const int', dims: '', line: 9 },
            { name: 'flags', type: 'unsigned long', dims: '', line: 10 },
            { name: 'mask', type: 'unsigned long', dims: '', line: 10 },
            { name: 'names', type: 'string', dims: '[3]', line: 11 },
            { name: 'prices', type: 'double', dims: '[]', line: 13 },
            { name: 'dbg', type: 'bool', dims: '', line: 14 },
            { name: 'x', type: 'int', dims: '', line: 16 },
            { name: 'y', type: 'int', dims: '', line: 16 }
        ]);
    });

    test('returns nothing for a file without file-scope variables', () => {
        assert.deepStrictEqual(extractTopLevelVariableDefs('void OnTick() {}\n#property strict\n'), []);
    });

    test('ignores multi-line parameter lists, conditional duplicates and macro bounds (PR #86 review)', () => {
        const src = [
            'void f(',
            '    int value,',
            '    int other) {}',
            'double value = 1;',
            '#define COUNT 4',
            'int values[COUNT];',
            'int fixed[ 3 ];',
            'int expr[2 - -1];',
            '#ifdef __MQL4__',
            'int mode = 1;',
            '#else',
            'double mode = 2;',
            '#endif'
        ].join('\n');
        assert.deepStrictEqual(extractTopLevelVariableDefs(src), [
            { name: 'value', type: 'double', dims: '', line: 4 },
            { name: 'fixed', type: 'int', dims: '[3]', line: 7 }
        ]);
    });

    test('forwards standard ENUM_* typed globals but not user enums (issue #83, third report)', () => {
        const src = [
            'static ENUM_TIMEFRAMES tfsPer[21] = { PERIOD_M1, PERIOD_H1 };',
            'ENUM_APPLIED_PRICE price = PRICE_TYPICAL;',
            'enT3Type ownArr[2] = { t3_tillson };'
        ].join('\n');
        assert.deepStrictEqual(extractTopLevelVariableDefs(src), [
            { name: 'tfsPer', type: 'ENUM_TIMEFRAMES', dims: '[21]', line: 1 },
            { name: 'price', type: 'ENUM_APPLIED_PRICE', dims: '', line: 2 }
        ]);
    });

    test('a variable name starting with ENUM_ stays an int, and prototypes are not variables (Grok review of PR #87)', () => {
        const src = [
            'int ENUM_STATUS_OK = 0;',
            'int ENUM_FOO, bar = 1;',
            'int ENUM_ORDER_TYPE_last = 0;',
            'int last = 1;',
            'ENUM_TIMEFRAMES GetTf(string tf);',
            'double Helper(double a, double b);',
            'int values[(3)];',
            'int Helper2(int x), scale = 1;',
            'enum ENUM_TIMEFRAME { TF_M1 };',
            'ENUM_TIMEFRAME own = TF_M1;',
            'ENUM_TIMEFRAMES standard = PERIOD_H1;'
        ].join('\n');
        assert.deepStrictEqual(extractTopLevelVariableDefs(src), [
            { name: 'ENUM_STATUS_OK', type: 'int', dims: '', line: 1 },
            { name: 'ENUM_FOO', type: 'int', dims: '', line: 2 },
            { name: 'bar', type: 'int', dims: '', line: 2 },
            { name: 'ENUM_ORDER_TYPE_last', type: 'int', dims: '', line: 3 },
            { name: 'last', type: 'int', dims: '', line: 4 },
            { name: 'values', type: 'int', dims: '[]', line: 7 },
            { name: 'scale', type: 'int', dims: '', line: 8 },
            { name: 'standard', type: 'ENUM_TIMEFRAMES', dims: '', line: 11 }
        ]);
    });

    test('a name declared with a standard and an own enum type in #ifdef branches gets no forward (CodeRabbit, PR #87)', () => {
        const src = [
            '#ifdef __MQL5__',
            'ENUM_TIMEFRAMES mode = PERIOD_H1;',
            '#else',
            'ENUM_CUSTOM mode = X;',
            '#endif',
            'ENUM_CUSTOM own = X;',
            'ENUM_TIMEFRAMES ok = PERIOD_H1;'
        ].join('\n');
        assert.deepStrictEqual(extractTopLevelVariableDefs(src), [
            { name: 'ok', type: 'ENUM_TIMEFRAMES', dims: '', line: 7 }
        ]);
    });
});

suite('extractTopLevelFunctionDefs', () => {
    test('finds simple top-level def', () => {
        const src = 'void trigger_Forward() {\n    Print("hi");\n}\n';
        const defs = extractTopLevelFunctionDefs(src);
        assert.strictEqual(defs.length, 1);
        assert.strictEqual(defs[0].name, 'trigger_Forward');
        assert.strictEqual(defs[0].returnType, 'void');
        assert.strictEqual(defs[0].params, '');
        assert.strictEqual(defs[0].line, 1);
    });
    test('finds multiple top-level defs with correct lines', () => {
        const src = 'void a() {}\n\nvoid b(int x) {}\n';
        const defs = extractTopLevelFunctionDefs(src);
        assert.strictEqual(defs.length, 2);
        assert.strictEqual(defs[0].name, 'a');
        assert.strictEqual(defs[0].line, 1);
        assert.strictEqual(defs[1].name, 'b');
        assert.strictEqual(defs[1].line, 3);
    });
    test('skips nested functions inside another function body', () => {
        // MQL5 disallows this but clangd would parse it; we still must not surface inner names as top-level.
        const src = 'void outer() {\n    void inner() {}\n}\n';
        const defs = extractTopLevelFunctionDefs(src);
        assert.strictEqual(defs.length, 1);
        assert.strictEqual(defs[0].name, 'outer');
    });
    test('skips control-flow keywords that look like function calls', () => {
        const src = 'void f() {\n    if (x) { Print(""); }\n}\n';
        const defs = extractTopLevelFunctionDefs(src);
        assert.strictEqual(defs.length, 1);
        assert.strictEqual(defs[0].name, 'f');
    });
    test('does not match function declarations without bodies', () => {
        const src = 'void onlyDecl();\nvoid real() { }\n';
        const defs = extractTopLevelFunctionDefs(src);
        assert.strictEqual(defs.length, 1);
        assert.strictEqual(defs[0].name, 'real');
    });
    test('handles multi-line parameter list', () => {
        const src = 'int compute(\n    double price,\n    int digits\n) {\n    return 0;\n}\n';
        const defs = extractTopLevelFunctionDefs(src);
        assert.strictEqual(defs.length, 1);
        assert.strictEqual(defs[0].name, 'compute');
        assert.strictEqual(defs[0].params, 'double price, int digits');
        assert.strictEqual(defs[0].line, 1);
    });
    test('handles multi-word return type', () => {
        const src = 'unsigned int hashOf(string s) { return 0; }\n';
        const defs = extractTopLevelFunctionDefs(src);
        assert.strictEqual(defs.length, 1);
        assert.strictEqual(defs[0].returnType, 'unsigned int');
    });
    test('ignores identifiers inside string literals that look like calls', () => {
        const src = 'void f() { Print("looks_like_a_call()"); }\n';
        const defs = extractTopLevelFunctionDefs(src);
        assert.strictEqual(defs.length, 1);
        assert.strictEqual(defs[0].name, 'f');
    });
    test('ignores identifiers inside comments that look like calls', () => {
        const src = '// void hidden() {}\nvoid real() {}\n';
        const defs = extractTopLevelFunctionDefs(src);
        assert.strictEqual(defs.length, 1);
        assert.strictEqual(defs[0].name, 'real');
    });
    test('reports line of name not the brace', () => {
        const src = '\n\n\nvoid foo(int x)\n{\n}\n';
        const defs = extractTopLevelFunctionDefs(src);
        assert.strictEqual(defs[0].line, 4);
    });
});

suite('stripParamDefaults', () => {
    test('removes simple default', () => {
        assert.strictEqual(stripParamDefaults('int x = 5'), 'int x');
    });
    test('handles default-with-call containing commas', () => {
        assert.strictEqual(
            stripParamDefaults('int x = MathMax(0, 1), int y = 2'),
            'int x, int y'
        );
    });
    test('passthrough when no defaults', () => {
        assert.strictEqual(stripParamDefaults('int x, double y'), 'int x, double y');
    });
});

suite('buildAutoForwardsContent', () => {
    test('emits guard, #line directives, and forward declarations', () => {
        const defs = [
            { name: 'trigger_Forward', returnType: 'void', params: '', line: 12 },
            { name: 'changeTimeframe', returnType: 'void', params: 'ENUM_TIMEFRAMES tf', line: 42 }
        ];
        const out = buildAutoForwardsContent('C:/ws/Experts/SMC.mq5', defs);
        assert.ok(out.startsWith('#ifndef MQL_AUTO_FORWARDS_INCLUDED_'));
        assert.ok(out.includes('#endif'));
        assert.ok(out.includes('#line 12 "C:/ws/Experts/SMC.mq5"'));
        assert.ok(out.includes('void trigger_Forward();'));
        assert.ok(out.includes('#line 42 "C:/ws/Experts/SMC.mq5"'));
        assert.ok(out.includes('void changeTimeframe(ENUM_TIMEFRAMES tf);'));
    });
    test('strips default arguments from forwarded params', () => {
        const defs = [{ name: 'seed', returnType: 'void', params: 'int x = MathMax(0, 1)', line: 1 }];
        const out = buildAutoForwardsContent('C:/ws/SMC.mq5', defs);
        assert.ok(out.includes('void seed(int x);'));
        assert.ok(!out.includes('MathMax'));
    });
    test('different entry paths produce different guard macros', () => {
        const a = buildAutoForwardsContent('C:/ws/SMC.mq5', []);
        const b = buildAutoForwardsContent('C:/ws/Other.mq5', []);
        const guardA = a.match(/#ifndef (\S+)/)[1];
        const guardB = b.match(/#ifndef (\S+)/)[1];
        assert.notStrictEqual(guardA, guardB);
    });
    test('emits extern forwards for file-scope variables, each with its #line', () => {
        const out = buildAutoForwardsContent('C:/ws/SMC.mq5', [{ name: 'f', returnType: 'void', params: '', line: 3 }], [
            { name: 'tfsSecs', type: 'int', dims: '[21]', line: 2504 },
            { name: 'N', type: 'const int', dims: '', line: 12 }
        ]);
        assert.ok(out.includes('#line 2504 "C:/ws/SMC.mq5"\nextern int tfsSecs[21];'));
        assert.ok(out.includes('#line 12 "C:/ws/SMC.mq5"\nextern const int N;'));
        assert.ok(out.indexOf('void f();') < out.indexOf('extern int tfsSecs[21];'), 'functions come first');
    });
});

suite('generateAutoForwardsHeader', () => {
    test('onlyIfExists leaves unknown entry points alone and refreshes known ones after edits (issue #83, fourth report)', async () => {
        const { base, cleanup } = makeTmpProject({
            'Main.mq5': '// filler\n// filler\nstring TFToString(ENUM_TIMEFRAMES tf) { return "x"; }\n',
            'Other.mq5': 'void Nope() {}\n'
        });
        try {
            const main = path.join(base, 'Main.mq5');
            const other = path.join(base, 'Other.mq5');

            // Not part of the configuration yet: nothing is created.
            assert.strictEqual(await generateAutoForwardsHeader(other, base, { onlyIfExists: true }), null);
            assert.ok(!fs.existsSync(path.join(base, AUTO_FORWARDS_DIR)));

            const outPath = await generateAutoForwardsHeader(main, base);
            assert.ok(fs.readFileSync(outPath, 'utf8').includes('#line 3 "'));
            assert.deepStrictEqual(fs.readdirSync(path.dirname(outPath)).filter(f => /\.auto\.mqh$/.test(f)).length, 1);
            assert.deepStrictEqual(fs.readdirSync(path.dirname(outPath)).filter(f => f.endsWith('.tmp')), [], 'no temp file is left behind');

            // Two lines removed above the definition: the refresh moves the #line.
            fs.writeFileSync(main, 'string TFToString(ENUM_TIMEFRAMES tf) { return "x"; }\n');
            assert.strictEqual(await generateAutoForwardsHeader(main, base, { onlyIfExists: true }), outPath);
            assert.ok(fs.readFileSync(outPath, 'utf8').includes('#line 1 "'));
        } finally { cleanup(); }
    });

    test('serializeAutoForwardsRefresh runs refreshes of one entry point in start order (CodeRabbit, PR #88)', async () => {
        const order = [];
        const slow = serializeAutoForwardsRefresh('C:/ws/Main.mq5', async () => {
            await new Promise(r => setTimeout(r, 40));
            order.push('slow');
        });
        const quick = serializeAutoForwardsRefresh('c:\\ws\\main.mq5', async () => { order.push('quick'); });
        await Promise.all([slow, quick]);
        assert.deepStrictEqual(order, ['slow', 'quick'], 'the later refresh waits for the earlier one');

        // A failed refresh must not block the next one.
        await serializeAutoForwardsRefresh('C:/ws/Main.mq5', async () => { throw new Error('boom'); }).catch(() => undefined);
        const after = await serializeAutoForwardsRefresh('C:/ws/Main.mq5', async () => 'ok');
        assert.strictEqual(after, 'ok');
    });

    test('two overlapping refreshes of one entry point end with the last started one (Grok review, PR #88)', async () => {
        const { base, cleanup } = makeTmpProject({ 'Main.mq5': '// a\nstring A() { return "a"; }\n' });
        try {
            const main = path.join(base, 'Main.mq5');
            const first = generateAutoForwardsHeader(main, base);
            fs.writeFileSync(main, '// a\n// b\n// c\nstring B() { return "b"; }\n');
            const second = generateAutoForwardsHeader(main, base);
            const [p1, p2] = await Promise.all([first, second]);
            assert.strictEqual(p1, p2, 'both refreshes target the same header');
            const content = fs.readFileSync(p2, 'utf8');
            assert.ok(content.includes('string B();'), 'the header reflects the second read');
            assert.ok(!content.includes('string A();'));
        } finally { cleanup(); }
    });

    test('a failed replacement reports a missing header, keeps an existing one, and an unreadable header is still refreshed (Grok review, PR #88)', async () => {
        const { base, cleanup } = makeTmpProject({ 'Main.mq5': '// a\nstring A() { return "a"; }\n' });
        const realRename = fs.promises.rename;
        const realReadFile = fs.promises.readFile;
        const eperm = () => Object.assign(new Error('EPERM: another process holds the file'), { code: 'EPERM' });
        try {
            const main = path.join(base, 'Main.mq5');

            // Rename keeps failing while no header exists: reported like the old throw.
            fs.promises.rename = async () => { throw eperm(); };
            assert.strictEqual(await generateAutoForwardsHeader(main, base), null);
            assert.deepStrictEqual(fs.readdirSync(path.join(base, AUTO_FORWARDS_DIR)).filter(f => !f.endsWith('.tmp')), []);

            // Rename works again: the header is created.
            fs.promises.rename = realRename;
            const outPath = await generateAutoForwardsHeader(main, base);
            const good = fs.readFileSync(outPath, 'utf8');

            // Rename fails on an existing header: the old header is kept, the path still returned.
            fs.writeFileSync(main, '// a\n// b\nstring A() { return "a"; }\n');
            fs.promises.rename = async () => { throw eperm(); };
            assert.strictEqual(await generateAutoForwardsHeader(main, base), outPath);
            assert.strictEqual(fs.readFileSync(outPath, 'utf8'), good, 'existing header untouched');
            assert.deepStrictEqual(fs.readdirSync(path.join(base, AUTO_FORWARDS_DIR)).filter(f => f.endsWith('.tmp')), []);

            // The header cannot be read (held open on Windows, EBUSY): not treated as missing.
            fs.promises.rename = realRename;
            fs.promises.readFile = async (p, enc) => {
                if (typeof p === 'string' && p === outPath) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
                return realReadFile(p, enc);
            };
            assert.strictEqual(await generateAutoForwardsHeader(main, base, { onlyIfExists: true }), outPath);
            assert.ok(fs.readFileSync(outPath, 'utf8').includes('#line 3 "'), 'refreshed despite the read error');
        } finally {
            fs.promises.rename = realRename;
            fs.promises.readFile = realReadFile;
            cleanup();
        }
    });

    test('writes a file at <workspace>/.mql-auto-forwards/<basename>.<hash>.auto.mqh', async () => {
        const { base, cleanup } = makeTmpProject({
            'Experts/SMC.mq5': 'void trigger_Forward() {}\nvoid changeTimeframe(int tf) {}\n'
        });
        try {
            const entry = path.join(base, 'Experts', 'SMC.mq5');
            const outPath = await generateAutoForwardsHeader(entry, base);
            assert.ok(outPath);
            assert.ok(fs.existsSync(outPath));
            assert.ok(outPath.includes(AUTO_FORWARDS_DIR));
            assert.ok(/SMC\.[a-f0-9]{8}\.auto\.mqh$/.test(outPath), `filename should include hash, got: ${outPath}`);

            const content = fs.readFileSync(outPath, 'utf8');
            assert.ok(content.includes('void trigger_Forward();'));
            assert.ok(content.includes('void changeTimeframe(int tf);'));
            assert.ok(content.includes('#line '));
            assert.ok(content.includes('SMC.mq5'));
        } finally { cleanup(); }
    });
    test('emits an empty (guard-only) header when the entry has no top-level functions', async () => {
        const { base, cleanup } = makeTmpProject({
            'main.mq5': '// no functions here\n#property strict\n'
        });
        try {
            const outPath = await generateAutoForwardsHeader(path.join(base, 'main.mq5'), base);
            assert.ok(outPath);
            const content = fs.readFileSync(outPath, 'utf8');
            assert.ok(content.includes('#ifndef MQL_AUTO_FORWARDS_INCLUDED_'));
            assert.ok(content.includes('#endif'));
            assert.ok(!content.includes('#line '));
        } finally { cleanup(); }
    });
    test('two entry-points sharing a basename do not collide on filename', async () => {
        const { base, cleanup } = makeTmpProject({
            'Experts/Foo.mq5': 'void fromExperts() {}\n',
            'Indicators/Foo.mq5': 'void fromIndicators() {}\n'
        });
        try {
            const a = await generateAutoForwardsHeader(path.join(base, 'Experts', 'Foo.mq5'), base);
            const b = await generateAutoForwardsHeader(path.join(base, 'Indicators', 'Foo.mq5'), base);
            assert.ok(a && b);
            assert.notStrictEqual(a, b);
            const ca = fs.readFileSync(a, 'utf8');
            const cb = fs.readFileSync(b, 'utf8');
            assert.ok(ca.includes('void fromExperts();'));
            assert.ok(cb.includes('void fromIndicators();'));
            // Guards must also differ — otherwise the second include is a no-op
            // when both files are pulled in by the same TU.
            const guardA = ca.match(/#ifndef (\S+)/)[1];
            const guardB = cb.match(/#ifndef (\S+)/)[1];
            assert.notStrictEqual(guardA, guardB);
        } finally { cleanup(); }
    });
    test('guard macro uses a hash, not a path prefix (no collision on long shared prefixes)', () => {
        const longPrefix = 'C:/Users/SomeReallyLongUserName/source/workspace/Experts/';
        const a = buildAutoForwardsContent(longPrefix + 'A.mq5', []);
        const b = buildAutoForwardsContent(longPrefix + 'B.mq5', []);
        const guardA = a.match(/#ifndef (\S+)/)[1];
        const guardB = b.match(/#ifndef (\S+)/)[1];
        assert.notStrictEqual(guardA, guardB);
    });
    test('idempotent — second call with unchanged source does not bump mtime', async () => {
        const { base, cleanup } = makeTmpProject({
            'main.mq5': 'void f() {}\n'
        });
        try {
            const entry = path.join(base, 'main.mq5');
            const out1 = await generateAutoForwardsHeader(entry, base);
            const stat1 = fs.statSync(out1);
            await new Promise(r => setTimeout(r, 30));
            const out2 = await generateAutoForwardsHeader(entry, base);
            const stat2 = fs.statSync(out2);
            assert.strictEqual(out1, out2);
            assert.strictEqual(stat1.mtimeMs, stat2.mtimeMs, 'mtime should not change when content is identical');
        } finally { cleanup(); }
    });
    test('rewrites when source changes', async () => {
        const { base, cleanup } = makeTmpProject({
            'main.mq5': 'void f() {}\n'
        });
        try {
            const entry = path.join(base, 'main.mq5');
            const out = await generateAutoForwardsHeader(entry, base);
            const before = fs.readFileSync(out, 'utf8');
            fs.writeFileSync(entry, 'void f() {}\nvoid g(int x) {}\n');
            await generateAutoForwardsHeader(entry, base);
            const after = fs.readFileSync(out, 'utf8');
            assert.notStrictEqual(before, after);
            assert.ok(after.includes('void g(int x);'));
        } finally { cleanup(); }
    });
});

suite('extractTopLevelFunctionDefs — regression cases', () => {
    test('ignores functions inside strings and comments', () => {
        const src = `
            void realFunc() {}
            /*
            void commentedFunc() {}
            */
            // void lineCommentFunc() {}
            string s = "void stringFunc() {}";
        `;
        const defs = extractTopLevelFunctionDefs(src);
        const names = defs.map(d => d.name);
        assert.deepStrictEqual(names, ['realFunc']);
    });

    test('skips out-of-line class member definitions (`void CFoo::bar() {}`)', () => {
        const src = 'void CFoo::bar(int x) {\n    Print(x);\n}\nvoid topLevel() {}\n';
        const defs = extractTopLevelFunctionDefs(src);
        const names = defs.map(d => d.name);
        assert.deepStrictEqual(names, ['topLevel'], `expected only top-level, got: ${names.join(',')}`);
    });
    test('skips MetaTrader event handlers', () => {
        const src = [
            'int OnInit() { return 0; }',
            'void OnTick() {}',
            'void OnDeinit(const int reason) {}',
            'double OnTester() { return 0.0; }',
            'void userFunc() {}'
        ].join('\n');
        const defs = extractTopLevelFunctionDefs(src);
        const names = defs.map(d => d.name);
        assert.deepStrictEqual(names, ['userFunc']);
    });
    test('skips legacy MQL4 entry points (init/deinit/start)', () => {
        const src = 'int init() { return 0; }\nint start() { return 0; }\nint deinit() { return 0; }\nvoid mine() {}\n';
        const defs = extractTopLevelFunctionDefs(src);
        assert.deepStrictEqual(defs.map(d => d.name), ['mine']);
    });
});

suite('buildAllHeaderEntries — auto-forwards integration', () => {
    test('prepends the auto-forwards header to every descendant .mqh entry', async () => {
        const { base, cleanup } = makeTmpProject({
            'main.mq5': '#include "keys.mqh"\nvoid trigger_Forward() {}\n',
            'keys.mqh': '// uses trigger_Forward()\n'
        });
        try {
            const entries = await buildAllHeaderEntries(
                [path.join(base, 'main.mq5')],
                ['-xc++', '-std=c++17', '-includeC:/compat.h'],
                base,
                ''
            );
            const keysEntry = entries.find(e => e.file.endsWith('keys.mqh'));
            assert.ok(keysEntry, 'keys.mqh entry should exist');
            const includeFlags = keysEntry.arguments.filter(a => a.startsWith('-include'));
            const hasAutoForwards = includeFlags.some(f => f.includes(AUTO_FORWARDS_DIR));
            assert.ok(hasAutoForwards, `expected an auto-forwards -include flag, got: ${includeFlags.join(' | ')}`);
        } finally { cleanup(); }
    });
});

suite('buildCompileCommandEntry — precedingHeaders', () => {
    test('appends -include flags for each preceding header after the compat -include', () => {
        const entry = buildCompileCommandEntry(
            '/ws/Experts/Main.mq5',
            ['-xc++', '-std=c++17', '-includeC:/compat.h'],
            '/ws',
            ['C:/ws/.mql-auto-forwards/Main.abc.auto.mqh']
        );
        assert.ok(entry, 'entry should be built');
        const args = entry.arguments;
        const compatIdx = args.findIndex(a => a === '-includeC:/compat.h');
        const fwdIdx = args.findIndex(a => a.includes('.mql-auto-forwards'));
        assert.ok(compatIdx >= 0, 'compat -include must be present');
        assert.ok(fwdIdx > compatIdx, 'auto-forwards -include must follow compat -include');
    });

    test('no extra -include is added when precedingHeaders is empty/omitted', () => {
        const entry = buildCompileCommandEntry(
            '/ws/Experts/Main.mq5',
            ['-xc++', '-includeC:/compat.h'],
            '/ws'
        );
        const includes = entry.arguments.filter(a => a.startsWith('-include'));
        assert.strictEqual(includes.length, 1);
        assert.strictEqual(includes[0], '-includeC:/compat.h');
    });

    test('still returns null for header (.mqh) extensions', () => {
        const entry = buildCompileCommandEntry(
            '/ws/Include/foo.mqh',
            ['-xc++'],
            '/ws',
            ['/ws/.mql-auto-forwards/Main.abc.auto.mqh']
        );
        assert.strictEqual(entry, null);
    });
});

// =============================================================================
// unresolvedSymbolWatcher — call-site scan, local-name extraction, allowlist
// =============================================================================

const {
    findCallSiteOffsets,
    collectLocalNamesFromText,
    buildIncludeAllowlist,
    KEYWORDS
} = require('../../src/unresolvedSymbolWatcher');

suite('unresolvedSymbolWatcher — findCallSiteOffsets', () => {
    test('returns identifier + offset for each top-level call site', () => {
        const text = 'void OnInit() { Print("hi"); foo(1, 2); }';
        const sites = findCallSiteOffsets(text);
        const names = sites.map(s => s.name);
        assert.ok(names.includes('OnInit'));
        assert.ok(names.includes('Print'));
        assert.ok(names.includes('foo'));
    });

    test('skips control-flow keywords', () => {
        const text = 'void f() { if (x>0) { while(y) { for(int i=0;i<3;i++) {} } } }';
        const sites = findCallSiteOffsets(text);
        const names = sites.map(s => s.name);
        for (const kw of ['if', 'while', 'for', 'switch', 'return']) {
            assert.ok(!names.includes(kw), `${kw} should be filtered`);
        }
    });

    test('ignores tokens inside comments and strings', () => {
        const text = `
            // CallInComment(arg);
            /* AnotherCall(arg); */
            string s = "CallInString(arg)";
            void f() { realCall(); }
        `;
        const names = findCallSiteOffsets(text).map(s => s.name);
        assert.ok(!names.includes('CallInComment'));
        assert.ok(!names.includes('AnotherCall'));
        assert.ok(!names.includes('CallInString'));
        assert.ok(names.includes('realCall'));
    });

    test('captures offsets that span the identifier (not paren)', () => {
        const text = 'void f() { abc(); }';
        const site = findCallSiteOffsets(text).find(s => s.name === 'abc');
        assert.strictEqual(text.slice(site.start, site.end), 'abc');
    });
});

suite('unresolvedSymbolWatcher — collectLocalNamesFromText', () => {
    test('collects function definitions', () => {
        const text = `
            void helper(int x) { return; }
            int compute(double a, double b) { return 0; }
        `;
        const names = collectLocalNamesFromText(text);
        assert.ok(names.has('helper'));
        assert.ok(names.has('compute'));
    });

    test('collects class / struct / enum names', () => {
        const text = `
            class MyClass {};
            struct MyStruct { int a; };
            enum MyEnum { A, B };
        `;
        const names = collectLocalNamesFromText(text);
        assert.ok(names.has('MyClass'));
        assert.ok(names.has('MyStruct'));
        assert.ok(names.has('MyEnum'));
    });

    test('collects #define macros', () => {
        const text = '#define MAX_LEN 100\n#define PI 3.14';
        const names = collectLocalNamesFromText(text);
        assert.ok(names.has('MAX_LEN'));
        assert.ok(names.has('PI'));
    });

    test('collects typed variable declarations', () => {
        const text = `
            int counter = 0;
            double price;
            string label[10];
        `;
        const names = collectLocalNamesFromText(text);
        assert.ok(names.has('counter'));
        assert.ok(names.has('price'));
        assert.ok(names.has('label'));
    });
});

suite('unresolvedSymbolWatcher — buildIncludeAllowlist', () => {
    function makeTmpIncludeDir() {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mql-include-'));
        return { dir, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
    }

    test('extracts function names from .mqh files', () => {
        const { dir, cleanup } = makeTmpIncludeDir();
        try {
            fs.writeFileSync(path.join(dir, 'a.mqh'), `
                void helperA(int x) { return; }
                int compute(double a) { return 0; }
            `);
            const { names } = buildIncludeAllowlist(dir);
            assert.ok(names.has('helperA'));
            assert.ok(names.has('compute'));
        } finally { cleanup(); }
    });

    test('extracts pure declarations (no body)', () => {
        const { dir, cleanup } = makeTmpIncludeDir();
        try {
            fs.writeFileSync(path.join(dir, 'decl.mqh'), `
                void declOnly(int x);
                int anotherDecl(double a, double b);
            `);
            const { names } = buildIncludeAllowlist(dir);
            assert.ok(names.has('declOnly'));
            assert.ok(names.has('anotherDecl'));
        } finally { cleanup(); }
    });

    test('recurses subdirectories', () => {
        const { dir, cleanup } = makeTmpIncludeDir();
        try {
            const sub = path.join(dir, 'Trade');
            fs.mkdirSync(sub);
            fs.writeFileSync(path.join(sub, 'Trade.mqh'), 'void OrderSendDeep() {}');
            const { names } = buildIncludeAllowlist(dir);
            assert.ok(names.has('OrderSendDeep'));
        } finally { cleanup(); }
    });

    test('returns empty allowlist for missing directory', () => {
        const { names } = buildIncludeAllowlist('/nonexistent/path/qweqwe');
        assert.strictEqual(names.size, 0);
    });

    test('produces an mtime-based signature', () => {
        const { dir, cleanup } = makeTmpIncludeDir();
        try {
            fs.writeFileSync(path.join(dir, 'sig.mqh'), 'void s() {}');
            const r = buildIncludeAllowlist(dir);
            assert.ok(r.signature.length > 0);
            assert.ok(r.signature.includes('sig.mqh'));
        } finally { cleanup(); }
    });
});

suite('unresolvedSymbolWatcher — KEYWORDS set', () => {
    test('contains common control-flow keywords', () => {
        for (const kw of ['if', 'else', 'for', 'while', 'switch', 'return', 'sizeof']) {
            assert.ok(KEYWORDS.has(kw), `KEYWORDS missing '${kw}'`);
        }
    });
    test('contains MQL type keywords', () => {
        for (const kw of ['int', 'double', 'string', 'bool', 'datetime', 'void']) {
            assert.ok(KEYWORDS.has(kw), `KEYWORDS missing '${kw}'`);
        }
    });
});

const {
    mapWithConcurrency,
    rangeContainsPosition,
    UnresolvedCodeActionProvider,
    DIAG_SOURCE,
    getBuiltins
} = require('../../src/unresolvedSymbolWatcher');

suite('unresolvedSymbolWatcher — mapWithConcurrency', () => {
    test('preserves input order in output', async () => {
        const items = [10, 20, 30, 40, 50];
        const out = await mapWithConcurrency(items, 2, async (n) => n * 2);
        assert.deepStrictEqual(out, [20, 40, 60, 80, 100]);
    });

    test('runs at most `limit` tasks in parallel', async () => {
        let inFlight = 0;
        let peak = 0;
        const items = [1, 2, 3, 4, 5, 6, 7, 8];
        await mapWithConcurrency(items, 3, async () => {
            inFlight++;
            if (inFlight > peak) peak = inFlight;
            await new Promise(r => setTimeout(r, 5));
            inFlight--;
        });
        assert.ok(peak <= 3, `peak concurrency ${peak} exceeded limit 3`);
        assert.ok(peak >= 2, `peak concurrency ${peak} should reach the limit`);
    });

    test('handles empty input', async () => {
        const out = await mapWithConcurrency([], 4, async () => 1);
        assert.deepStrictEqual(out, []);
    });
});

suite('unresolvedSymbolWatcher — rangeContainsPosition', () => {
    test('returns true for position inside the range', () => {
        const range = { start: { line: 5, character: 2 }, end: { line: 5, character: 10 } };
        assert.strictEqual(rangeContainsPosition(range, { line: 5, character: 5 }), true);
    });
    test('returns false for position before the range start', () => {
        const range = { start: { line: 5, character: 2 }, end: { line: 5, character: 10 } };
        assert.strictEqual(rangeContainsPosition(range, { line: 5, character: 1 }), false);
    });
    test('returns false for position past the range end', () => {
        const range = { start: { line: 5, character: 2 }, end: { line: 5, character: 10 } };
        assert.strictEqual(rangeContainsPosition(range, { line: 5, character: 11 }), false);
    });
    test('returns false on missing range', () => {
        assert.strictEqual(rangeContainsPosition(null, { line: 0, character: 0 }), false);
    });
    test('handles multi-line ranges', () => {
        const range = { start: { line: 2, character: 5 }, end: { line: 4, character: 3 } };
        assert.strictEqual(rangeContainsPosition(range, { line: 3, character: 100 }), true);
        assert.strictEqual(rangeContainsPosition(range, { line: 2, character: 4 }), false);
        assert.strictEqual(rangeContainsPosition(range, { line: 4, character: 4 }), false);
    });
    test('respects endExclusive option at the exact end boundary', () => {
        const range = { start: { line: 5, character: 2 }, end: { line: 5, character: 10 } };
        // Default (inclusive)
        assert.strictEqual(rangeContainsPosition(range, { line: 5, character: 10 }), true);
        assert.strictEqual(rangeContainsPosition(range, { line: 5, character: 10 }, { endExclusive: false }), true);
        // Exclusive
        assert.strictEqual(rangeContainsPosition(range, { line: 5, character: 10 }, { endExclusive: true }), false);
    });
});

suite('unresolvedSymbolWatcher — getBuiltins', () => {
    test('returns same Set instance on repeated calls', () => {
        const a = getBuiltins();
        const b = getBuiltins();
        assert.strictEqual(a, b, 'builtins should be cached');
    });
    test('contains well-known MQL functions', () => {
        const b = getBuiltins();
        assert.ok(b.has('Print'), 'missing Print');
        assert.ok(b.has('OrderSend'), 'missing OrderSend');
        assert.ok(b.has('ArraySize'), 'missing ArraySize');
    });
});

suite('unresolvedSymbolWatcher — UnresolvedCodeActionProvider', () => {
    function makeDiag(source) {
        return { source, range: null, message: '', severity: 3, code: 'unresolved-symbol' };
    }

    test('returns no actions when no matching diagnostics', () => {
        const provider = new UnresolvedCodeActionProvider();
        const actions = provider.provideCodeActions({}, {}, { diagnostics: [makeDiag('other-source')] });
        assert.deepStrictEqual(actions, []);
    });

    test('returns regenerate + restart actions for our diagnostics', () => {
        const provider = new UnresolvedCodeActionProvider();
        const diag = makeDiag(DIAG_SOURCE);
        const actions = provider.provideCodeActions({}, {}, { diagnostics: [diag] });
        assert.strictEqual(actions.length, 2);
        const commands = actions.map(a => a.command.command);
        assert.ok(commands.includes('mql_tools.configurations'));
        assert.ok(commands.includes('clangd.restart'));
    });

    test('marks regenerate as preferred', () => {
        const provider = new UnresolvedCodeActionProvider();
        const diag = makeDiag(DIAG_SOURCE);
        const actions = provider.provideCodeActions({}, {}, { diagnostics: [diag] });
        const regen = actions.find(a => a.command.command === 'mql_tools.configurations');
        assert.strictEqual(regen.isPreferred, true);
    });

    test('attaches the matching diagnostics to each action', () => {
        const provider = new UnresolvedCodeActionProvider();
        const d1 = makeDiag(DIAG_SOURCE);
        const d2 = makeDiag(DIAG_SOURCE);
        const noise = makeDiag('other');
        const actions = provider.provideCodeActions({}, {}, { diagnostics: [d1, noise, d2] });
        for (const a of actions) {
            assert.deepStrictEqual(a.diagnostics, [d1, d2]);
        }
    });

    test('ignores non-matching diagnostic sources', () => {
        const provider = new UnresolvedCodeActionProvider();
        const actions = provider.provideCodeActions({}, {}, {
            diagnostics: [makeDiag('cpptools'), makeDiag('clangd')]
        });
        assert.deepStrictEqual(actions, []);
    });
});

const {
    UnresolvedCodeLensProvider,
    unresolvedByDoc,
    isUnresolvedWatcherEnabled
} = require('../../src/unresolvedSymbolWatcher');

suite('unresolvedSymbolWatcher — UnresolvedCodeLensProvider', () => {
    function fakeDoc(uri) {
        return { uri: { toString: () => uri } };
    }
    function fakeRange(line, col) {
        return { start: { line, character: col }, end: { line, character: col + 4 } };
    }

    test('returns no lenses when the doc has no recorded unresolved entries', () => {
        const doc = fakeDoc('file:///empty.mq5');
        const provider = new UnresolvedCodeLensProvider(() => {});
        assert.deepStrictEqual(provider.provideCodeLenses(doc), []);
    });

    test('emits one CodeLens per unresolved name + line', () => {
        const uri = 'file:///x.mq5';
        unresolvedByDoc.set(uri, [
            { range: fakeRange(10, 4), name: 'foo', kind: 'unresolved' },
            { range: fakeRange(20, 4), name: 'bar', kind: 'unresolved' }
        ]);
        try {
            const provider = new UnresolvedCodeLensProvider(() => {});
            const lenses = provider.provideCodeLenses(fakeDoc(uri));
            assert.strictEqual(lenses.length, 2);
            assert.ok(lenses[0].command.title.includes('foo'));
            assert.ok(lenses[1].command.title.includes('bar'));
            for (const l of lenses) {
                assert.strictEqual(l.command.command, 'mql_tools.configurations');
            }
        } finally { unresolvedByDoc.delete(uri); }
    });

    test('deduplicates repeats of the same identifier on the same line', () => {
        const uri = 'file:///y.mq5';
        unresolvedByDoc.set(uri, [
            { range: fakeRange(5, 4), name: 'foo', kind: 'unresolved' },
            { range: fakeRange(5, 20), name: 'foo', kind: 'unresolved' },
            { range: fakeRange(6, 4), name: 'foo', kind: 'unresolved' }
        ]);
        try {
            const provider = new UnresolvedCodeLensProvider(() => {});
            const lenses = provider.provideCodeLenses(fakeDoc(uri));
            assert.strictEqual(lenses.length, 2, 'two lines, one lens per line');
        } finally { unresolvedByDoc.delete(uri); }
    });

    test('uses a file-level title when kind is "file-dark"', () => {
        const uri = 'file:///z.mq5';
        unresolvedByDoc.set(uri, [
            { range: fakeRange(0, 0), name: '(file)', kind: 'file-dark' }
        ]);
        try {
            const provider = new UnresolvedCodeLensProvider(() => {});
            const lenses = provider.provideCodeLenses(fakeDoc(uri));
            assert.strictEqual(lenses.length, 1);
            assert.ok(/cannot resolve any symbol/i.test(lenses[0].command.title));
        } finally { unresolvedByDoc.delete(uri); }
    });
});

suite('unresolvedSymbolWatcher — MinimalMode and setting policy (issue #81)', () => {
    function makeConfig(values) {
        return {
            get: (key, fallback) => (key in values ? values[key] : fallback)
        };
    }

    test('enabled by default', () => {
        assert.strictEqual(isUnresolvedWatcherEnabled(makeConfig({})), true);
    });

    test('disabled when Diagnostics.UnresolvedSymbols is false', () => {
        assert.strictEqual(
            isUnresolvedWatcherEnabled(makeConfig({ 'Diagnostics.UnresolvedSymbols': false })),
            false
        );
    });

    test('disabled when MinimalMode is true even if Diagnostics.UnresolvedSymbols is true', () => {
        assert.strictEqual(
            isUnresolvedWatcherEnabled(makeConfig({ MinimalMode: true, 'Diagnostics.UnresolvedSymbols': true })),
            false
        );
    });
});

suite('createProperties — clangd diagnostic suppression and MinimalMode (issue #81)', () => {
    function makeConfig(values) {
        return {
            get: (key, fallback) => (key in values ? values[key] : fallback)
        };
    }

    test('CLANGD_BASE_SUPPRESSIONS includes function_definition_not_allowed', () => {
        assert.ok(CLANGD_BASE_SUPPRESSIONS.includes('function_definition_not_allowed'));
    });

    test('shouldSuppressAllClangdDiagnostics is true under MinimalMode or Clangd.SuppressAllDiagnostics', () => {
        assert.strictEqual(shouldSuppressAllClangdDiagnostics(makeConfig({})), false);
        assert.strictEqual(shouldSuppressAllClangdDiagnostics(makeConfig({ MinimalMode: true })), true);
        assert.strictEqual(
            shouldSuppressAllClangdDiagnostics(makeConfig({ 'Clangd.SuppressAllDiagnostics': true })),
            true
        );
    });

    test('buildClangdConfigContent emits Suppress: \'*\' when suppressAll is true', () => {
        const content = buildClangdConfigContent({ suppressAll: true });
        assert.ok(content.includes("Diagnostics:\n  Suppress: '*'"));
        assert.ok(!content.includes('pp_file_not_found'));
    });

    test('buildClangdConfigContent emits the suppression list when suppressAll is false', () => {
        const content = buildClangdConfigContent({ suppressAll: false, suppressions: ['pp_file_not_found', 'function_definition_not_allowed'] });
        assert.ok(content.includes('  Suppress:\n    - pp_file_not_found\n    - function_definition_not_allowed'));
        assert.ok(!content.includes("Suppress: '*'"));
    });

    test('parseClangdSuppressions ignores wildcard * entries when switching back from suppressAll', async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mql-clangd-parse-'));
        try {
            const scalarFile = path.join(tmpDir, 'scalar.clangd');
            fs.writeFileSync(scalarFile, "Diagnostics:\n  Suppress: '*'\n", 'utf8');
            assert.deepStrictEqual(await parseClangdSuppressions(scalarFile), []);

            const listFile = path.join(tmpDir, 'list.clangd');
            fs.writeFileSync(listFile, "Diagnostics:\n  Suppress:\n    - '*'\n    - custom_diag\n    - \"*\"\n    - *\n", 'utf8');
            assert.deepStrictEqual(await parseClangdSuppressions(listFile), ['custom_diag']);
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    test('parseClangdSuppressions does not leak CompileFlags.Add entries after scalar Suppress: \'*\' without ClangTidy', async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mql-clangd-parse-'));
        try {
            const file = path.join(tmpDir, '.clangd');
            fs.writeFileSync(file, [
                'Diagnostics:',
                "  Suppress: '*'",
                'CompileFlags:',
                '  Add:',
                '    - -Wno-everything',
                ''
            ].join('\n'), 'utf8');
            assert.deepStrictEqual(await parseClangdSuppressions(file), []);
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    test('parseClangdSuppressions strips inline # comments and quotes before wildcard check and exits on non-list lines', async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mql-clangd-parse-'));
        try {
            const file = path.join(tmpDir, '.clangd');
            fs.writeFileSync(file, [
                'Diagnostics:',
                '  Suppress:',
                "    - '*' # silence all",
                '    - "custom_code" # keep me',
                '    - plain_code',
                '  UnusedIncludes: None',
                '  Add:',
                '    - -Wno-everything',
                ''
            ].join('\n'), 'utf8');
            assert.deepStrictEqual(await parseClangdSuppressions(file), ['custom_code', 'plain_code']);
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });
});
