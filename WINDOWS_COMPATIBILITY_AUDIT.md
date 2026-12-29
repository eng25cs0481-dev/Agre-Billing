# Windows Compatibility Audit Report

**Date:** 2026-12-29  
**Primary Desktop Target:** Windows (`windows-latest` via Tauri 2 + WebView2)

---

## 1. Keyboard Shortcuts Audit (`useKeyboardShortcuts.ts`)

| Action | Windows Binding | macOS Binding | Verified Behavior |
|---|---|---|---|
| Save / Accept | `Ctrl + S`, `Ctrl + A` | `Cmd + S`, `Cmd + A` | Platform-aware via `MOD_KEY` (`isMac ? 'Cmd' : 'Ctrl'`) |
| New Master Record | `Ctrl + N`, `Alt + C` | `Cmd + N`, `Option + C` | Verified in `MasterListPage.tsx` |
| Delete Master Record | `Ctrl + D`, `Alt + D`, `Delete` | `Cmd + D`, `Option + D`, `Delete` | Suppressed inside text inputs |
| Search / Go To | `Ctrl + G`, `Alt + G` | `Cmd + G`, `Option + G` | **FIXED**: focuses global Go-To input; `Enter` jumps to matching screen |
| Print | `Ctrl + P`, `Alt + P` | `Cmd + P`, `Option + P` | **FIXED**: `@media print` CSS hides UI chrome |
| Close Modal / Back | `Esc` | `Esc` | Priority-ordered (`OrderQueue`, `Preview`, `PrintModal`, `Help`) |
| Tally Function Keys | `F1`–`F9`, `F12` | `F1`–`F9`, `F12` | Calls `e.preventDefault()` to suppress WebView2 defaults (F1 Help, F3 Find, F5 Refresh, F7 Caret, F12 DevTools) |
| Copy / Paste / Cut / Undo / Redo | `Ctrl + C/V/X/Z/Y` | `Cmd + C/V/X/Z/Shift+Z` | Preserved natively inside text inputs (never hijacked) |
| Win-key & AltGr safety | Ignored (`!isMac && e.metaKey`, `AltGraph`) | N/A | Prevents collisions with `Win+D/E/L/P` and international `₹`/`@`/`€` input |
| IME composition safety | Ignored (`e.isComposing \|\| e.keyCode === 229`) | Same | Safe for Hindi / regional keyboard input |

---

## 2. Windows Filesystem, SQLite & Runtime Check

- **SQLite data path:** `tauri-plugin-sql` (`sqlite:agre_billing.db`) resolves to `%APPDATA%\com.agre.billing\agre_billing.db` on Windows (via OS app-data directory API; zero hardcoded POSIX paths in Rust/TS).
- **Database locking:** Fixed `sqlx::SqlitePool` self-deadlock via `opChain` mutex + `PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;` in [tauriSqlite.ts](file:///Users/deves/Codes/Agre%20Billing/desktop/src/db/tauriSqlite.ts).
- **Window sizing:** `tauri.conf.json` sets `1280×800`, min `960×640`, `resizable: true`.
- **Printing:** Added `@media print` CSS in [index.css](file:///Users/deves/Codes/Agre%20Billing/desktop/src/index.css) so WebView2 prints invoice/report content cleanly.
- **File import dialog:** Uses standard HTML `<input type="file" multiple accept=".xml,.xlsx,.csv">` (works natively in WebView2 without extra filesystem plugin permissions).
- **Window alert suppression:** Replaced silent `window.alert()` on `CompanySelectionPage` with inline banners; remaining `alert()`/`prompt()` dialogs should be migrated to custom modals in a follow-up UX pass.

## 3. Build Verification Status

- **macOS `cargo check`:** **PASS** (`0.38s`, 0 errors — `keyring` crate removed).
- **Desktop Vite production bundle:** **PASS** (`223ms`, 0 errors).
- **Windows binary cross-compile on this Mac:** **NOT VERIFIED** (`x86_64-w64-mingw32-gcc` not installed; only `aarch64-apple-darwin` target installed). Full Windows `.exe` verification must be run via `.github/workflows/build-desktop.yml` (`windows-latest`) once staging config & remaining Critical items are resolved.
