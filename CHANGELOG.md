# Changelog

## 1.6.4

### Fixes

- **The generated `.auto.mqh` stayed open as a tab next to the source** (seen in the #83 screenshots): a generated file that was already open in a tab suppressed the redirect entirely, and with the editor preview disabled the real source opened next to it instead of replacing it. Whether the file was open no longer matters (the cursor position tells a navigation from an intentional open), a leftover tab is closed after the redirect unless the user pinned it, and the source opens in preview mode only when `workbench.editor.enablePreview` is on, like VS Code's own Go to Definition. Overloads are resolved by parameter count.
- **Go to Definition jumped to the wrong line after editing the file**: the generated auto-forwards header was only refreshed by *MQL: Create Configuration* and by `#include` regeneration (never in Minimal Mode), so its `#line` numbers lagged behind the source after edits. Two fixes: saving an entry-point `.mq4`/`.mq5` now refreshes its header (one scan, written atomically only on change, also in Minimal Mode), and while the file is open the redirect looks the definition up in the editor buffer, so even unsaved edits land on the right line. (refs #83)

## 1.6.3

### Fixes

- **Go to Definition flashed the generated `.auto.mqh` before showing the source**: the redirect now reacts to the cursor placement that follows the navigation instead of a timer, so the generated file is normally replaced before it is painted. (refs #83)
- **Globals of a standard `ENUM_*` type did not resolve above their definition** (for example `ENUM_TIMEFRAMES tfsPer[21]` used in an earlier function): they now get an `extern` forward like the built-in types. (refs #83)

## 1.6.2

### Features

- **Outline option `mql_tools.Outline.ShowFunctionReturnTypes`** (default `true`): hide the return type next to each function, optionally together with the parameter list, so the description column stays empty. (refs #83)

### Fixes

- **Go to Definition still opened the generated `.auto.mqh`**: VS Code fires the active-editor event before it places the cursor on the navigation target, so the redirect saw the cursor on line 0 and did nothing. The cursor is now read a tick later. Verified with a new real-VS-Code integration test (`npm run test:integration`, also run in CI). (refs #83)
- **Globals used above their definition did not resolve**: MQL allows a function to use a file-scope variable that is defined further down; clang then reported an undeclared identifier and dropped the whole statement, which also broke Go to Definition for the other names on that line (for example `checktime` next to `tfsSecs`). The auto-forwards header now declares every built-in-type global as `extern`. (refs #83)
- **Outline jumped back to Macros with Follow Cursor**: macros anywhere in the file are collected, so the **Macros** group spanned most of the file and shadowed the function under the cursor. Plain symbols now take precedence over the groups. (refs #83)
- **`input group "..."` swallowed the next declaration**: clang errored on the bare string and skipped to the next semicolon, so the input right below a group line was unknown. The compat header turns group lines into a harmless declaration. (refs #83)

## 1.6.1

### Changed

- **Stable release**: the fixes and options of 1.6.0 (pre-release) are now available on the stable channel: **Go to Definition** follows `#line` out of the generated auto-forwards file, the Outline lists all inputs, properties, macros and functions, and the new `mql_tools.Outline.GroupEventHandlers` and `mql_tools.Outline.ShowFunctionParameters` settings are available to everyone. No code changes since 1.6.0. (refs #83)

## 1.6.0 (pre-release)

### Features

- **Outline option `mql_tools.Outline.GroupEventHandlers`** (default `true`): turn it off to list `OnInit`, `OnTick` and the other predefined handlers as normal top-level functions instead of one **Event Handlers** group. (refs #83)
- **Outline option `mql_tools.Outline.ShowFunctionParameters`** (default `true`): turn it off to show only the return type next to each function. (refs #83)
- **Outline Follow Cursor tip and parameter hint note in the README**: the Outline tracks the function under the cursor once *Follow Cursor* is enabled, and the grey parameter names inside calls are clangd inlay hints, not the Outline. (refs #83)

### Fixes

- **Go to Definition no longer leaves you in `.mql-auto-forwards/*.auto.mqh`**: clangd ignores the `#line` directives when it reports locations, so until its background index covered the entry file, the definition resolved to the generated forward declaration. The extension now follows the nearest `#line` directive when such a file opens and shows the real `.mq4`/`.mq5` source instead. The README no longer claims that clangd honors `#line`. (refs #83)
- **Outline dropped a `#property` line**: a value-less line such as `#property indicator_chart_window` consumed the newline and swallowed the next `#property` into its value, so 19 properties showed as 18. (refs #83)
- **Outline missed `input` variables**: inputs of any type (user-defined enums such as `enT3Type`, `ENUM_APPLIED_PRICE`, `ENUM_TIMEFRAMES`) and the `input (name = "...") bool x` attribute form are now listed. (refs #83)
- **Outline missed functions with non-built-in return types**: `ENUM_TIMEFRAMES StringToTF(string tf){}`, `CFoo* Make()` and user struct return types are now listed. Statements such as `return Foo(x);` are not mistaken for functions. (refs #83)
- **Outline showed truncated or wrong function parameters**: the parameter list is now read up to the matching parenthesis, so multi-line lists and defaults such as `= (int)true` or `= MathAbs(-1.5)` are complete. (refs #83)
- **Outline function ranges broke on braces inside strings**: `Print("{")` made a function end too early or too late, which also hurt Follow Cursor and breadcrumbs. Braces in string and char literals are now ignored. (refs #83)
- **Outline macros**: plain `#define` constants and function-like macros now share one **Macros** group (previously a separate **Macro Functions** group), and indented or `# define` directives are recognized. (refs #83)

## 1.5.0 (pre-release)

### Features

- **Minimal / navigation-only mode (`mql_tools.MinimalMode`)** (#81): single switch (default `false`) for users who only want Outline, MQL syntax highlighting, and Go to Definition via `clangd`. Disables all background jobs and extension diagnostics immediately (startup/save/typing MetaEditor checks, lightweight diagnostics, on-save unresolved-symbol watcher, automatic `compile_commands.json`/`.clangd` regeneration, activation debug-artifact sweep, Wine startup check, startup migrations, and automatic Welcome page popup) while keeping manual commands available. When `MQL: Create configuration` runs under Minimal Mode — or with the new standalone `mql_tools.Clangd.SuppressAllDiagnostics` setting — it writes `Diagnostics: Suppress: '*'` into `.clangd` (bypassing `PreserveSuppressions`) so `clangd` emits no squiggles while preserving Go to Definition.
- **Granular opt-outs for startup checks and unresolved-symbol watcher** (#81): added `mql_tools.CheckOnStartup` (default `false`) and `mql_tools.Diagnostics.UnresolvedSymbols` (default `true`).

### Changed

- **Startup MetaEditor syntax check is now opt-in (`mql_tools.CheckOnStartup`, default `false`)** (#81): previously the extension ran one unconditional MetaEditor syntax check on VS Code window startup when an MQL file was open or activated, even with `CheckOnSave` and `AutoCheck` off. Existing users who want a startup check before their first save can opt back in by setting `"mql_tools.CheckOnStartup": true`.

### Fixes

- **False positive in `mql-lightweight(assignment-in-condition)` on single-line `if`/`while` statements** (#81): condition matching previously used a greedy regex that spanned across the closing parenthesis into statements later on the same line (e.g. `if(cond) Foo(); bar = true; Baz()`). Condition extraction now uses balanced-parenthesis scanning with literal masking, reports only the `if(...)`/`while(...)` clause itself, handles multiple `if`/`while` clauses per line, honors the documented double-parenthesis opt-out `if ((x = expr))`, and recognizes standalone `<`/`>` comparisons (such as `if ((handle = FileOpen(...)) > 0)`).
- **Microsoft C/C++ setting schema alignment** (#81): `MQL: Create configuration` now writes lowercase `"disabled"` (instead of `"Disabled"`) to `C_Cpp.intelliSenseEngine`, matching the current `ms-vscode.cpptools` schema and avoiding Settings validation mismatches.
- **Clangd `function_definition_not_allowed` suppression and wildcard handling** (#81): added `function_definition_not_allowed` to the default `.clangd` suppression list, fixed `parseClangdSuppressions` so scalar `Suppress: '*'` and wildcard entries with inline comments cannot leak into merged suppression lists, and made `MQL: Report Noisy Diagnostic` treat wildcard `'*'` as already suppressed instead of rewriting invalid unquoted `- *` YAML.
- **Live cleanup when disabling diagnostics** (#81): turning off `mql_tools.Diagnostics.Lightweight`, `mql_tools.Diagnostics.UnresolvedSymbols`, or enabling `mql_tools.MinimalMode` now clears existing diagnostics, wavy underlines, CodeLenses, and pending timers immediately — and prevents in-flight background MetaEditor checks from repopulating Problems after `MinimalMode` is enabled.

## 1.4.1 (pre-release)

### Fixes

- **Syntax checks no longer force the Output panel open** (#79): only a manually started check or compile now reveals the MQL Output channel, and a new setting `mql_tools.Compile.ShowOutputPanel` (default: on) lets you keep the panel closed even then. Background syntax checks (`CheckOnSave`, `AutoCheck`, the startup check) never open the panel: they keep writing the full log to the channel and reporting diagnostics in the Problems panel, so you can open *View → Output → MQL* yourself whenever you want the details. Log content and diagnostics are unchanged. The non-Wine spawn diagnostics of *Compile and Open Terminal* honor the same setting; the auto-attach INI dump from the standalone *Open Trading Terminal* command still opens the panel as before.

## 1.4.0 (pre-release)

### Fixes

- **"Compile MQL file using script" compiles through the MetaEditor UI again** (#77): MetaTrader reloads a running EA or indicator only after a compile made inside MetaEditor; a command-line compile rewrites the `.ex4/.ex5`, but the charts keep running the previous build. The command still starts with the command-line compile that fills the Problems panel, and now opens the file in MetaEditor and presses Compile (F7) there afterwards, as the original MQL Tools extension did. MetaEditor is single-instance, so a running MetaEditor gets the file as a new tab instead of a second window; the compile key is only sent after that hand-over finished (briefly delayed while a modifier key is held, sent anyway afterwards), so a tab with the same file name from another folder is never compiled instead. The window stays open for the final compile log, and only if its launch pulls the focus away from VS Code is the focus handed back. The key is posted to the window (no simulated keystrokes, no activation), so the compile also runs while MetaEditor sits behind other windows. If the binary is not rewritten afterwards, the Output channel and a warning say so. Windows only: non-Windows hosts without Wine keep the command-line behaviour, and under Wine the `CompileListenerService` remains the way to reload EAs.

## 1.3.0 (pre-release)

### Features

- **Chart layout — works on Wine / Linux / macOS** via a one-time terminal service (`files/ArrangeLayoutService.mq5`): the extension computes the layout and the service executes the window moves inside MT5, so docked charts tile under Wine too. All layout math stays in the extension; the service is a thin executor talking over `MQL5/Files/mql_clangd_arrange/` flag files. Multi-monitor presets work (monitors numbered left-to-right); targets the terminal configured via `Include5Dir` (a preset's `mt5Path` is Windows-only).
- **Chart layout — target a specific MT5 instance**: with several `terminal64` terminals running (one install per broker/account), the arrangement no longer blindly targets the first one. Each preset accepts an optional `mt5Path` (full path to that install's `terminal64.exe`) pinning it to one terminal — if that terminal is not running, the run errors instead of rearranging a different instance. Without a pin, the only running instance is targeted automatically; when several run, a picker lists each one (window title with broker + active chart, exe path, PID) so you choose which to arrange, and a follow-up notification offers a ready-to-paste `"mt5Path"` snippet to pin the preset for next time. The visual editor has an **MT5 terminal** field per preset and round-trips the pin on save.

### Fixes

- **Wine service — robust against current MT5 builds** (verified live on build 6230): docked charts are wrapped in an MDI child frame (`view → frame → MDIClient`), so the service now resolves and moves the **frame**, not the inner `CHART_WINDOW_HANDLE` view (which left frames behind and made MT5 re-tile). Timeframes publish as minutes (`PeriodSeconds`) instead of raw `ENUM_TIMEFRAMES` codes, the terminal window is resolved via `GA_ROOTOWNER` (a floating first chart can no longer be mistaken for the terminal), and concurrent arranges on the same service directory are serialized. A missing `state.txt` refresh after the main move now aborts with a clear error instead of planning with a stale MDI size.
- **Chart layout** — `${workspaceFolder}` in `Include5Dir` is expanded before locating the Wine service files; new presets from the visual editor's *+ New* no longer show `undefined` in the MT5 terminal field.

## 1.2.1

### Changed

- **Welcome page**: the *Run Backtest* tab is temporarily replaced by a new **Arrange Charts** tab introducing the chart-layout presets, the status-bar button and the visual preset editor (including an *Arrange Charts now* button that runs the command directly and a screenshot of the visual editor). The backtest tab partial stays in the repo for a later return.

## 1.2.0 (pre-release)

### Features

- **Visual chart-layout editor**: New `MQL: Edit Chart Layout Presets (Visual)` command (also reachable as *Configure presets visually…* at the bottom of the Arrange MT5 Charts picker) opens a webview where you paint layout grids instead of hand-writing `areas` JSON. Pick a palette token — a timeframe, empty, or a custom region name — and drag across cells to fill rectangles; right-click resets a cell. The docked and floating groups are separate cards with monitor/gap fields, live region validation (non-rectangular spans turn red), a per-grid mode hint (timeframe-match vs order-fill), and a read-only `settings.json` preview. **Save to Settings** writes the full normalized preset list to settings — if a workspace-level override is active, the editor asks (once per session) whether to write workspace or user settings, so the saved list is the one that takes effect; **Apply Now** saves and then runs the arrangement for the selected preset, reporting the result inside the panel (and staying disabled while the preset has a non-rectangular region). The editor reuses the command's normalization and PowerShell worker, so it cannot drift from `Arrange MT5 Charts` behavior.
- **Daily/Weekly/Monthly timeframe aliases**: D1/W1/MN1 undocked MT5 charts carry their long names in the window title, so the worker now accepts `Daily`/`Weekly`/`Monthly` in `areas` templates (and matches chart titles) alongside the short codes, and the arrangement result lists template regions that found no chart as `[missing: W1, …]`. The visual editor treats both spellings as timeframes (green timeframe-match hint) and always saves the canonical short form — typing `Daily` in the custom-token box paints `D1` and says so.

### Fixes

- **Chart layout worker — docked charts no longer overlap**: the invisible-border compensation (which makes floating top-level chart edges land flush on their cells) was also applied to docked MDI children, where `MoveWindow` uses parent-client coordinates with no frame — adjacent cells overlapped by twice the border width. Docked children now get zero insets (detected via `WS_CHILD`); floating charts keep the compensation. Timeframe-match mode also no longer places the same chart twice when two region names normalize to the same timeframe (`D1` + `Daily`): already-placed charts are excluded, and a region without an unused match is reported as missing.
- **Visual editor — presets are saved faithfully**: legacy `rows`/`cols` presets load verbatim (no more silent truncation to the editor's 12×16 size cap, and no re-shaping into `areas` that shifts cell geometry at `gap > 0`) and keep their exact shape until you edit that grid; custom region names containing spaces or `|` are rejected instead of silently splitting into multiple cells/rows on reload.

## 1.1.64 (pre-release)

### Fixes

- **Palette command that did nothing**: `MQL: Report noisy diagnostic` was contributed in `package.json` but never registered, so it failed with "command not found". It works now: put the cursor on a squiggle and either suppress the clangd flag in the workspace `.clangd` (`Diagnostics.Suppress`) or copy a ready-to-paste report for a GitHub issue. A `.clangd` file saved with a UTF-8 BOM is handled correctly (the block is found and updated instead of being duplicated), and the opposite case, `Insert Watch Annotation` (registered but not contributed), is in the palette as well.
- **Quick fixes stopped working**: the code action provider extracted into `src/codeActionProvider.js` no longer imported `vscode`, so every quick fix (`Declare 'x' as …`, `Did you mean …`, `Insert entry point 'OnTick()'`, …) failed with a `ReferenceError` the moment VS Code asked for actions. Nothing caught it because no test exercises the provider and `no-undef` is off. The import is back and a smoke check loads the provider against all quick-fix families.
- **Version migrations misfired**: `activate()` looked the extension up as `ngsoftware.mql-tools`, the id from before the rename. `currentVersion` was therefore `undefined`, which turned the version-change guard into an always-true check for existing installs: the `.clangd` duplicate `-c` migration re-ran on every activation and the stored version was reset to `undefined` each time, while the version-gated 1.0.x CreateProperties migration could never match. The id is now taken from the running extension, so the guard compares real versions again.
- **Background checks no longer format or save every document**: check-on-save, auto-check and the startup check ran `FixFormatting()` + `saveAll` before compiling, so a background run rewrote the active buffer and saved every other dirty document (firing their save hooks). Format and saveAll now run only for user-invoked commands. Check-on-save and the startup check read the file that is already on disk, so they need no write at all; auto-check after typing saves the edited document itself, because MetaEditor only checks what is on disk. The auto-check also compiles the document the user edited (captured when the change event fired), not whichever editor is active when the debounce fires; if that document was closed in between, the check is skipped instead of compiling an unrelated file.
- **Extension host crash on a failed process launch**: `startBacktest()` and the `hh.exe` fallback in offline help spawned children without an `'error'` listener. A moved or blocked executable raised an uncaught exception instead of a message. `startBacktest()` now reports the failure, shows it and cleans up its running-test entry; the help fallback reports the launch failure the same way.
- **Zombie backtest monitor after a failed launch**: when the MT5 terminal failed to start asynchronously, the monitor kept polling for a terminal that never existed until its 10 minute timeout, and a retry during that window ran against that stale monitor. The monitor is cancelled as soon as the launch failure arrives. This covers the native Windows launch and the Wine launcher: a Wine spawn failure also drops the running-test entry and cancels the monitor now.
- **Missing translations**: Czech and Hungarian rendered the raw `%mql_tools.configuration.Portable4.description%` key in Settings. Added, and obsolete keys were removed from all 15 NLS files.
- **Leftover debug-build files**: aborted debug sessions left `*.mql_dbg_build.*` sources and binaries in the workspace. They are swept once at activation (best-effort, never blocks startup) and are gitignored now.
- **clangd restarted after every compile**: each compile ended with a `clangd.restart`, a 1 second wait and a synthetic space insert/delete in every visible MQL editor. That disturbed typing and undo state, and a plain compile never changes `compile_commands.json` or `.clangd`. The restart now happens only when those inputs actually changed (and identical files are no longer rewritten).
- **Startup checks blocked on fixed timers**: the migration check, the startup auto-check and signature help registration waited fixed 2-3 second timers that were never cleaned up. They now fire on real events (workspace change, first active MQL editor) with a cap, dispose their triggers, and signature help works immediately.
- **Settings that could launch programs in untrusted workspaces**: `untrustedWorkspaces` now declares `restrictedConfigurations` for every executable/path setting (MetaEditor and Terminal dirs, include dirs, Wine binary, backtest paths, node path).
- **Small leaks**: the `mql_tools.context` write removed (the setting does not exist, so the update was a silent no-op); `autoCheckDocVersions` entries are dropped when documents close; the MetaEditor and lightweight diagnostic collections plus the output channel are disposed on shutdown.
- **Every Wine log line appeared twice**: the Wine helpers routed their messages through the shared logger and, in addition, appended them to the same output channel directly. The duplicate appends are gone. Late log writes after the channel was disposed no longer throw either, and a rejected background auto-check or startup check is logged instead of surfacing as an unhandled promise rejection.

## 1.1.63

### Features

- **Grouped Outline tree**: The Outline (`Ctrl+Shift+O`), Breadcrumbs, and Go to Symbol now collapse the flat preprocessor and input clutter into named group nodes — **Properties**, **Includes**, **Imports**, **Macros**, **Inputs**, and **Event Handlers** — each showing its member count. A group appears only when it has members, and its range spans its children so Breadcrumbs and "reveal in outline" resolve to the group. The **Event Handlers** group collects the predefined MQL5 handlers (`OnInit`, `OnTick`, `OnDeinit`, `OnTimer`, `OnTrade`, `OnChartEvent`, `OnCalculate`, `OnStart`, `OnBookEvent`, `OnTester*`, …); ordinary functions — including user helpers that merely start with `On` — stay at the top level (functions are navigated most, so they remain one expand away). Enums and classes/structs also stay top-level; class methods nest under their class as before.

  Refinements:
  - **Inputs nested by `input group` sections**: When the source uses `input group "Name"` directives, inputs are nested under one sub-node per section — mirroring the section separators shown in the MT5 inputs/optimization dialog. Inputs declared before the first section sit directly under **Inputs**; the group total still counts every input. Files without section directives keep a flat input list.
  - **Function-like macros split out**: `#define` constants stay in **Macros**; function-like macros (`#define MAX(a,b) …`, where `(` immediately follows the name) move to a separate **Macro Functions** group and show their parameter list. An object-like macro with a parenthesised value (`#define X (1+2)`) is correctly left as a constant.
  - **Alphabetical child sort (opt-in)**: New `mql_tools.Outline.SortGroupChildren` (default `false`) sorts each group's children by name — handy for long Includes/Inputs lists. Off keeps source order. Takes effect only under the Outline view's default _Sort By: Position_ mode (VS Code's own _Sort By: Name/Type_ overrides it).

## 1.1.62

### Fixes

- **Outline duplicates and broken Breadcrumbs** (#65): Every function appeared twice in the Outline (`Ctrl+Shift+O`) and clicking a function in Breadcrumbs jumped to the end of the _previous_ function.

  Fixes: `stripMQLComments()` now blanks `//` and `/* */` content (preserving newlines) before all symbol regexes run; `\s` is replaced with `[ \t]` (horizontal whitespace only) in every leading `^\s*` and inter-token `\s+`/`\s*` to prevent the newline-jump bug; enum braceCount initialised correctly at `0`.

## 1.1.61

### Features

- **Arrange MT5 Charts**: New `MQL: Arrange MT5 Charts` command and status-bar button tile open MT5 chart windows into named layout presets (`mql_tools.ChartLayout.Presets`). Each preset grids **docked** charts inside the terminal on a chosen monitor, and optionally tiles **undocked** charts onto another monitor. Grids are uniform `rows×cols` or a CSS `grid-template-areas` template for spans (a chart wider or taller than the rest). Naming the cells after timeframes (`M5`, `H1`, …) places charts by timeframe, bound to the active chart's symbol. Extra charts beyond a grid are minimized. Windows-only. Full guide: `docs/chart-layout.md`.

## 1.1.60

### Features

- **Backtest launch-args diagnostics**: The output channel and watchdog notification now show the actual arguments passed to `terminal64.exe` (e.g. `/config:... /portable`), so you can confirm whether the `/portable` flag was applied for portable MT5 setups without guessing. Args are logged on both the native Windows and Wine launch paths (parity), arguments containing spaces are quoted so `/config:C:\Path With Spaces\...` reads as one token, and `launchArgs` is returned in the `startBacktest` diagnostics (#63).

## 1.1.59

### Features

- **LiveLog auto-update prompt**: The `LiveLog.mqh` in the user's `Include/` folder is the copy the EA compiles against, but updating the extension refreshes only the bundled template (`files/LiveLog.mqh`) — so prior LiveLog fixes silently never reached users who had already installed the library. When a LiveLog tail starts and the file already exists, its `#property version` is now compared against the bundled version; if the bundle is newer the watcher offers a one-click re-deploy (`installed X → Y`) and then prompts to recompile (F7). Declining, a matching version, or an unparseable version leaves the working copy untouched (non-fatal). Detection relies on `#property version` being bumped on each `LiveLog.mqh` change (refs #60).

## 1.1.58

### Features

- **LiveLog common-folder mode for strategy-tester runs**: Tester agents write to their own sandbox (`Tester/Agent-*/MQL5/Files/`), so backtest runs were invisible to the live watcher. New opt-in `#define LIVELOG_COMMON` (before `#include <LiveLog.mqh>`) routes the log to the shared common data folder (`%APPDATA%\MetaQuotes\Terminal\Common\Files\LiveLog.txt`), used by both the terminal and all tester agents — one real-time file for live charts and backtests. The `FILE_COMMON` flag is applied to both `FileOpen` calls and the rotation `FileMove`. Default behavior unchanged (closes #60).
- **Watcher log mode `LiveLog (Common/Tester)`**: The `MQL: Switch Log Tail Mode` Quick Pick gains a third mode tailing the common-folder `LiveLog.txt`. The common path is resolved from `%APPDATA%` on Windows — valid in portable mode too (portable moves the data folder, not the common folder) — or inside the Wine prefix (`drive_c/users/<user>/AppData/Roaming/...`) on Linux/macOS when `mql_tools.Wine` is enabled. Unlike the data-folder LiveLog mode, the common file is never truncated on start — concurrent writers hold open handles positioned at the old EOF — the tail begins at the current end of file instead. The LiveLog.mqh install prompt now covers both LiveLog modes (previously data-folder mode only).

### Fixes

- **LiveLog concurrent-writer clobbering**: Each chart including `LiveLog.mqh` holds its own file handle and only seeked to the end once at init, so two writers could write at the same offset and overwrite each other (observed torn lines like `2026.06.112026...`). `LiveLogWrite` now re-seeks to `SEEK_END` before every write, which also keeps the rotation size check accurate when other writers extend the file (refs #60).

## 1.1.55

### Features

- **Backtest launch behavior settings**: Two new tri-state settings control the `[Tester]` section of the generated `tester.ini`. `mql_tools.Backtest.VisualMode` (`true`/`false`/`null`, default `null`) forces `Visual=1`/`Visual=0` for visual chart testing; `mql_tools.Backtest.KeepTerminalOpen` (default `null`) writes `ShutdownTerminal=0` so MT5 stays open after the run (`false` writes `ShutdownTerminal=1`). With the `null` default the EA's INI value is left untouched. Keys are replaced case-insensitively when present, or injected directly under `[Tester]` when absent. Applies to both native Windows and Wine launch paths. Note: a terminal left open can block the next launch, since MT5 allows one instance per data folder.
- **Configurable backtest monitor timeout**: New setting `mql_tools.Backtest.MonitorTimeoutMinutes` (default `10`, clamped to a 1-minute floor) replaces the hard-coded 10-minute monitoring limit. The timeout warning now reports the configured duration and points to the setting. Only the VS Code progress notification stops at timeout — the MT5 test keeps running. Increase for visual-mode or multi-year runs.

## 1.1.54

### Features

- **Backtest startup watchdog**: New setting `mql_tools.Backtest.StartupGraceSeconds` (default `45`, clamped to a 5s floor) detects when MT5 launches but never writes to the Strategy Tester agent log directory. After the grace period elapses with no tester-log activity, a warning notification surfaces with the resolved terminal path, the written `tester.ini` path, and the watched agent log directory, plus **Show Output** and **Cancel Backtest** actions. Polling continues after the warning so the run can still complete or be cancelled. The four diagnostic paths are now logged at launch on the native Windows path as well (previously Wine-only) and returned as diagnostics from `startBacktest` (refs #49, #58).
- **Backtest multi-INI / MT5-generated configs**: The backtest runner now treats any `*.ini` directly in the EA folder as a tester config rather than requiring the literal `tester.ini`. A single `.ini` is used silently; multiple `.ini` files trigger a Quick Pick with `tester.ini` surfaced as the default. Lets MT5-tester-generated files like `MyEA_v1.0.EURUSD.M15.20260201_20260430.100.ini` be dropped into the EA folder without renaming (refs #47, #52).
- **Backtest manual symbol entry**: `promptForSymbol` Quick Pick now includes a `$(edit) Enter symbol manually…` sentinel item that opens an input box, so broker-specific symbols (`USDJPY.pro`, `EURUSDm`, …) can be typed even when historic logs or `tester.ini` already contribute discovered symbols (refs #48, #59).
- **Backtest compact date input**: `parseMqlDate` now accepts the compact `YYYYMMDD` form used in MT5 tester INI filenames in addition to dotted `YYYY.MM.DD`. Dates are normalized to the dotted form before being written to `tester.ini`. Input-box prompts and silent-mode error messages mention both forms. `normalizeMqlDate` passes non-string values through unchanged to avoid a `TypeError` on numeric date params (closes #51, refs #57).

### 1.1.53

### Features

- **Auto Version Bump on Compile**: Two new settings let you automatically increment version numbers every time you compile:
  - `mql_tools.Compile.AutoVersionBump` — when enabled, bumps the minor segment of `#property version "X.YZ"` before each compile (e.g. `"6.01"` → `"6.02"`). Leading zeros are preserved (`"1.09"` → `"1.10"`).
  - `mql_tools.Compile.VersionConstantNames` — array of `const string` variable names whose value should also be bumped (e.g. `["EA_VERSION"]`). Matches patterns like `const string EA_VERSION = "6.01";` and `string const EA_VERSION = "6.01";`.

  The bump runs after files are saved but before MetaEditor is invoked, so the compiled `.ex5`/`.ex4` always reflects the new version. Changes are applied via VS Code's `WorkspaceEdit` for open documents (preserving undo history), or written directly to disk for closed files. Each bump is logged to the output channel.

## 1.1.52

### Features

- **CPU Architecture Selection for MQL5**: New setting `mql_tools.Compile.CpuArchitecture` (`default` | `x64` | `avx` | `avx2` | `avx512`) lets you compile EX5 files using AVX/AVX2/AVX512+FMA3 instruction sets directly from VS Code. When a non-default architecture is selected, the extension creates a temporary `.mqproj` project file with the `cpu_architecture` key and compiles via that project — no global MetaEditor settings are modified. The architecture is shown in the compile log (e.g. `[AVX2]`). Only affects MQL5; MQL4 is unchanged. Non-default choices produce binaries that will not load on CPUs lacking the required instructions (issue #55).

## 1.1.51

### Features

- **Install CompileListenerService Command**: Added a new command `MQL: Install Compile Listener Service` (`mql_tools.installCompileListenerService`) and UI button on the Welcome page to automatically copy `CompileListenerService.mq5` to the `MQL5/Services/` folder.

### Bug Fixes

- **CompileListenerService Multiple Charts**: `CompileListenerService.mq5` has been refactored to apply the template to _all_ open charts running the specified EA instead of returning early and only updating the first one it finds.

## 1.1.49/50

### Features

- **CompileListenerService for MT5**: New companion service `files/CompileListenerService.mq5` (true `#property service` with `OnStart`/`Sleep` loop, runs independently of charts). Polls `MQL5/Files/COMPILEFLAGS/<EA>.flag` once per second, deletes the flag, locates the chart running the named EA, and calls `ChartApplyTemplate("<EA>.tpl")` to reload it. Configure via the `expertNames` input (comma-separated; whitespace trimmed) and `showDebugOutput`. Pairs with the post-compile task hook above to close the Wine/macOS reload gap (refs #41, #45).

## 1.1.47/48

### Bug Fixes

- **Same-file forward use broke Go to Definition**: Calling a function defined later in the same `.mq4`/`.mq5` made clangd treat the call as undeclared (C/C++ semantics), so hover fell back to a textual "Local Function" hint. The auto-forwards header is now also `-include`d into the entry-point's own `compile_commands.json` entry.

### Features

- **On-save unresolved-symbol watcher**: After saving a `.mq4`/`.mq5`/`.mqh`, every call clangd cannot resolve gets a wavy underline, a CodeLens above the line (`💡 Unresolved: <name> — click to fix`), and a `Hint` diagnostic that keeps the Problems panel clean. Click the CodeLens or hit `Ctrl+.` to run **Regenerate MQL configuration** or **Restart clangd**. MQL built-ins, names declared in `Include/*.mqh`, and local symbols are filtered out. A canary probe surfaces a file-level CodeLens when clangd cannot resolve any symbol in the file (missing `compile_commands.json` entry, parse failure, etc.).

## 1.1.46

### Features

- **Auto-forwards for parent-defined symbols**: clangd parses each translation unit once, top-down, so a `.mqh` header can never see function definitions whose bodies live in the parent `.mq4`/`.mq5` it is included from. `MQL: Create Configuration` now scans every entry-point `.mq5`/`.mq4` for top-level function definitions and emits a generated `<workspace>/.mql-auto-forwards/<basename>.<hash>.auto.mqh` containing one forward declaration per function (where `<hash>` is a short hash of the entry-point path to prevent name collisions, e.g. between `Experts/Main.mq5` and `Indicators/Main.mq5`). The file is injected via `-include` ahead of all sibling headers in `compile_commands.json`, so every `.mqh` in the chain transparently sees the parent's API — completion, hover, and Go to Definition all work without any per-symbol user action. `#line` directives in the generated file keep Go to Definition jumping straight to the real `.mq4`/`.mq5` source location. Default arguments are stripped from the forward declarations to avoid MQL5's "default argument redefined" error at compile time.

### Bug Fixes

- **Header Compilation Crash (regression)**: Fixed `a.detectWorkspaceMqlVersion is not a function` thrown when compiling `.mqh` files. A circular `require` between `compileTargetResolver.js` and `createProperties.js` left the resolver holding a stale empty exports reference; the call site now lazy-loads `createProperties` to break the cycle (fixes #42).
- **Go to Definition broken when include directive case differs from disk**: On case-insensitive filesystems (Windows, default macOS), an `#include` directive whose casing did not match the on-disk filename produced a `compile_commands.json` entry with the directive's casing. clangd looks up entries by the URI VS Code provides (disk case), so the lookup missed, the header was parsed as a standalone TU, and symbols defined in sibling/parent files appeared unresolved. Resolved include paths are now canonicalized to actual on-disk casing via `fs.realpathSync.native`.

## 1.1.45

### Features

- **Post-compile task hook**: New `mql_tools.Compile.RunTaskOnSuccess` setting runs a named VS Code task (defined in `.vscode/tasks.json`) after every successful compile. Useful for triggering EA-reload workflows on Wine/macOS — e.g. write a flag file that an MT5 Service watches, so it can reload the freshly compiled EA via `ChartApplyTemplate()` without restarting the terminal. Task variables like `${fileBasenameNoExtension}` are resolved by VS Code against the active editor at task run time, so one task definition can serve all EAs. Leave the setting empty (default) to disable (refs #41).

## 1.1.44

### Bug Fixes

- **Lightweight diagnostics false positives in comments**: The `mql-lightweight` checks for `assignment-in-condition` and `unnecessary-semicolon` no longer parse `=` or `};` characters inside line/block comments as code (fixes #39).

## 1.1.43

### Features

- **Configurable TradeReportServer location**: New `mql_tools.Backtest.ServerDir` setting overrides the default `<MQL5 data folder>/Tools/TradeReportServer` location. Supports `${workspaceFolder}`, `~`, and relative paths. Resolved path is validated (`package.json` + `src/index.js`) before launch, with a clear error and a one-click action to open the setting when the package folder is missing.

### Bug Fixes

- **Header Compilation Crash**: Fixed a critical `TypeError: a is not a function` error that occurred when compiling `.mqh` files. This was caused by a circular dependency in the extension's module loading (fixes #36).
- **Legacy Compile Targets**: Automatically migrates legacy string-based compile targets to arrays to prevent `.map is not a function` errors when resolving header dependencies.
- **Compile Target Type Guard**: `getCompileTargets` now validates the stored value type — arrays are returned as-is, legacy strings are wrapped, and any other unexpected type emits a console warning and returns `null` instead of silently producing a malformed value.

### Behavior Changes

- **Headers without a compile target are no longer compiled standalone**: Previously, syntax-check on save (`CheckOnSave`) would fall back to compiling the `.mqh` file directly when no `.mq4`/`.mq5` target was mapped. MetaEditor produces misleading diagnostics for standalone headers (e.g. `'<file>' - not a function`), so the extension now skips compilation in that case. Map a compile target via **MQL: Select Compile Target(s) for Header** to restore diagnostics.

### Security

- **Limited untrusted-workspace support**: Added the VS Code `untrustedWorkspaces` capability declaration. The new `Backtest.ServerDir` setting can point Node.js at any package on disk, so the extension now opts out of full untrusted-workspace support to prevent a malicious workspace from launching arbitrary code via auto-start.

## 1.1.41/42

### Improvements

- **Better IntelliSense for MetaTrader standard libraries (#34)**: Code completion, Go to Definition, and error checking now work more reliably when your project uses MetaTrader's built-in include libraries such as `Generic/`, `Expert/`, and other Standard Library headers.
- **Fewer missing-symbol and false-error problems**: The extension now handles MetaTrader library files saved in different text encodings, so clangd can understand more of your project instead of silently skipping important headers.
- **Automatic setup, with an opt-out**: The improved library support is enabled automatically when you run `MQL: Create Configuration`. If it causes issues in a special setup, you can turn it off with `mql_tools.Clangd.UseUtf8Mirror`.

## 1.1.40

### Features

- **Quick Fix for Known Clangd False Positives**: When a clang diagnostic matches a known MQL false-positive suppression (e.g. `typecheck_decl_incomplete_type`), the **Quick Fix** menu now offers a one-click action to run **"MQL: Create Configuration"** — regenerating `.clangd` with all suppressions.

## 1.1.39

### Features

- **Hit Conditional Breakpoints**: Breakpoints can now specify a hit count condition (e.g. `> 5`, `% 3`, `== 10`) so they only fire after the Nth hit. Supports `=`, `>`, `>=`, `<`, `<=`, and `%` (modulo) operators.
- **Logpoints**: Breakpoints with a log message emit to the Debug Console without pausing the EA. Supports `{expression}` interpolation with type-aware formatting for `int`, `double`, `string`, `bool`, `datetime`, and `enum` types.
- **Clickable MQL Online Docs**: Hover tooltips now include a direct link to the MQL5 online documentation for built-in functions.
- **Descriptive Breakpoint Messages**: Adjusted and unverified breakpoints now show descriptive status messages in the VS Code UI.
- **Smarter Variable Detection**: The debugger now uses heuristics to prioritize which variables to watch at each breakpoint:
  - **Assignment-proximity scoring**: Variables assigned on or near the breakpoint line are ranked higher than distant declarations.
  - **Control-flow awareness**: Variables from enclosing `if`/`for`/`while`/`switch` conditions are automatically included.
  - **Function call arguments**: Variables passed as arguments to function calls near the breakpoint are detected.
  - **Auto-expand small structs**: Struct/class members (<=8 primitive fields) are expanded at default detail level without needing Deep Analysis.
- **Expression Watches** (`// @watch:type expr`): Watch arbitrary MQL expressions, not just variables. The expression is evaluated at the breakpoint and its value shown in the Variables panel. Function calls are validated against a built-in allowlist of read-only MQL functions. Use `// @watch!:type expr` to bypass safety checks for advanced use cases.
- **Variable Timeline**: Expand any variable in the Variables panel to see its value history across multiple hits of the same breakpoint.
- **Batch I/O**: Debug probes now batch all writes into a single `FileWriteString+FileFlush` per breakpoint hit, reducing file I/O by up to 10x for breakpoints with many watches.
- **CodeLens Watch Suggestions**: Breakpoint lines without a `@watch` annotation show a clickable "Add @watch" CodeLens for quick annotation insertion.

### Bug Fixes

- **Mid-session logpoints**: Logpoints added after compilation now work without recompiling — every probe checks the logpoint flag at runtime.
- **Operator precedence in breakpoint metadata**: Fixed fragile `&&`/`||` precedence when extracting `hitCondition` and `logMessage` from DAP requests.

## 1.1.38

### Features (GA)

The following features, introduced as pre-release in 1.1.32, are now generally available:

- **MQL Debugger** (`Ctrl+Alt+D`): Set breakpoints in VS Code, then debug live MQL EAs/Scripts without leaving the editor. Auto-instruments source files, compiles a debug build, and streams variable state to a live dashboard.
  - Auto-watches locals, parameters, and class members; `// @watch` annotations for manual additions; conditional breakpoints; call stack tracking; 120 s auto-resume safety.
  - Breakpoint probes reload from config every ~200 ms — no recompile needed when breakpoints change.
  - EA auto-attaches to the first chart when the source is inside `MQL5\Experts\`.
  - Settings: `mql_tools.Debug.DetailLevel` (`default` | `deepAnalysis`), `mql_tools.Debug.CloseTerminalOnExit`.
- **Trade Report Dashboard**: Interactive webview for MT5 Strategy Tester results — trade summary, P&L, trade table, and filterable log viewer. Click-to-source navigation via LiveLog tags.
- **Run Backtest** (`Ctrl+Alt+T`): Trigger MT5 Strategy Tester from VS Code, monitor progress, and auto-open the Trade Report on completion.
  - Settings: `mql_tools.Backtest.ServerPort`, `AutoStartServer`, `PromptForParameters`, `AutoOpenReport`, `mql_tools.ShowButton.RunBacktest`.
- **LiveLog — Source Location Tags**: `LogDebug/Info/Warn/Error/Trade` macros embed `{File:Function:Line}` tags for click-to-source in the Trade Report.
- **Welcome Page**: Opens on first launch of each version with feature guides. Re-open via `MQL: Open Welcome Page`.

### Bug Fixes

- **Log parser**: Fixed missing `wallclock` field in parsed log lines.
- **Debug instrumentation**: Fixed inverted brace-depth condition in backward scope scan for local variable detection.

## 1.1.37

### Features

- **Per-header `-include` injection for Go to Definition in `.mqh` files (#28)**: Emit `compile_commands.json` entries for `.mqh` header files with `-include` flags for preceding sibling headers, preserving MQL's concatenation order. This gives clangd the same symbol visibility as the MQL compiler, fixing Go to Definition and autocomplete across headers that depend on symbols from earlier includes.
- **Auto-regenerate `compile_commands.json`**: Automatically regenerates the compilation database when `#include` directives change in `.mq4`, `.mq5`, or `.mqh` files on save, or when `.mqh` files are created/deleted.

## 1.1.36

### Bug Fixes

- **Fix 393 compilation errors in MQL5 stdlib stubs header**: Added Win32 type preamble (PVOID, HANDLE, FILETIME, etc.), converted base class forward declarations to minimal class definitions, and removed duplicate struct definitions that caused redefinition errors under clang. Both MQL4 and MQL5 modes now compile with zero errors.

## 1.1.35

### Bug Fixes

- **Go to Definition for MQL4 indicators and Expert Advisors (#28)**: Added ~80 MQL4-specific function stubs to the compatibility header, guarded by `#ifdef __MQL4__`. This resolves clangd failing to compile every `.mq4` file due to missing declarations for MQL4 built-in functions. Includes:
  - **Indicator setup**: `SetIndexStyle`, `SetIndexLabel`, `SetIndexDrawBegin`, `SetIndexShift`, `SetIndexEmptyValue`, `IndicatorBuffers`, `IndicatorCounted`, `IndicatorShortName`, `IndicatorDigits`, `SetLevelValue`, `SetLevelStyle`
  - **Technical indicators**: All MQL4 indicator functions returning `double` with `shift` parameter (`iMA`, `iRSI`, `iMACD`, `iStochastic`, `iBands`, `iATR`, `iCCI`, `iADX`, and 20 more), plus 7 `OnArray` variants
  - **Predefined variables**: `Ask`, `Bid`, `Open[]`, `Close[]`, `High[]`, `Low[]`, `Volume[]`, `Time[]`
  - **State-checking**: `IsTradeAllowed`, `IsTesting`, `IsOptimization`, `IsVisualMode`, `IsConnected`, `IsDemo`, and more
  - **Conversion aliases**: `TimeToStr`, `StrToTime`, `DoubleToStr`, `StringGetChar`, `StringSetChar`
  - **Utilities**: `PlaySound`, `MessageBox`, `HideTestIndicators`
- **`.clangd` migration**: Existing workspaces automatically have the duplicate `-c` flag removed from `.clangd` CompileFlags on extension update.

## 1.1.33

### Bug Fixes

- **Go to Definition for MQL4 in generic workspaces**: Fixed "Go to Definition" (F12) and include resolution failing for MQL4 projects opened from generically-named workspace folders. The extension now detects the workspace's dominant MQL version by counting actual `.mq4` vs `.mq5` files instead of relying on the folder name. This ensures correct `-D__MQL4__`/`-D__MQL5__` defines, proper include paths, and working symbol navigation regardless of workspace naming (fixes #28).
- **Mixed-workspace include paths**: Files whose extension mismatches the workspace's dominant version (e.g. a `.mq5` file in an MQL4-dominant workspace) now get the correct external include directory and defines in `compile_commands.json`.
- **Stale fallback flags**: Changing `Metaeditor.Include4Dir`/`Include5Dir` settings or the workspace's MQL version no longer leaves stale defines and include paths in `clangd.fallbackFlags`.

## 1.1.32 (pre-release)

### Features

- **MQL Debugger** (`Ctrl+Alt+D`): Set breakpoints in VS Code, then debug live MQL EAs/Scripts without leaving the editor. Auto-instruments source files, compiles a debug build, and streams variable state to a live dashboard. → [Full guide](media/tabs/tab-debugger.html)
  - Auto-watches locals, parameters, and class members; `// @watch` annotations for manual additions; conditional breakpoints; call stack tracking; 120 s auto-resume safety.
  - Breakpoint probes reload from config every ~200 ms — no recompile needed when breakpoints change.
  - EA auto-attaches to the first chart when the source is inside `MQL5\Experts\`.
  - New settings: `mql_tools.Debug.DetailLevel` (`default` | `deepAnalysis`), `mql_tools.Debug.CloseTerminalOnExit` (default: `true`).
- **Trade Report Dashboard**: Interactive webview for MT5 Strategy Tester results — trade summary, P&L, trade table, and filterable log viewer. Click-to-source navigation via LiveLog tags; source snapshots keep links accurate after edits. → [Full guide](media/tabs/tab-tradereport.html)
- **Run Backtest** (`Ctrl+Alt+T`): Trigger MT5 Strategy Tester from VS Code, monitor progress, and auto-open the Trade Report on completion. → [Full guide](media/tabs/tab-backtest.html)
  - New settings: `mql_tools.Backtest.ServerPort`, `AutoStartServer`, `PromptForParameters`, `AutoOpenReport`, `mql_tools.ShowButton.RunBacktest`.
- **LiveLog — Source Location Tags**: `LogDebug/Info/Warn/Error/Trade` macros now embed `{File:Function:Line}` tags for click-to-source in the Trade Report. → [Full guide](media/tabs/tab-livelog.html)
- **Welcome Page**: Opens on first launch of each version with feature guides. Re-open via `MQL: Open Welcome Page`.

### Snippets

- Added `LogInfo`, `LogDebug`, `LogWarn`, `LogError`, `LogTrade` snippets.

### Improvements

- **Standard Library Stubs**: Regenerated with improved stub generator (better template handling, forward-declaration skipping, manual extras block).
- **Compatibility Header**: Extended `mql_clangd_compat.h` with additional MQL built-in types and macros.

## 1.1.31

### Features

- **Compile & Open Terminal**: New command `MQL: Compile and Open Terminal` compiles the current MQL file and automatically launches the MetaTrader terminal on successful compilation. A dedicated toolbar button (configurable via `mql_tools.ShowButtonCompileAndOpenTerminal`) appears alongside the existing compile button.
- **Version Label in Compilation Output**: The `#property version` value is now extracted from the compiled file and displayed in compilation success messages and the progress notification title. Supports both UTF-8 and UTF-16 LE encoded files.

## 1.1.27

### Bug Fixes

- **Wine: MQL5 include files not found on Linux**: Fixed two issues that prevented `#include` headers from being located when compiling MQL5 files via MetaEditor under Wine on Arch Linux (and other Linux setups):
  - `fromWineWindowsPath` now resolves the `dosdevices/z:` symlink to its canonical Linux target (typically `/`) so diagnostics reference real file paths instead of the `~/.wine/dosdevices/z:/…` symlink path. Results are cached per drive letter to avoid repeated `realpathSync` calls during log parsing.
  - When `mql_tools.Metaeditor.Include5Dir` (or `Include4Dir`) is not configured and Wine is enabled, the extension now automatically infers the MQL data folder by walking up the directory tree from the compiled file, looking for an `MQL5`/`MQL4` directory that contains an `Include/` or `Logs/` subdirectory. The inferred path is passed to MetaEditor as `/inc:`, allowing it to locate user-defined headers without requiring manual configuration.

## 1.1.26

### Bug Fixes

- **Background checks and special literal formatting**: Fixed automatic syntax checks stealing editor focus while typing by avoiding Problems-panel focus during background runs, preserved `B'...'` binary literals during formatting normalization, and made `D'...'` literal spacing normalization consistent for both date-only and date-time forms.

## 1.1.25

### Bug Fixes

- **Wine compiler output paths on Linux**: Fixed compiler diagnostics and output links under Wine by converting Windows-style paths (`C:\...`) from MetaEditor output into host Linux paths using the configured Wine prefix. VS Code file links now open the correct source files again (fixes #17).
- **`.mqh` headers in `compile_commands.json`**: Fixed clangd errors for header files by generating direct compile commands only for real translation units (`.mq4`/`.mq5`), avoiding the "expected exactly one compiler job" error when opening `.mqh` files (fixes #18).

## 1.1.24

### Features

- **Clangd Properties Generator**: New module for generating `.clangd` configuration properties and compiler flags for MQL projects, improving clangd setup automation.

### Improvements

- **Lightweight Diagnostics**: Major rewrite of the lightweight diagnostics engine with better detection of unnecessary semicolons, assignments in conditions, and unclosed strings.

## 1.1.23

### Bug Fixes

- **Wine Compilation**: Fixed a critical bug where arguments with spaces (like `/compile:"Path with spaces"`) were being double-quoted in the generated batch file, causing `cmd.exe` to fail parsing.
  - Implemented smarter argument escaping that preserves existing quotes while securing batch metacharacters.
  - Added safeguards around batch file creation to prevent UI hangs if the filesystem operation fails.

## 1.1.21/22

### Bug Fixes

- **Windows Compilation with Spaces in Paths**: Fixed compilation failure when file or folder paths contain spaces (e.g., `RB v20.mq5`). `spawn()` with `shell: false` was re-escaping the quotes added by `buildMetaEditorCmd()`, causing MetaEditor to receive malformed `/compile:\"...\"` arguments. Now uses `windowsVerbatimArguments: true` to pass arguments verbatim without Node.js re-escaping (fixes #6).

## 1.1.20 (pre-release)

### Removals

- **Project Context**: Removed the "Project Context" feature and its associated commands/settings to streamline the extension.

## 1.1.18

### Features

- **LiveLog Enhancements**:
  - `PrintLive()` now accepts up to 12 string arguments (was 8)
  - New `LIVELOG_REDIRECT` macro: Add `#define LIVELOG_REDIRECT` before `#include <LiveLog.mqh>` to automatically redirect all `Print()` and `PrintFormat()` calls to `PrintLive()` and `PrintFormatLive()`
  - LiveLog.txt is cleared when starting a new tail session for a fresh start
- **Standard Library Stubs**: Added MQL5 Standard Library stubs and a generator tool for improved clangd support.

## 1.1.14

### Improvements

- **clangd Auto-Restart**: The `MQL: Create configuration` command now automatically restarts clangd after generating configuration files, so the new settings take effect immediately.
- **Stubs Quality**: Removed enum generation from stdlib stubs to avoid conflicts with real MQL5 headers. Enums are now provided by `mql_clangd_compat.h` (built-in enums) and real MQL5 headers (stdlib enums). This eliminates false positive "redefinition of enumerator" and "scoped mismatch" errors.
- **Stub Generator**: Added `--skip-enums` flag to skip enum generation entirely
- **Alglib False Positives**: Added default suppressions for `member_def_does_not_match_ret_type`, `member_decl_does_not_match`, `ovl_no_oper`, and `typecheck_assign_const` diagnostics. These are false positives from stub mismatches and MQL's const semantics differing from C++.

### Bug Fixes

- **Project Context**: Fixed race condition in parallel processing that caused incomplete symbol extraction (missing defines/enums/classes)

## 1.1.0 (pre-release)

### Features

- **MQL Project Context & AI Bridge**: New command `MQL: Activate Project Context` generates an AI-friendly context file at project root
  - **TOML format** (default): Optimized for AI context engines (uses `smol-toml`)
  - **Markdown format**: Human-readable with Mermaid dependency diagrams
  - Extracts symbol tables: `#define`, `enum`, `class/struct`, function signatures, and `#include` dependencies
  - Includes curated summary of high-frequency MQL standard library functions
  - Auto-updates on file changes with debounced file watcher (default 12s delay, configurable)
  - Token counting with `js-tiktoken` (configurable warning threshold)
  - Concurrency-limited parallel file I/O for reduced system load
  - Persists activation state across VS Code sessions
  - New configuration settings: `ProjectContext.FileName`, `ProjectContext.Format`, `ProjectContext.EnableAutoUpdate`, `ProjectContext.AutoUpdateDelay`, `ProjectContext.ScanMode`, `ProjectContext.IncludeStdLib`, `ProjectContext.ExcludePatterns`, `ProjectContext.MaxTokens`

## 1.0.18

### Features

- **Live Runtime Log**:
  - New command `MQL: Toggle Live Runtime Log` to start/stop log monitoring
  - Status bar indicator showing tailing state with toggle functionality
  - Displays logs in dedicated output channel with real-time updates
  - Configuration via `mql_tools.Metaeditor.Include4Dir` and `mql_tools.Metaeditor.Include5Dir` settings

### Improvements

- **Reduced hover verbosity**:
  - Documentation tooltips now strip redundant return type prefixes (e.g., `(int)`) when providing descriptions for standard MQL functions.
  - Added `Hover: ShowAKA: No` to the generated `.clangd` configuration to suppress verbose type alias information in tooltips.
  - Improved regex for return type stripping to be more robust across different MQL data types.
- **Enhanced configuration descriptions**: Updated `Include4Dir` and `Include5Dir` settings to use markdown descriptions highlighting their importance for the Live Runtime Log feature

## 1.0.17

### Bug Fixes

- **Fixed compilation not working on Windows**: MetaEditor was not executing due to incorrect argument quoting
  - Removed quotes from spawn arguments when using `shell: false` - Node.js handles escaping automatically
  - Fixed log file name mismatch: extension now looks for `SMC.log` instead of `SMC.mq5.log` (MetaEditor creates logs without source extension)
- **Fixed "File must be in a workspace folder" error**: `.mq4/.mq5` files can now be compiled even when not in a workspace folder (`.mqh` files still require workspace for compile target resolution)

### Improvements

- **Focus Problems panel on errors**: After compilation, the Problems panel is automatically focused if there are errors; otherwise the Output panel stays focused

## 1.0.16

### Bug Fixes

- **Fixed file staying dirty after CheckOnSave**: Files no longer remain in a dirty (unsaved) state after the CheckOnSave feature runs
  - The `refreshClangdDiagnostics()` function was doing synthetic edits to trigger clangd re-analysis, which left documents marked as modified
  - Now saves documents after the synthetic edit cycle to clear the dirty state
  - Uses `internalSaveDepth` guard to prevent re-triggering CheckOnSave during the cleanup save

## 1.0.15

### Features

- **Wine support for macOS/Linux**: Run MetaEditor on macOS and Linux through Wine compatibility layer
  - New `mql_tools.Wine.Enabled` setting to enable Wine wrapper (default: `false`)
  - New `mql_tools.Wine.Binary` setting to configure Wine binary path (default: `wine64`)
  - Automatic path conversion using `winepath` for compilation and file opening
  - Works seamlessly with existing MetaEditor configuration
  - Localized configuration descriptions in 14 languages

### Bug Fixes

- **Fixed "Create configuration" command error (Issue #21)**: The `MQL: Create configuration` command no longer fails when optional extensions (like Microsoft C/C++) are not installed
  - Fixed logic error in `safeConfigUpdate` that caused it to call `config.update()` for unregistered settings when `silent=true`
  - The function now correctly returns early for unregistered settings regardless of silent mode

## 1.0.14

### Diagnostics

- **Fixed diagnostics regression from PR #19**: Problems panel now correctly displays MetaEditor diagnostics for all compilation modes (Check, Compile, Script), not just Check mode
  - `diagnosticCollection.clear()` now runs for every compilation mode to ensure Problems reflects the latest run
  - `diagnosticCollection.set()` now publishes diagnostics for all `rt` values (0, 1, 2)
  - Prevents stale or missing problems after compilation

### Features

- **Check on Save**: New `mql_tools.CheckOnSave` setting (default: `true`) automatically runs syntax check when MQL files are saved
  - Provides instant feedback without manual compilation
  - Respects AutoCheck settings to avoid conflicts
  - Works for `.mq4`, `.mq5`, and `.mqh` files

### Bug Fixes

- **AutoCheck trigger prevention**: Synthetic edits from `refreshClangdDiagnostics()` no longer trigger AutoCheck by pre-marking document versions

## 1.0.13 (pre-release)

### Diagnostics

- **Enhanced clangd false-positive suppression**: Added 25 new diagnostic suppressions for complex MQL5 code:
  - `unsupported_bom` - UTF-16 LE encoded files
  - `character_too_large` - Unicode character literals in macros
  - `ovl_deleted_special_init` - Hidden constructors in subclasses
  - `error_subscript_overload` - Default values in subscript operators
  - `expected_fn_body` - Export modifier before function bodies
  - `function_marked_override_not_overriding` - MQL override keyword semantics
  - `mem_init_not_member_or_class` - Constructor initialization list differences
  - `typename_nested_not_found` - Nested typename resolution differences
  - `typecheck_invalid_lvalue_addrof` - Taking address of rvalues (MQL allows this in certain contexts)
  - `bad_parameter_name_template_id` - Parameter names with template-like syntax
  - `new_incomplete_or_sizeless_type` - Allocation of incomplete/forward-declared types
  - `ref_non_value` - Template parameters used as values (MQL template semantics differ)
  - `no_template_suggest` - Template name suggestions (MQL has different template rules)
  - `unexpected_typedef` - Type names in expression contexts (MQL syntax differences)
  - `invalid_non_static_member_use` - Non-static member usage (MQL member access rules differ)
  - `uninitialized_member_in_ctor` - Const member initialization in constructors (MQL initialization rules differ)
  - `unknown_type_or_class_name_suggest` - Unknown class name suggestions (MQL forward declarations)
  - `access_dtor` - Protected destructor access (MQL allows this in certain contexts)
  - `allocation_of_abstract_type` - Abstract class instantiation (MQL allows this in certain contexts)
  - `incomplete_base_class` - Incomplete base class types (MQL inheritance patterns)
  - `sizeof_alignof_incomplete_or_sizeless_type` - sizeof/alignof on incomplete types (MQL array handling)
  - `increment_decrement_enum` - Increment/decrement operations on enums (MQL allows this)
  - `unexpected_unqualified_id` - Type-id naming (MQL syntax differences)
  - `typename_requires_specqual` - Type specifier requirements (MQL type system differences)
  - `ovl_no_viable_subscript` - Subscript operator overload resolution (MQL overload rules differ)
- **Added `export` keyword macro**: MQL's `export` modifier is now properly handled in the compatibility header
- **Improved documentation**: Added comprehensive FAQ section in README covering:
  - How to customize clang-format for MQL code
  - Explanation of diagnostic suppression risks and benefits
  - Step-by-step guide for adding custom suppressions

### Configuration

- **Relative Paths & Variable Substitution**: Settings like `MetaEditor*Dir` and `Include*Dir` now support `${workspaceFolder}` variable substitution and relative paths (e.g., `${workspaceFolder}/../MetaEditor64.exe`). This is especially useful for portable MetaTrader installations.

### Compilation

- **Compile Target Resolver**: New feature for `.mqh` header files - automatically infers which `.mq4/.mq5` main files to compile without hardcoding filenames in headers
  - **Auto-inference**: Builds reverse include graph to find candidate main files
  - **Smart selection**: Auto-compiles when exactly 1 main includes the header; shows picker for multiple targets
  - **Persistent mappings**: Remembers user's compile target choices across sessions
  - **Multi-target support**: Compile multiple main files from a single header
  - **Configurable storage**: Choose between workspace-local, global, or shared settings
  - **Backward compatible**: Existing magic comment syntax (`//###<path>`) still works
- **New Commands**:
  - `MQL: Select Compile Target(s) for Header` - Manually choose compile targets for `.mqh` files
  - `MQL: Reset Compile Target for Current Header` - Clear mapping for current header
  - `MQL: Reset All Compile Target Mappings` - Clear all stored mappings
- **Configuration**:
  - `mql_tools.CompileTarget.Storage` - Where to store mappings (workspaceState/globalState/workspaceSettings)
  - `mql_tools.CompileTarget.AllowMultiSelect` - Enable selecting multiple compile targets
  - `mql_tools.CompileTarget.InferMaxFiles` - Safety limit for file scanning during inference
  - `mql_tools.CompileTarget.Map` - Manual mapping object (for workspaceSettings mode)

## 1.0.12

### Compatibility Header

- **Expanded Standard Library stubs**: Added comprehensive stub declarations for Trade, Controls, and Arrays libraries (54 classes, 1100+ methods)
- **Stub Generator Tool**: New `tools/stub-generator` Node.js tool to auto-generate stubs from MQL5 Standard Library headers
- Added `ENUM_FILE_POSITION` enum and fixed `FileSeek` signature

### Diagnostics

- **Extended clangd suppressions**: Added 20+ suppressions for MQL5 Math/Alglib/Fuzzy/Stat libraries (complex types, overloads, incomplete types, constructors)
- **Fixed false positive**: `assignment-in-condition` warning no longer triggers for `=` inside string literals (e.g., `"X=NaN"`)

## 1.0.11

### IntelliSense

- **Document Symbol Provider**: Outline view, breadcrumbs, and Go to Symbol (`Ctrl+Shift+O`) for MQL files. Shows `#property`, `#include`, `#define`, `input/sinput`, enums, classes, structs, and functions.
- **Enhanced Completion**: Include path completion (`#include <...>`), document-aware completion for local symbols (inputs, variables, functions, defines, classes).
- **Improved Hover**: Shows documentation for local symbols (inputs, defines, functions). Compact parameter display. Color preview for color constants.

### Diagnostics

- **Lightweight Diagnostics**: Instant syntax feedback without MetaEditor. Detects assignment in condition (`=` vs `==`), unclosed strings, common MQL typos (`Ordersend` → `OrderSend`). Setting: `mql_tools.Diagnostics.Lightweight` (default: enabled).

## 1.0.10

### Configuration

- **Portable Mode Support**: Added `Portable4` and `Portable5` settings to enable MetaTrader's `/portable` switch for compilation and opening files in MetaEditor. This is useful for portable MetaTrader installations that store data in the terminal folder instead of AppData.

## 1.0.9

### QuickFixes

- **Spelling Suggestions**: Detects misspelled MQL function names and offers "Did you mean 'X'?" fixes.
- **Open Documentation**: Error 199 (wrong parameters count) - opens MQL5 docs for the function.
- **Declare Variable**: Error 256 (undeclared identifier) - offers to declare as input parameter or local variable.
- **Add Return Statement**: Errors 117/121 (missing return) - inserts appropriate return statement.
- **Entry Point Skeletons**: Errors 209/356 (missing entry point) - inserts OnCalculate/OnTick/OnStart templates.
- **Enum Suggestions**: Error 262 (cannot convert to enum) - suggests common enum values for indicator/trading functions.
- **Include Fix**: clangd "unknown type name" - adds `#ifdef __clang__` include directive.

### IntelliSense

- Suppress `this.` member access diagnostics - MQL allows `this.member` syntax without pointer semantics.
- Added function overloads for MQL4 legacy trading functions, series Copy functions, and Object/Chart getter functions.
- Added missing MQL5 constants and functions - extended `ENUM_DEAL_REASON` values, Database/SQLite API, and Economic Calendar API.

### Snippets

- Added 20+ MQL5 code snippets for common patterns:
  - Event handlers: `OnInit`, `OnDeinit`, `OnTick`, `OnStart`, `OnCalculate`, `OnTimer`, `OnChartEvent`, `OnTrade`, `OnTradeTransaction`
  - Trading: `OrderSend` with `MqlTradeRequest`, indicator handle creation
  - Data: `CopyRates`/`CopyBuffer` with error handling
  - Declarations: input parameters, properties, classes, enums, comments

### Configuration

- **Improved clangd config**: Better organized suppressions by category with explanatory comments.
- **Diagnostics**: Clickable error codes in Problems panel now link to MQL5 documentation.
- **Localization**: Added translations for all VS Code supported languages (zh-cn, zh-tw, fr, de, it, es, ja, ko, pt-br, tr, pl, cs, hu).

### Bugfixes

- Removed duplicate `-ferror-limit=0` flag from generated `.clangd` config.
- Fixed MQL4/MQL5 version define handling in mixed workspaces - version defines are now set per-file based on extension.

## 1.0.8

- **Keyboard Shortcuts**: Added keyboard shortcuts for common commands:
  - `Ctrl+Alt+M`: Create MQL configuration
  - `Ctrl+Alt+O`: Open in MetaEditor
  - `Ctrl+Alt+C`: Create function comment
  - `Ctrl+Alt+I`: Insert MQH include

## 1.0.7

- **MQL5 Help**: Direct links to online documentation pages in the language of the user's VS Code.
- **Offline Help**: New command `MQL: Get the MQL4/MQL5 offline help` opens local CHM files from MetaTrader Terminal with keyword anchor (Windows/macOS/Linux). No help files are shipped with the extension.

## 1.0.0

- **Major Architecture Shift**: Migrated from Microsoft C/C++ to **clangd** for superior MQL intellisense and performance.
- **Performance Overhaul**: Converted blocking synchronous I/O to asynchronous operations across the extension.
- **Centralized Diagnostics**: Compiler errors and warnings now appear directly in the VS Code **Problems** tab.
- **Improved UI Responsiveness**: Optimized color providers and completion items to prevent high CPU load on large documents.
- **Reliability**: Added a Mocha unit testing suite for core logic.
