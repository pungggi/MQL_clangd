> **Note**: Originally based on [MQL Tools](https://github.com/L-I-V/MQL-Tools) by **L-I-V**. Now an independent project with **clangd** support and major performance optimizations.
>
> **[View Changelog](CHANGELOG.md)** for the latest updates and improvements.

---

## Table of Contents

- [Differences from MQL Tools](#differences-from-mql-tools)
- [Smart Compile Targets for Header Files](#smart-compile-targets-for-header-files)
- [IntelliSense & Semantic Support](#intellisense--semantic-support)
- [Quick Setup Guide](#quick-setup-guide)
- [Minimal / Navigation-Only Mode](#minimal--navigation-only-mode)
- [Outline View](#outline-view)
- [Important Notes](#important-notes)
- [MetaEditor on macOS / Linux (Wine)](#metaeditor-on-macos--linux-wine)
- [Compile Through MetaEditor (Reload EAs on Charts)](#compile-through-metaeditor-reload-eas-on-charts)
- [Auto-Reload EA After Compile (MT5 Service)](#auto-reload-ea-after-compile-mt5-service)
- [Live Runtime Log](#live-runtime-log)
- [Trade Report Dashboard](#trade-report-dashboard)
- [Run Backtest](#run-backtest)
- [Arrange MT5 Charts](#arrange-mt5-charts)
- [MQL Debugger (Real-Time Variable Inspection)](#mql-debugger-real-time-variable-inspection)
- [Troubleshooting clangd diagnostics (MQL-specific)](#troubleshooting-clangd-diagnostics-mql-specific)
- [FAQ: Common Questions](#faq-common-questions)
- [Preserving Custom Diagnostic Suppressions](#preserving-custom-diagnostic-suppressions)
- [CI & Publishing (Maintainers)](#ci--publishing-maintainers)

---

### Differences from MQL Tools

| Feature                                            | MQL Tools       | MQL Clangd        |
| -------------------------------------------------- | --------------- | ----------------- |
| IntelliSense Engine                                | Microsoft C++   | **clangd**        |
| Performance                                        | Synchronous I/O | **Async I/O**     |
| Diagnostics in Problems tab                        | ❌              | ✅                |
| Document Symbols (Outline, Breadcrumbs)            | ❌              | ✅                |
| Compile without opening MetaEditor                 | ❌              | ✅                |
| Smart Compile Target for Headers                   | ❌              | ✅                |
| Multi-root / MQL4+MQL5 mixed workspace support     | ❌              | ✅                |
| MetaEditor on macOS / Linux via Wine               | ❌              | ✅                |
| CPU Architecture Selection (AVX/AVX2/AVX512)       | ❌              | ✅                |
| Auto-Reload EA After Compile (MT5 Service)         | ❌              | ✅                |
| Live Runtime Log (LiveLog, 3 tail modes)           | ❌              | ✅                |
| Trigger Backtest from VS Code                      | ❌              | ✅                |
| Arrange MT5 Charts (multi-monitor layouts)         | ❌              | ✅                |
| MQL Debugger (real-time variable inspection)       | ❌              | ✅                |

---

### Smart Compile Targets for Header Files

When editing `.mqh` header files, the extension now intelligently determines which main `.mq4/.mq5` file to compile—without hardcoding filenames in the header itself.

- **Automatic Inference**: The extension builds a reverse include graph to find which main files include your header.
- **Smart Selection**:

* If exactly 1 main file includes the header → **auto-compiles and remembers** the choice
* If multiple main files include it → shows a picker to select which one(s) to compile
* If no main files include it → shows all available main files to pick from

- **Persistent Mappings**: Your choices are remembered across sessions (configurable storage: workspace-local, global, or shared via `.vscode/settings.json`).
- **Multi-Target Support**: Compile multiple main files from a single header in one go.
- **Backward Compatible**: The old magic comment syntax (`//###<path/to/file.mq5>`) still works as a fallback.

**Commands**:

- `MQL: Select Compile Target(s) for Header` — Manually choose compile targets
- `MQL: Reset Compile Target for Current Header` — Clear the mapping
- `MQL: Reset All Compile Target Mappings` — Clear all stored mappings

---

### IntelliSense & Semantic Support

This extension now uses **clangd** to provide state-of-the-art IntelliSense, code completion, and navigation for MQL4/5.

- **Why clangd?** Faster, more accurate semantic analysis than the default Microsoft C++ engine — especially for complex MQL projects.
- **Automatic Configuration**: Run `"MQL: Create configuration"` to set up the correct include paths and compiler flags for your MQL version. **clangd restarts automatically** to apply the new settings.
- **Conflict Prevention**: The extension automatically disables the Microsoft C++ IntelliSense engine (keeping the extension installed for other features) to prevent duplicate diagnostics and completions.

#### Symbol Visibility Inside Headers

clangd parses each translation unit once, top-down — unlike the MetaEditor compiler, which concatenates all sources and resolves names multi-pass. By itself this would make symbols declared in the parent `.mq4`/`.mq5` invisible to its included `.mqh` files (their bodies appear _after_ the header is included).

To solve this transparently, `MQL: Create Configuration` scans every entry-point `.mq4`/`.mq5` for top-level function definitions and writes a generated header `<workspace>/.mql-auto-forwards/<basename>.auto.mqh` containing one forward declaration per function. That file is injected via `-include` ahead of all sibling headers in `compile_commands.json`, so every `.mqh` in the chain transparently sees the parent's API.

The same header also declares every file-scope variable of a built-in type (`int`, `double`, `string`, `datetime`, arrays of them, ...) or of a standard `ENUM_*` type as `extern`. MQL lets a function use a global that is defined further down the file; C++ does not, so without that declaration clangd reports an undeclared identifier and drops the whole statement, which also breaks Go to Definition for the other names on that line. Variables of your own types are left out on purpose: their types are not known yet at that point of the file, and clang would reject the declaration. Of the `ENUM_*` types, only those the extension's own compat header declares count as standard; an own enum that merely carries that prefix is left out like any other own type.

Each forward declaration is preceded by a `#line` directive that records the real `.mq4`/`.mq5` source location. Default arguments are stripped from the forwards so MQL5 does not error on "default argument redefined" at compile time.

You can safely add `.mql-auto-forwards/` to your `.gitignore` — it is regenerated by the extension on every configuration refresh and is not consumed by MetaEditor. Saving an entry-point file refreshes its header as well, so the `#line` numbers keep up with your edits. And while the file is open in the editor, **Go to Definition** locates the definition in the editor buffer, so even unsaved edits land on the right line.

> Note: clangd ignores `#line` when it reports locations. It returns the real `.mq4`/`.mq5` definition once its background index has covered the entry file, but until then **Go to Definition** points at the forward declaration in the generated `.auto.mqh`.
>
> **Redirect**: to make this seamless, the extension follows the `#line` directive when **Go to Definition** lands on a forward declaration inside a generated `.auto.mqh` file, and shows the real source instead. It reacts to the cursor placement itself, so the generated file is normally replaced before it is painted. Opening that file from the Explorer or Quick Open leaves it open: the cursor then starts at the top of the file, not on a declaration. A redirect also resets the cursor inside the generated file to the top, so reopening it later stays an intentional open.

> Note: `input group "..."` lines and the `input (name = "...")` attribute form are MQL5 syntax that clang does not know. The compat header turns each `input group` line into a harmless declaration, so the input below it keeps working. An attribute form is recovered by clang with three diagnostics on that line (hidden in Minimal Mode); the input itself is known to clangd.

> Note: On case-insensitive filesystems (Windows, default macOS), the include resolver canonicalizes paths to actual on-disk casing. An `#include <Keys.mqh>` directive against a `keys.mqh` file on disk now resolves correctly — earlier versions emitted a wrong-cased `compile_commands.json` entry, causing clangd to silently parse the header as a standalone TU.

---

### Quick Setup Guide

1.  **Installation**:
    - Install this **MQL Clangd** extension from the VS Code Marketplace.
    - _Note: The **clangd** extension will be automatically installed as a required dependency._

2.  **Open your project**:
    - Open your MQL project folder (e.g., your `MQL5` or `MQL4` folder).
    - **Pro Tip**: Ensure your folder name contains "MQL4" or "MQL5" for automatic version detection.

3.  **Basic Configuration**:
    - Open Settings (`Ctrl+,`) and search for `MQL Clangd`.
    - Provide the path to your **MetaEditor** executable (essential for compilation).

4.  **Initialize IntelliSense**:
    - Press `Ctrl+Shift+P` and run the command: `"MQL: Create configuration"`.
    - This one-time setup configures `clangd` to recognize your MQL code and libraries.

5.  **Bonus: Icons**:
    - If you wish, set custom icons for MQL files. Press `Ctrl+Shift+P`, select `"MQL: Add icons to the theme"`, and choose your preferred MQL-supported theme.

#### 💡 Windows Tip: Open MQL5 from Your Projects Folder

MetaTrader stores MQL files deep inside `AppData\Roaming`. You can create a **junction** (like a symlink) so the folder also appears in your usual workspace:

```powershell
New-Item -ItemType Junction -Path 'C:\Users\<you>\source\MQL5' -Target 'C:\Users\<you>\AppData\Roaming\MetaQuotes\Terminal\<ID>\MQL5'
```

This creates a zero-cost pointer — no duplication, files exist only once. You can now open `C:\Users\<you>\source\MQL5` in VS Code directly.

---

### Minimal / Navigation-Only Mode

If you only want **Outline**, **MQL syntax highlighting**, and **Go to Definition (`Ctrl + LMB`)** — with no background MetaEditor syntax checks, no lightweight or unresolved-symbol diagnostics, and no clangd error squiggles — enable **Minimal Mode**:

```jsonc
// settings.json
{
  "mql_tools.MinimalMode": true
}
```

What `mql_tools.MinimalMode` turns off:

- All background MetaEditor syntax checks (startup, on-save, and on-type)
- Lightweight live diagnostics (`mql-lightweight`) and the on-save unresolved-symbol watcher (`mql-clangd-unresolved`)
- Automatic `compile_commands.json` / `.clangd` regeneration on `.mqh` / `#include` changes
- Everything else that runs in the background (see the setting description), **except** one navigation-only job: saving an entry-point file refreshes its existing generated auto-forwards header, so Go to Definition keeps landing on the right line
- Activation debug-artifact sweep, Wine startup check, startup migrations, and automatic Welcome page popup

Manual commands (such as `MQL: Create configuration` and `MQL: Compile MQL file`) stay available on demand.

**Silencing clangd and Microsoft C/C++ diagnostics while keeping Go to Definition:**

1. Run **`MQL: Create configuration`** once after enabling `mql_tools.MinimalMode` (or `mql_tools.Clangd.SuppressAllDiagnostics`). This:
   - Generates `compile_commands.json` so `clangd` Go to Definition (`Ctrl + LMB`) works.
   - Writes `Diagnostics: Suppress: '*'` directly to `.clangd` so `clangd` reports zero errors/warnings while keeping AST navigation active. *(Note: this bypasses `mql_tools.Clangd.PreserveSuppressions` and replaces any custom per-code suppressions in `.clangd` with `'*'`.)*
   - Sets `"C_Cpp.intelliSenseEngine": "disabled"` in `.vscode/settings.json` (matching the current `ms-vscode.cpptools` schema) to turn off Microsoft **C/C++** IntelliSense errors such as `C/C++(1696)`. Run **`Developer: Reload Window`** if Microsoft C/C++ diagnostics or symbols stay cached; for the guaranteed way to eliminate both `C/C++(1696)` and the duplicate `C/C++` Outline entry, disable the Microsoft **C/C++** extension for your MQL workspace (*Extensions → C/C++ → Disable (Workspace)*).
2. If you edit standalone MQL files outside a workspace folder, disable the Microsoft C/C++ extension (or set `"C_Cpp.intelliSenseEngine": "disabled"` in User `settings.json` and reload the window). To silence `clangd` globally **only for MQL files** without affecting other C/C++ projects on your machine, add an `If: PathMatch:` block to your global `clangd` user config (`%LOCALAPPDATA%\clangd\config.yaml` on Windows, `~/Library/Preferences/clangd/config.yaml` on macOS, or `~/.config/clangd/config.yaml` on Linux):

   ```yaml
   If:
     PathMatch: .*\.[mM][qQ][45hH]$
   Diagnostics:
     Suppress: '*'
   ```

**Granular controls (outside Minimal Mode):**

| Setting | Default | Purpose |
| --- | --- | --- |
| `mql_tools.CheckOnStartup` | `false` | Run one MetaEditor syntax check on VS Code window startup when an MQL file is active or opened. |
| `mql_tools.CheckOnSave` | `true` | Run a MetaEditor syntax check when saving an MQL file. |
| `mql_tools.AutoCheck.Enabled` | `false` | Run a debounced MetaEditor syntax check while typing. |
| `mql_tools.Diagnostics.Lightweight` | `true` | Enable instant built-in MQL diagnostics (`mql-lightweight`). |
| `mql_tools.Diagnostics.UnresolvedSymbols` | `true` | Enable the on-save unresolved-symbol watcher (`mql-clangd-unresolved`). |
| `mql_tools.Clangd.SuppressAllDiagnostics` | `false` | Write `Diagnostics: Suppress: '*'` into `.clangd` on `MQL: Create configuration` (bypasses `PreserveSuppressions`). |

**About multiple Outline providers (`C/C++`, `clangd`, `MQL Clangd`):**

Because `.mq4`/`.mq5`/`.mqh` files use the `cpp` language mode so `clangd` can provide `Ctrl + LMB` Go to Definition, every active `cpp` symbol provider appears in VS Code's built-in Explorer **Outline** view:

- The most reliable way to remove `C/C++` is to disable the Microsoft **C/C++** extension for your MQL workspace (*Extensions → C/C++ → Disable (Workspace)*). Alternatively, set `"C_Cpp.intelliSenseEngine": "disabled"` and run **`Developer: Reload Window`**.
- VS Code has no setting or extension API to pick a default `DocumentSymbolProvider` or hide `clangd`'s outline entries while `clangd` remains active for Go to Definition. Keeping `clangd` collapsed in the Outline panel and using the **MQL Clangd** node is currently the only way to keep both MQL Clangd's grouped outline and `clangd` Go to Definition.

---

### Outline View

The **MQL Clangd** node in the Explorer **Outline** sorts an MQL file into Properties, Includes, Imports, Macros, Inputs and Event Handlers. This keeps long files scannable without scrolling.

**Settings**

| Setting | Default | What it does |
| --- | --- | --- |
| `mql_tools.Outline.GroupEventHandlers` | `true` | Collect `OnInit`, `OnTick` and the other predefined handlers under one **Event Handlers** group. Turn it off to list them as normal top-level functions. |
| `mql_tools.Outline.ShowFunctionParameters` | `true` | Show each function's parameter list next to its name. Turn it off to show only the return type. |
| `mql_tools.Outline.ShowFunctionReturnTypes` | `true` | Show each function's return type next to its name. Turn it off (also with the parameter list off) to keep the description column empty. |
| `mql_tools.Outline.SortGroupChildren` | `false` | Sort the children of each group alphabetically instead of by source order. |

**Tips**

- **Follow Cursor**: to have the Outline select the function under your cursor (for example after `Ctrl + LMB` on a call), enable *Follow Cursor* in the Outline view's `...` menu. Every function symbol spans its whole body, so the Outline can track the cursor anywhere inside it. Functions, event handlers and classes take precedence over the groups, and a group whose entries are scattered across the file (typically **Macros**) is kept from shadowing anything between its entries.
- **Inputs and macros**: inputs of any type (including your own enums) and the `input (name = "...")` form are listed. Plain and function-like `#define` macros share the **Macros** group.
- **Parameter names inside calls**: the grey names in front of call arguments are clangd inlay hints, not the Outline. Run *clangd: Toggle inlay hints* to hide them, or set `ParameterNames: No` under `InlayHints:` in `.clangd`.

---

### Important Notes

- **Multi-root workspaces**: Fully supported. Settings are resolved from the active file's folder.
- **Settings Merge**: MQL flags are merged into your existing `clangd.fallbackFlags` — never overwritten.
- **Compiler Flags**: We automatically inject `-xc++` and `-std=c++17` along with version-specific defines (`__MQL4__`/`__MQL5__`) to help clangd understand MQL syntax.
- **CPU Architecture (MQL5)**: `mql_tools.Compile.CpuArchitecture` lets you compile for AVX/AVX2/AVX512 instruction sets via a temporary `.mqproj` wrapper. Only affects MQL5; incompatible binaries will fail to load on older CPUs. Market uploads require `x64` (default).
- **Relative Paths & Portable Mode**: Settings like `mql_tools.Metaeditor.Metaeditor5Dir` and `mql_tools.Metaeditor.Include5Dir` now support `${workspaceFolder}` variable substitution and relative paths. This is perfect for portable MetaTrader installations:
  ```json
  {
    "mql_tools.Metaeditor.Metaeditor5Dir": "${workspaceFolder}/../MetaEditor64.exe",
    "mql_tools.Metaeditor.Include5Dir": "${workspaceFolder}"
  }
  ```
- **Third-party Libraries**: If you use libraries like `JAson.mqh` and clangd reports "Unknown type" errors, you have two options:

      **Option A** - Add to settings (global, affects all files):
      ```json
      {
          "mql_tools.Clangd.ForcedIncludes": [
              "Include/JAson.mqh"
          ]
      }
      ```

      **Option B** - Add conditional include in your code (per-file):
      ```mql5
      #ifdef __clang__
      #include <JAson.mqh>
      #endif
      ```

  This include is only seen by clangd and ignored by MetaEditor.

### MetaEditor on macOS / Linux (Wine)

On non-Windows platforms you can run MetaEditor through Wine while keeping the same workflow.

1. Install Wine (`wine64` or `wine`) and MetaTrader/MetaEditor inside a Wine prefix.
2. Point the extension to your MetaEditor executable (host path inside the Wine prefix), for example:

   ```json
   {
     "mql_tools.Metaeditor.Metaeditor5Dir": "${workspaceFolder}/../drive_c/Program Files/MetaTrader 5/MetaEditor64.exe"
   }
   ```

3. Enable the Wine wrapper and (optionally) configure the Wine binary:

   ```json
   {
     "mql_tools.Wine.Enabled": true,
     "mql_tools.Wine.Binary": "wine64" // or "wine", or full path like "/usr/local/bin/wine64"
   }
   ```

When `mql_tools.Wine.Enabled` is `true` on macOS/Linux:

- Compile / Check commands run MetaEditor via Wine instead of executing the `.exe` directly.
- Paths for source files, include directories and logs are automatically converted with `winepath -w`, so MetaEditor sees them as `Z:\\...` paths.
- Behaviour on Windows is unchanged (the wrapper is ignored on Windows, or when `Wine.Enabled` is `false`).

---

### Compile Through MetaEditor (Reload EAs on Charts)

MetaTrader reloads an EA or indicator that runs on a chart only after a compile made inside MetaEditor. A command-line compile rewrites the `.ex4/.ex5`, but the charts keep running the previous build. The two compile commands therefore differ in what happens after the binary is written:

| Command | Key | Behaviour |
| --- | --- | --- |
| `MQL: Compile MQL file` | `Ctrl+Shift+X` | Command-line compile only. MetaEditor never opens, charts keep the old build. |
| `MQL: Compile MQL file using script` | `Ctrl+Shift+C` | The same command-line compile fills the Problems panel, then the file is opened in MetaEditor and compiled there, so MetaTrader reloads the programs running on your charts. |

**How the script compile works**

- **Compile (F7) is posted to the MetaEditor window** that shows the file, and only to a MetaEditor of the configured installation. No keystrokes are simulated and no window is activated for it, so it also works while MetaEditor sits behind other windows.
- **One MetaEditor window**: MetaEditor is single-instance. If it is already running, the file opens as a tab of the running instance instead of a second window.
- **The hand-over is awaited**: when an instance was already running, the started process only hands the file over and exits. The compile key is sent after that hand-over finished, so a tab that merely carries the same file name (another folder) is never compiled by mistake.
- **Keys held delay the key briefly**: while a Shift, Ctrl, Alt or Windows key is held, the compile key waits (up to 3 s) so it is not read as a different shortcut. If the key is still held then, F7 is sent anyway and the output line says so.
- **MetaEditor stays open** so you can read the final compile log in its Toolbox. If launching it takes the focus away from VS Code, focus is handed back to the window you were working in.
- **Confirmation**: the `.ex4/.ex5` next to the source must be rewritten within 20 s. If it is not, the Output channel and a warning say so, because then nothing was reloaded on the charts (for example another tab was compiled or MetaEditor shows a dialog).
- **Windows only.** Under Wine the command keeps its previous behaviour; use [Auto-Reload EA After Compile (MT5 Service)](#auto-reload-ea-after-compile-mt5-service) to reload EAs there.

---

### Auto-Reload EA After Compile (MT5 Service)

On Wine/macOS (and any setup where MetaTrader doesn't auto-reload the running EA after compile) you can close the loop with a tiny MT5 Service that watches for flag files written by the post-compile task hook.

A ready-to-use service ships under [`files/CompileListenerService.mq5`](files/CompileListenerService.mq5). Install it with one command, compile in MetaEditor, then start it from **Navigator → Services**.

**Command Palette:** `MQL: Install Compile Listener Service` — copies `CompileListenerService.mq5` directly into your `MQL5/Services/` folder (auto-detected from `mql_tools.Metaeditor.Include5Dir` or inferred from the workspace).

**How it works**

1. The extension's post-compile task hook (`mql_tools.Compile.RunTaskOnSuccess`) runs a VS Code task after a successful compile. Configure that task to write a flag file, e.g. `MQL5/Files/COMPILEFLAGS/<EA>.flag`.
2. `CompileListenerService.mq5` polls the `COMPILEFLAGS` folder once per second. When `<EA>.flag` appears it:
   - deletes the flag file,
   - finds the chart whose `CHART_EXPERT_NAME` matches `<EA>`,
   - calls `ChartApplyTemplate(chartId, "<EA>.tpl")` — which reloads the EA from the named template.

**Service inputs**

| Input             | Default                 | Purpose                                                                               |
| ----------------- | ----------------------- | ------------------------------------------------------------------------------------- |
| `expertNames`     | `"EA_Name_1,EA_Name_2"` | Comma-separated EA names to watch (no extension). Whitespace around names is trimmed. |
| `showDebugOutput` | `true`                  | Print per-chart scan info and "applying template" lines to the Experts log.           |

**Notes**

- It is a real MT5 service (`#property service` + `OnStart`), so it runs independently of any chart and survives terminal reload.
- For each EA, save a template named `<EA>.tpl` in `MQL5/Profiles/Templates/`. The service applies that template on reload.
- Failures from `FileDelete` and `ChartApplyTemplate` are always logged with `GetLastError()` so silent retry loops are easy to spot.

---

### Live Runtime Log

Monitor your MQL4/MQL5 terminal logs in real-time directly within VS Code—no need to switch to MetaTrader or open external log files.

**Features:**

- **Real-time log tailing**: See log messages as they happen
- **Status bar integration**: Click the status bar item to toggle log monitoring on/off
- **Three tailing modes**: Standard journal logs, real-time LiveLog output, or the shared common-folder LiveLog (visible during strategy-tester runs)

#### Log Modes

| Mode                        | Description                                                                                                                                                                                                            | Latency                        |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| **LiveLog (Real-time)**     | Tails `MQL5/Files/LiveLog.txt` (auto-rotate at 10MB → `LiveLog_YYYY_MM_DD.txt`) - uses `PrintLive()` with immediate disk flush                                                                                         | **Instant**                    |
| **LiveLog (Common/Tester)** | Tails `%APPDATA%\MetaQuotes\Terminal\Common\Files\LiveLog.txt` - shared by the terminal **and all strategy-tester agents**, so backtests stream in real-time too. Requires `#define LIVELOG_COMMON` before the include | **Instant** (incl. tester)     |
| **Standard Journal**        | Tails `MQL5/Logs/YYYYMMDD.log` - uses standard `Print()` output                                                                                                                                                        | Delayed (MetaTrader buffering) |

**Why multiple modes?**
MetaTrader's `Print()` buffers output, causing delays in VS Code. **LiveLog** uses a custom library (`LiveLog.mqh`) that writes directly to disk with immediate flush. The **Common/Tester** variant writes to the shared common data folder so strategy-tester runs are visible too.

#### Setting up LiveLog (Real-time) Mode

1. **Install the library**:
   Run `MQL: Install LiveLog Library` from the Command Palette, or start tailing and accept the prompt to install.

2. **Include in your EA**:

   ```mql5
   #include <LiveLog.mqh>
   ```

3. **Use `PrintLive()` or the level-prefixed log functions**:

   ```mql5
   PrintLive("Hello, World!");
   PrintFormatLive("Value: %d, Price: %.5f", 42, 1.23456);

   // Level-prefixed logging (automatically includes source location for Trade Report):
   LogDebug("Debug message");
   LogInfo("Info message");
   LogWarn("Warning message");
   LogError("Error message");
   LogTrade("SIMULATED BUY MARKET");
   ```

   The `Log*()` functions automatically embed `{File:Function:Line}` tags, enabling **click-to-source** navigation in the Trade Report (see below).

4. **Optional - Redirect all Print() calls automatically**:
   Add `#define LIVELOG_REDIRECT` **before** the include to automatically redirect all `Print()` and `PrintFormat()` calls:

   ```mql5
   #define LIVELOG_REDIRECT
   #include <LiveLog.mqh>

   // Now all Print() calls automatically go to LiveLog.txt!
   Print("This will appear in LiveLog.txt");
   PrintFormat("Value: %d", 42);
   ```

5. **Optional - See strategy-tester runs live (common folder)**:
   Tester agents run in their own sandbox, so the default LiveLog file is invisible during backtests. Add `#define LIVELOG_COMMON` **before** the include to write to the shared common data folder instead, then switch the watcher to **LiveLog (Common/Tester)** mode:

   ```mql5
   #define LIVELOG_COMMON
   #include <LiveLog.mqh>

   // Log lands in Common\Files\LiveLog.txt - one real-time file
   // for live charts AND strategy-tester runs
   ```

6. **Optional - Clean session end marker**:
   Call `LiveLogClose()` from your `OnDeinit` to write a "Session Ended" marker:
   ```mql5
   void OnDeinit(const int reason)
   {
      LiveLogClose();  // Optional - writes "Session Ended" marker
      // ... your other cleanup code ...
   }
   ```

**Commands:**

- `MQL: Toggle Live Runtime Log` — Start/stop log tailing
- `MQL: Install LiveLog Library` — Deploy `LiveLog.mqh` to your Include folder
- `MQL: Switch Log Tail Mode (Live/Common/Standard)` — Switch between real-time, common-folder (tester) and standard modes

**Notes:**

- The extension automatically detects MQL version from your active file, workspace folder name, or configured settings
- If the data folder path is not configured, the extension will attempt to infer it from your workspace structure
- Only new log entries are shown (historical logs are not dumped on start)
- `LiveLog.txt` auto-rotates at 10MB (renamed to `LiveLog_YYYY_MM_DD.txt`) to prevent disk space issues

---

### Trade Report Dashboard

Analyze your Strategy Tester results directly in VS Code. The Trade Report parses MT5 tester log files and displays trades, P&L, and log entries in an interactive dashboard.

**Command:** `MQL: Open Trade Report Dashboard`

**Features:**

- Auto-discovers EAs with test runs under `MQL5/Experts/`
- Shows trade summary: count, net P&L, win rate, gross profit/loss, commissions
- Individual trade table with entry/exit prices, SL, TP, lots, and exit reason
- Filterable log viewer (ALL, TRADE, INFO, WARN, DEBUG, ERROR)
- Click any log line number to jump to that line in the `.log` file

#### Source Code Navigation (Click-to-Source)

When using **LiveLog** `Log*()` functions, each log entry and trade automatically includes a source location tag. In the Trade Report, these appear as clickable yellow badges that jump straight to the corresponding line in your MQL source code.

**Setup:** Just use LiveLog's level-prefixed functions — source tags are embedded automatically:

```mql5
#include <LiveLog.mqh>

void OnTick()
{
    LogInfo("Checking for entry signal");

    if (buySignal)
    {
        LogTrade("SIMULATED BUY MARKET");
        LogInfo("Entry: " + DoubleToString(price, 5) + " | SL: " + DoubleToString(sl, 5) + " | TP: " + DoubleToString(tp, 5) + " | Lots: 0.10");
    }
}
```

The Trade Report will show:

- **Source column** in the trades table with clickable entry/exit source links
- **Yellow source badges** on each log entry (e.g. `OnTick:12`) that open the file at that line

> **Note:** Source navigation requires LiveLog. Without it, trades and log entries still appear but without clickable source links.

#### Source Snapshots

Editing your EA after a test run can break `{File:Function:Line}` links. **Source Snapshots** solve this by copying all referenced source files into a `snapshot/` folder next to the log file on first report open.

**Enable it:**

```jsonc
// settings.json
"mql_tools.TradeReport.SnapshotSources": true
```

When a snapshot exists the Trade Report shows **two clickable badges** per source location:

- **Green badge** — opens the **snapshot** (frozen copy from test time, line numbers always match)
- **Yellow badge** — opens the **current** (live) file in your workspace

The dashboard also marks runs that have a snapshot with a small **snapshot** label.

> **Warning:** Enabling this setting increases disk usage because a full copy of every referenced source file is stored per run. If you run many tests the extra space can add up — disable the setting or delete `snapshot/` folders you no longer need.

---

### Run Backtest

Launch an MT5 Strategy Tester run for your EA directly from VS Code — without touching the MetaTrader UI.

**Requires:** TradeReportServer running (or auto-started) and a `tester.ini` file in the EA's folder.

**How to use:**

1. Open any `.mq5`, `.mq4`, or `.mqh` file belonging to your EA.
2. Press `Ctrl+Alt+T`, click the **⚗ Run Backtest** button in the editor title bar, or run `MQL: Run Backtest` from the Command Palette.
3. Select the EA (auto-detected from your current file, or pick from a list).
4. Choose the symbol and date range (pre-filled from `tester.ini`).
5. MT5 launches the Strategy Tester in the background. A progress notification tracks elapsed time.
6. When the test finishes, the **Trade Report Dashboard** opens automatically with the new results.

**Settings:**

| Setting                                    | Default | Description                                                                                                                                                                                                               |
| ------------------------------------------ | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mql_tools.Backtest.PromptForParameters`   | `true`  | Show symbol/date prompts before running. Set `false` to use `tester.ini` defaults silently.                                                                                                                               |
| `mql_tools.Backtest.AutoOpenReport`        | `true`  | Open the Trade Report Dashboard when the test completes.                                                                                                                                                                  |
| `mql_tools.Backtest.VisualMode`            | `null`  | `true`/`false` forces `Visual=1`/`Visual=0` in the generated `tester.ini` (visual chart testing). `null` keeps the EA's INI value.                                                                                        |
| `mql_tools.Backtest.KeepTerminalOpen`      | `null`  | `true` writes `ShutdownTerminal=0` so MT5 stays open after the test; `false` writes `ShutdownTerminal=1`. `null` keeps the EA's INI value. An open terminal can block the next launch (one MT5 instance per data folder). |
| `mql_tools.Backtest.MonitorTimeoutMinutes` | `10`    | Minutes to monitor a running test before giving up. Only stops the VS Code progress notification — the MT5 test keeps running. Increase for visual mode or long date ranges.                                              |
| `mql_tools.Backtest.AutoStartServer`       | `true`  | Auto-start TradeReportServer if it isn't already running.                                                                                                                                                                 |
| `mql_tools.Backtest.ServerDir`             | empty   | Optional path to the TradeReportServer Node.js package folder. When empty, auto-start uses `<MQL5 data folder>/Tools/TradeReportServer`.                                                                                  |
| `mql_tools.Backtest.ServerPort`            | `3002`  | Port used by TradeReportServer.                                                                                                                                                                                           |
| `mql_tools.ShowButton.RunBacktest`         | `true`  | Show/hide the toolbar button on MQL files.                                                                                                                                                                                |

**Notes:**

- The test runs fully inside MT5 — cancelling the VS Code progress notification only stops monitoring, not the MT5 test itself.
- A `tester.ini` file must exist in the EA's folder (e.g. `Experts/Trading/MyEA/tester.ini`) for the server to know the default test configuration.
- `mql_tools.Metaeditor.Include5Dir` should point to the MQL5 data folder (the folder containing `Include`, `Experts`, `Logs`, etc.). On Linux/Wine this is usually a host path under your Wine prefix, for example `/home/<user>/.wine/drive_c/Program Files/<Vendor> MT5 Terminal/MQL5`.
- If your terminal does not contain `MQL5/Tools/TradeReportServer`, set `mql_tools.Backtest.ServerDir` to the actual TradeReportServer package folder, or set `mql_tools.Backtest.AutoStartServer` to `false` and start the server manually on `mql_tools.Backtest.ServerPort`.

---

### Backtest Setup

#### `tester.ini` File Location and Format

Each EA requires a `tester.ini` configuration file in its folder:

```
MQL5/Experts/<YourEA>/tester.ini
```

Copy the template from [`docs/backtest/artifacts/tester.ini.example`](docs/backtest/artifacts/tester.ini.example) and adjust values for your EA.

**Required fields in the `[Tester]` section:**

| Field      | Description                            | Example      |
| ---------- | -------------------------------------- | ------------ |
| `Expert`   | EA name (without `.ex5` extension)     | `MyEA`       |
| `Symbol`   | Trading symbol                         | `EURUSD`     |
| `FromDate` | Start date (format: `YYYY.MM.DD`)      | `2025.01.01` |
| `ToDate`   | End date (format: `YYYY.MM.DD`)        | `2025.01.31` |
| `Period`   | Timeframe (optional, defaults to `M1`) | `M5`         |

**Date format:** All dates must use the `YYYY.MM.DD` format (e.g., `2025.01.31`).

**Example `tester.ini`:**

```ini
[Tester]
Expert=MyEA
Symbol=EURUSD
Period=M5
Model=0
ExecutionMode=0
Optimization=0
FromDate=2025.01.01
ToDate=2025.01.31

[Inputs]
RiskPercentage=1.0||1||0.1||10||Y
```

#### VS Code Settings for Backtesting

| Setting                                  | Description                                                                                              |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `mql_tools.Backtest.PromptForParameters` | If `true`, prompts for symbol and date before running. If `false`, uses `tester.ini` defaults silently.  |
| `mql_tools.Backtest.TesterLogDir`        | Optional path to MT5's tester agent log directory. Only set if auto-detection fails.                     |
| `mql_tools.Backtest.VisualMode`          | Force visual mode on (`true`) or off (`false`) for every launch. `null` (default) respects the EA's INI. |
| `mql_tools.Backtest.KeepTerminalOpen`    | Keep MT5 open after the test (`true` → `ShutdownTerminal=0`). `null` (default) respects the EA's INI.    |
| `mql_tools.Terminal.Terminal5Dir`        | Path to `terminal64.exe`. Required on all platforms. Auto-detects common locations on Windows.           |
| `mql_tools.Metaeditor.Include5Dir`       | Path to MQL5 data folder (contains `Include`, `Experts`, `Logs`, etc.).                                  |

#### How MT5 Writes the Tester Log

When a backtest runs, MT5's Strategy Tester agent writes logs to a specific directory. The runner finds these logs as follows:

**Windows:**

```
%APPDATA%\MetaQuotes\Tester\<terminal-id>\Agent-127.0.0.1-3000\logs
```

**Linux/macOS (Wine):**

```
<Wine_prefix>/drive_c/users/<user>/AppData/Roaming/MetaQuotes/Tester/<terminal-id>/Agent-127.0.0.1-3000/logs
```

The extension:

1. Auto-detects the log directory based on the terminal identity (derived from `Include5Dir`)
2. Monitors the latest `*.log` file for the completion marker (`MetaTester 5 stopped`)
3. Copies the completed log to the EA's `runs/` folder: `MQL5/Experts/<YourEA>/runs/<timestamp>.log`

If auto-detection fails, set `mql_tools.Backtest.TesterLogDir` to the full path of the agent logs directory.

#### Important Notes

- Each **Run Backtest** command **overwrites** `<MQL5>/tester.ini` with your EA's `tester.ini` plus any parameters chosen for the run. Back up your hand-tuned `<MQL5>/tester.ini` first if you need to preserve it.
- Backtest logs are stored in `MQL5/Experts/<YourEA>/runs/` — each run creates a timestamped `.log` file.
- The Trade Report Dashboard opens automatically after test completion (controlled by `mql_tools.Backtest.AutoOpenReport`).

---

### Arrange MT5 Charts

Tile your MetaTrader 5 chart windows into saved layouts from VS Code. Charts **docked** inside the terminal snap into a grid; charts you **undock** (right-click → uncheck _Docked_) spread across your other monitors.

**Command:** `MQL: Arrange MT5 Charts` — pick a named preset. Or click the **Charts** button in the status bar for fast switching (toggle with `mql_tools.ChartLayout.ShowStatusBarButton`).

Skip the JSON: **`MQL: Edit Chart Layout Presets (Visual)`** opens a webview where you paint grids with the mouse — drag across cells, live validation, and a `settings.json` preview.

Define presets in `mql_tools.ChartLayout.Presets`. Each has a required `docked` grid and an optional `floating` grid for undocked charts. Monitors are numbered 1-based (Windows enumeration order).

```jsonc
"mql_tools.ChartLayout.Presets": [
  // All charts docked, tiled 2×4 inside MT5 on monitor 1.
  { "name": "wall",  "docked": { "monitor": 1, "rows": 2, "cols": 4 } },
  // Docked charts on monitor 1; undocked charts side-by-side on monitor 2.
  { "name": "split", "docked":   { "monitor": 1, "rows": 2, "cols": 3 },
                     "floating": { "monitor": 2, "rows": 1, "cols": 2 } }
]
```

Charts are matched by `SYMBOL,TIMEFRAME` title, so panels (Market Watch, Navigator) are never touched.

**Beyond uniform grids:** a `docked`/`floating` block can use a CSS `grid-template-areas` template for spans (one chart wider or taller than the rest), and naming the cells after timeframes (`M5`, `H1`, …) places charts by timeframe, bound to the active chart's symbol (others minimized).

```jsonc
"mql_tools.ChartLayout.Presets": [
  // Letters = spans: A wide on top, B tall down the right, C wide on the bottom.
  { "name": "tall-right", "docked": { "monitor": 1, "areas": ["A A B", "C C B"] } },
  // Timeframe names = match by timeframe: M5 wide top, H1 tall right, M15 bottom,
  // all from the active chart's symbol; charts of other symbols are minimized.
  { "name": "scalp",      "docked": { "monitor": 1, "areas": ["M5 M5 H1", "M15 M15 H1"] } }
]
```

See the [full guide](docs/chart-layout.md) for the rules (rectangular regions, empty `.` cells, timeframe tokens).

**Several MT5 terminals running?** A preset can pin its terminal with `mt5Path` — the full path to that installation's `terminal64.exe`:

```jsonc
{ "name": "work", "docked": { "monitor": 2, "rows": 2, "cols": 3 },
  "mt5Path": "C:\\MT5-BrokerA\\terminal64.exe" }
```

Without a pin, the only running instance is targeted automatically; when several run, a picker lists each one (window title, exe path, PID) and offers a copy-ready `"mt5Path"` snippet to pin the preset for next time.

> **Platforms:** native on Windows (PowerShell worker). On macOS / Linux / Wine it works through a one-time terminal service — `ArrangeLayoutService.mq5` executes the moves from inside MT5, so docked charts tile there too, across all monitors. See the [Wine setup guide](docs/chart-layout.md#wine--linux--macos-terminal-service).

**Full guide:** [docs/chart-layout.md](docs/chart-layout.md).

---

### MQL Debugger (Real-Time Variable Inspection)

Debug your MetaTrader Expert Advisors and Scripts directly from VS Code. The extension injects telemetry at your breakpoints, compiles an instrumented build, and streams variable states to a live debug dashboard — no MetaEditor debugger needed.

**How to use:**

1. Open the `.mq5`, `.mq4`, or `.mqh` file you want to debug.
2. Place breakpoints in the editor margin (click to the left of the line numbers) where you want to inspect variables.
3. Click the **Start Debugging** (bug icon) button in the editor title bar, or press `Ctrl+Alt+D`, or run `MQL: Start Debugging` from the Command Palette.
   - _Starting from an `.mqh` file automatically resolves dependencies and asks which main EA to instrument._
4. The extension will automatically:
   - Deploy `MqlDebug.mqh` to your MetaTrader `Include/` folder (always up to date).
   - Instrument all relevant source files (main EA + included headers with breakpoints).
   - Compile a temporary `*.mql_dbg_build.ex5` file without touching your original `.ex5`.
   - Start watching the debug log file.
   - Open the **MQL Debug panel** in VS Code.
5. In MetaTrader, attach the newly compiled EA/Script to a chart.
6. As the EA executes and hits breakpoints, variables populate and update in real-time in the debug dashboard.
7. When finished, click **Stop Session** in the notification or run `MQL: Stop Debugging`.

#### What variables are automatically watched

At each breakpoint the extension automatically collects variables into two tiers depending on the `mql_tools.Debug.DetailLevel` setting:

**Default mode** (always active):

| Source                                                | Example                                      |
| ----------------------------------------------------- | -------------------------------------------- |
| Function parameters                                   | `double price`, `int magic`                  |
| Local variables declared before the breakpoint        | `int bar = 0;`                               |
| Member access expressions used in the function        | `g_timers.lastTime`, `this.m_count`, `a.b.c` |
| Implicit class members referenced near the breakpoint | `m_lotSize` used inside a class method       |

**Deep Analysis mode** (`mql_tools.Debug.DetailLevel: deepAnalysis`) — additionally:

| Source                                                               | Example                         |
| -------------------------------------------------------------------- | ------------------------------- |
| Global primitive variables referenced within ±15 lines               | `g_spread`, `g_signal`          |
| `input` / `sinput` parameter variables (always, no proximity filter) | `InpLotSize`, `InpMaxOrders`    |
| Primitive fields of local class-typed variables                      | `order.lots`, `order.openPrice` |

**Supported types:** `int`, `uint`, `short`, `ushort`, `char`, `uchar`, `long`, `ulong`, `double`, `float`, `string`, `bool`, `datetime`, `color`, common `ENUM_*` types, and arrays of numeric types.

#### Manual watch annotations

Add a `// @watch` comment near any breakpoint to explicitly name variables that should be watched, even if the auto-detector would miss them:

```mql5
// @watch myVar otherVar
SomeFunction();  // ← breakpoint here
```

Multiple variables can be listed on one line. Annotated variables are always watched first.

#### Breakpoint conditions

VS Code conditional breakpoints are fully supported. Set a condition in the breakpoint editor and the injected code wraps the telemetry in an `if` block — the EA only pauses when the condition is true.

#### Pause / Continue (blocking breakpoints)

Each breakpoint injects a `MQL_DBG_PAUSE` call that spin-waits until you press **Continue** or **Stop** in VS Code. This lets you inspect a frozen state before the EA resumes.

> **Warning:** The EA thread is fully blocked while paused. No `OnTick`/`OnTimer` events fire. Use only on demo accounts or in the Strategy Tester.
> Auto-resumes after 120 seconds as a safety failsafe.

#### Call stack tracking

Functions containing breakpoints automatically get `ENTER`/`EXIT` instrumentation injected, so the debug dashboard shows a live call stack as functions are entered and returned.

#### Settings

| Setting                               | Default   | Description                                                                                                         |
| ------------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------- |
| `mql_tools.Debug.DetailLevel`         | `default` | `default`: locals + member access. `deepAnalysis`: also global primitives, `input` vars, and class field expansion. |
| `mql_tools.ShowButton.StartDebugging` | `true`    | Show/hide the toolbar bug button on MQL files.                                                                      |

**Notes:**

- Class-typed variables are not serialized directly (would cause compile errors). Only their primitive/enum fields are watched.
- If an injection point is unsafe (e.g. inside a braceless single-line block), the debugger warns and skips that line. Use `// @watch` or add a statement to create a safe injection point.
- The instrumented build uses `.mql_dbg_build` in the filename — never commit or deploy these files.

---

### Troubleshooting clangd diagnostics (MQL-specific)

If you open built-in examples like `MQL5/Experts/Examples/MACD/MACD Sample.mq5` and see a large number of clangd errors, work through the steps below.

1. **Make sure the workspace is configured**
   - Run `MQL: Create configuration` (from the Command Palette) once per workspace root.
   - This command:
     - Updates `.vscode/settings.json` with the required `clangd.fallbackFlags`.
     - Generates a `.clangd` file in the workspace to suppress many MQL-specific false positives.

2. **Verify include paths**
   - The extension adds `-I` flags for your MQL4/MQL5 root and its `Include` directory based on your MetaEditor path.
   - If your MetaTrader installation lives in a non-standard location, set the appropriate `mql_tools.Metaeditor.*` settings (for example `Metaeditor5Dir` and `Include5Dir`), then run `MQL: Create configuration` again.
   - Advanced: you can manually extend `clangd.fallbackFlags` in `.vscode/settings.json` with extra `-I...` or `-include...` flags; MQL Clangd merges its own flags with your existing ones instead of overwriting them.

3. **Add forced includes for framework / library headers**
   - For additional frameworks or helper headers that define lots of types or functions used by your project, prefer:
     - `mql_tools.Clangd.ForcedIncludes` (global, for all MQL projects), or
     - `#ifdef __clang__` includes inside specific `.mq4/.mq5` files (per-file).
   - This is often enough to fix "unknown type/function" diagnostics without changing how MetaEditor compiles your code.

4. **Tuning diagnostics via the generated `.clangd` file**
   - The `.clangd` file generated by the extension already suppresses many diagnostics that are known to be noisy for MQL (preprocessor directives, array peculiarities, overload resolution differences, and so on).
   - If you still hit a clangd-only warning that is harmless in MQL, put the cursor on it and run **`MQL: Report Noisy Diagnostic`** — it suppresses the clangd flag in the workspace `.clangd` for you, or copies a ready-to-paste report for a GitHub issue.
     - Manual route: open the `.clangd` file at the workspace root and add the diagnostic ID to the `Diagnostics: Suppress:` list.
   - This gives you fine-grained control over which clangd checks remain active.

   **Tip: Intentional assignment in conditions**

   If you see "Possible assignment in condition" for intentional code like `if(ticket = OrderSend(...))`, you can silence it by adding extra parentheses:

   ```mql5
   // Warning: assignment in condition
   if (ticket = OrderSend(...)) { }

   // No warning: extra parentheses signal intent
   if ((ticket = OrderSend(...))) { }
   ```

5. **Cleaning up old configuration**
   - Leftover `clangd.fallbackFlags` from other extensions (e.g. the original MQL Tools) can cause issues. Remove stale flags from `.vscode/settings.json`, then re-run `MQL: Create configuration`.

---

### FAQ: Common Questions

#### How can I make clang-format more relaxed for MQL code?

If clang-format is reformatting your MQL code in ways you don't like, you have several options:

1. **Disable formatting entirely for MQL files** (recommended for MQL):
   Add this to your `.clangd` file:

   ```yaml
   ---
   If:
     PathMatch: .*\.(mq4|mq5|mqh)
   Diagnostics:
     # ... your existing suppressions
   Style:
     # Disable clang-format for MQL files
     DisableFormat: true
   ```

2. **Customize clang-format style**:
   Create a `.clang-format` file in your workspace root with relaxed settings:

   ```yaml
   BasedOnStyle: LLVM
   IndentWidth: 3
   ColumnLimit: 0
   AllowShortFunctionsOnASingleLine: All
   AllowShortIfStatementsOnASingleLine: true
   AllowShortLoopsOnASingleLine: true
   BreakBeforeBraces: Attach
   SpaceAfterCStyleCast: false
   ```

3. **Use MetaEditor's formatting instead**:
   Since MetaEditor has its own formatting rules, you might prefer to format MQL code in MetaEditor and disable clang-format in VS Code entirely.

#### Is it risky to suppress so many diagnostics?

**Short answer:** For MQL code, it's necessary and safe.

**Why we suppress diagnostics:**

- MQL is **not standard C++**. It has different syntax, keywords, and semantics.
- clangd is a C++ language server that doesn't natively understand MQL-specific features like:
  - `#property` and `#import` directives
  - `input` and `sinput` keywords
  - `export` modifier
  - Flexible arrays in classes
  - Different type conversion rules
  - Different overload resolution
  - MQL's custom string type

**What we suppress:**

- **False positives**: Errors that clangd reports but are valid MQL code
- **MQL-specific syntax**: Features that don't exist in standard C++
- **Type system differences**: MQL is more permissive with conversions

**What we DON'T suppress:**

- Logic errors in your code
- Undefined variables (that aren't MQL built-ins)
- Type mismatches that would also fail in MQL
- Most code completion and IntelliSense features

**The trade-off:**

- ✅ You get excellent IntelliSense, code completion, and navigation
- ✅ You avoid hundreds of false-positive errors
- ⚠️ You might miss some edge-case C++ errors (but MetaEditor will catch them during compilation)

**Best practice:** Use both tools together:

- Use VS Code + clangd for editing, navigation, and IntelliSense
- Use MetaEditor for final compilation and testing
- If you see a real error, add it to your `.clangd` suppressions only if it's a false positive and report an issue to this repository.

#### Can I add more diagnostic suppressions?

Yes! If you encounter additional false positives:

1. **Identify the diagnostic code**:
   - Hover over the error in VS Code
   - Look for the diagnostic code in brackets, e.g., `[unknown_typename]` or `[-Wunused-variable]`

2. **Add it to `.clangd`**:
   Open the `.clangd` file in your workspace root and add the code to the `Suppress` list:

   ```yaml
   Diagnostics:
     Suppress:
       # ... existing suppressions
       - your_diagnostic_code_here
   ```

3. **Save and reload**:
   The changes should take effect immediately. If not, reload the VS Code window.

## Preserving Custom Diagnostic Suppressions

The `.clangd` file is generated by the "MQL: Create configuration" command. If you have added custom diagnostic suppressions, you can preserve them when re-running the command.

Configuration option: `mql_tools.Clangd.PreserveSuppressions`

- **prompt** (default): Ask whether to merge suppressions each time
- **always**: Automatically merge existing suppressions
- **never**: Always overwrite the `.clangd` file

Merging combines your custom suppressions with the defaults, deduplicating automatically. Set this in your VS Code settings (`.vscode/settings.json` or global settings):

```json
{
  "mql_tools.Clangd.PreserveSuppressions": "always"
}
```

If set to "prompt", you'll see a choice dialog when an existing `.clangd` is found.

## CI & Publishing (Maintainers)

Two GitHub Actions pipelines keep releases safe:

- **CI** (`.github/workflows/ci.yml`) runs on every PR and push to `main`.
- **Publish** (`.github/workflows/publish.yml`) runs only when you fire it manually.

Why two pipelines: building artifacts is cheap and automatic, but pushing to two public stores should be a deliberate human decision, never a side effect of a push.

### CI pipeline

- **Lint + unit tests** (Linux): fast feedback, and it proves the extension core stays platform-independent.
- **VS Code extension tests** (Windows): `@vscode/test-electron` launches real VS Code, matching the environment most users have.
- **Package VSIX**: builds a VSIX from the same source and scripts the stores get and uploads it as a workflow artifact, handy for smoke-installing any PR or release candidate. The channel (pre-release vs stable) is auto-detected from the CHANGELOG section header (`## X.Y.Z (pre-release)`). Note: the Publish pipeline builds its own VSIX from the same source rather than downloading this artifact, keeping one packaging code path for CI and local publishing.
- **Tag + GitHub Release**: when a commit titled `release: mql-clangd vX.Y.Z` lands on `main`, CI creates tag `vX.Y.Z` and a GitHub Release with the VSIX attached. Why: stable download links for every shipped version, plus free release diffs once tags exist.
- **MetaEditor compile smoke** (advisory): silently installs MT5, compiles `files/*.mq5` headlessly, and fails on compile errors. Advisory on purpose: it depends on a MetaQuotes download, so it can never block a merge. It parses the compile log instead of the exit code, because `metaeditor64.exe` returns `1` even on success.

### Publish pipeline

Run it from **Actions → Publish → Run workflow**: pick the target (Marketplace, Open VSX, or both) and the pre-release flag, after the release commit's CI run is green.

Required repository secrets (Settings → Secrets and variables → Actions):

- **`VSCE_PAT`**: Azure DevOps token with Marketplace *Manage* scope.
- **`OVSX_PAT`**: open-vsx.org access token.

The pipeline writes them into `.vscode/.env.json` (git-ignored) and reuses `scripts/publish.js` unchanged, so local and CI publishing share one code path.

### Release flow, end to end

1. Merge feature PRs and let CI go green.
2. On `main`: bump the version (`node scripts/bump-version.js`), fill the CHANGELOG section, commit as `release: mql-clangd vX.Y.Z`, and push. Push the release commit on its own (or as the last commit of a push): the release job keys off the push's last commit message, and a version guard fails loudly if the release commit is not the tip. CI tags the release and attaches the VSIX.
3. Smoke-check the VSIX artifact from the CI run if you want.
4. Run the **Publish** workflow and verify both stores.
