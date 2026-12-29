import { useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';

export interface ShortcutConfig {
  key: string;
  ctrl?: boolean;
  alt?: boolean;
  shift?: boolean;
  /** When true, fires even while typing inside an input/textarea/select. */
  allowInInput?: boolean;
  action: () => void;
  description: string;
}

interface Registration {
  getShortcuts: () => ShortcutConfig[];
  priority: number;
}

/** Detect macOS vs Windows/Linux for accurate shortcut labels. */
export const isMac =
  typeof navigator !== 'undefined' &&
  /mac|ipod|iphone|ipad/i.test(
    (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform ||
      navigator.platform ||
      navigator.userAgent
  );

/** Display name for the primary modifier key (`Cmd` on macOS, `Ctrl` on Windows/Linux). */
export const MOD_KEY = isMac ? 'Cmd' : 'Ctrl';

/** Display name for the secondary modifier key (`Option` on macOS, `Alt` on Windows/Linux). */
export const ALT_KEY = isMac ? 'Option' : 'Alt';

/** Format a shortcut chord for UI display using OS-appropriate modifier names. */
export function formatShortcut(chord: { ctrl?: boolean; alt?: boolean; shift?: boolean; key: string }): string {
  const parts: string[] = [];
  if (chord.ctrl) parts.push(MOD_KEY);
  if (chord.alt) parts.push(ALT_KEY);
  if (chord.shift) parts.push('Shift');
  parts.push(chord.key.length === 1 ? chord.key.toUpperCase() : chord.key);
  return parts.join('+');
}

/**
 * Global keyboard dispatcher.
 *
 * All shortcut sets register into one module-level list served by a single
 * window listener. Handlers fire in priority order (highest first), so the
 * relationship between page-level shortcuts and the global F-keys is explicit
 * and stable — it no longer depends on `addEventListener` call order, which
 * used to shift on every route change (the global listener mounts once and
 * stays, while page listeners re-register on each navigation, so after the
 * first navigation the global handler would run *before* the page's and steal
 * events like Escape from a page's modal-close logic).
 */
const registrations: Registration[] = [];
let listening = false;

function isEditableTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  const tag = el.tagName;
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    el.isContentEditable
  );
}

/** Keys that should NOT trigger page shortcuts while the user is editing text. */
const TEXT_EDITING_KEYS = new Set(['Delete', 'Backspace', ' ', 'Spacebar']);

function handleKeyDown(e: KeyboardEvent) {
  // A more specific handler (a modal, or the autocomplete dropdown, which stops
  // propagation before this window listener) already consumed the event.
  if (e.defaultPrevented) return;

  // Never interfere with IME composition (e.g. Hindi/regional/CJK input on Windows).
  if (e.isComposing || e.keyCode === 229) return;

  // On European/international Windows keyboards, AltGr reports both ctrlKey & altKey.
  // Skip AltGr combinations so users can type characters like @, €, ₹ freely.
  if (e.getModifierState?.('AltGraph')) return;

  // Treat Ctrl (Windows/Linux/macOS) and Meta (macOS Command) as primary modifier.
  // On Windows, ignore bare Win-key combinations (metaKey without ctrlKey) so we
  // never collide with OS shortcuts like Win+D, Win+E, Win+P, Win+L.
  const primaryMod = isMac ? e.metaKey || e.ctrlKey : e.ctrlKey;
  if (!isMac && e.metaKey) return;

  const editable = isEditableTarget(e.target);

  // Highest priority first; ties keep registration order (stable sort).
  const ordered = [...registrations].sort((a, b) => b.priority - a.priority);

  for (const reg of ordered) {
    for (const shortcut of reg.getShortcuts()) {
      const isLetter = shortcut.key.length === 1 && /[a-z]/i.test(shortcut.key);
      const code = e.code || '';
      const keyMatch =
        e.key === shortcut.key ||
        e.key.toLowerCase() === shortcut.key.toLowerCase() ||
        (isLetter && code.toLowerCase() === `key${shortcut.key.toLowerCase()}`);
      const ctrlMatch = !!shortcut.ctrl === primaryMod;
      const altMatch = !!shortcut.alt === e.altKey;
      const shiftMatch = !!shortcut.shift === e.shiftKey;

      if (!keyMatch || !ctrlMatch || !altMatch || !shiftMatch) continue;

      // Suppress unmodified single printable characters and text-editing keys
      // (Delete, Backspace, Space) while the user is editing a form field.
      // Function keys (F1–F12), Escape, Enter and Ctrl/Alt chords continue to
      // work inside inputs so data-entry voucher screens stay keyboard-first.
      if (
        editable &&
        !shortcut.allowInInput &&
        !shortcut.ctrl &&
        !shortcut.alt &&
        (shortcut.key.length === 1 || TEXT_EDITING_KEYS.has(shortcut.key))
      ) {
        continue;
      }

      e.preventDefault();
      e.stopPropagation();
      shortcut.action();
      return;
    }
  }
}

function ensureListening() {
  if (listening) return;
  window.addEventListener('keydown', handleKeyDown);
  listening = true;
}

function maybeStopListening() {
  if (listening && registrations.length === 0) {
    window.removeEventListener('keydown', handleKeyDown);
    listening = false;
  }
}

/**
 * Register a set of keyboard shortcuts — TallyPrime-inspired navigation.
 *
 * `priority` controls precedence when more than one set matches the same key.
 * Page-level shortcuts use the default (0); global navigation uses a lower
 * value so a page can always override it. The live shortcut list is read from a
 * ref, so callers may pass a freshly-built array each render without churn.
 */
export function useKeyboardShortcuts(shortcuts: ShortcutConfig[], priority = 0) {
  const shortcutsRef = useRef(shortcuts);
  shortcutsRef.current = shortcuts;

  useEffect(() => {
    const reg: Registration = { getShortcuts: () => shortcutsRef.current, priority };
    registrations.push(reg);
    ensureListening();
    return () => {
      const i = registrations.indexOf(reg);
      if (i >= 0) registrations.splice(i, 1);
      maybeStopListening();
    };
  }, [priority]);
}

/** Priority for the always-mounted global shortcuts — below any page. */
const GLOBAL_PRIORITY = -100;

export interface GlobalShortcutHandlers {
  onChangeDate?: () => void;
  onToggleHelp?: () => void;
  onFocusSearch?: () => void;
}

/**
 * Global navigation shortcuts (F-keys, Alt menus, Ctrl/Cmd chords).
 * Mounted once in the app layout. Any page-level handler takes precedence
 * via the priority ordering above.
 */
export function useGlobalShortcuts(handlers: GlobalShortcutHandlers = {}) {
  const navigate = useNavigate();

  useKeyboardShortcuts(
    [
      // Function keys (TallyPrime standard — also suppresses Windows WebView2 defaults
      // like F1 Help, F3 Find, F5 Refresh, F7 Caret Browsing, F12 DevTools)
      {
        key: 'F1',
        action: () => handlers.onToggleHelp?.(),
        description: 'Help & Shortcuts',
      },
      {
        key: 'F2',
        action: () => handlers.onChangeDate?.(),
        description: 'Change Date',
      },
      { key: 'F3', action: () => navigate('/select-company'), description: 'Company Selection' },
      { key: 'F4', action: () => navigate('/transactions/order'), description: 'Order Entry' },
      { key: 'F5', action: () => navigate('/transactions/payment'), description: 'Payment' },
      { key: 'F6', action: () => navigate('/transactions/receipt'), description: 'Receipt' },
      { key: 'F7', action: () => navigate('/transactions/expense'), description: 'Journal / Expense' },
      { key: 'F8', action: () => navigate('/transactions/sale'), description: 'Sales' },
      { key: 'F9', action: () => navigate('/transactions/purchase'), description: 'Purchase' },
      { key: 'F12', action: () => navigate('/settings'), description: 'Configure / Settings' },

      // Navigation & Quit
      { key: 'Escape', action: () => navigate(-1), description: 'Back' },
      { key: 'q', action: () => navigate(-1), description: 'Quit / Back' },
      { key: 'd', action: () => navigate('/reports/daybook'), description: 'Day Book' },

      // Top bar & primary menus (Alt works cleanly on Windows; Ctrl/Cmd mirrors common chords)
      { key: 'k', alt: true, action: () => navigate('/select-company'), description: `Company Menu (${ALT_KEY}+K)` },
      { key: 'k', ctrl: true, action: () => navigate('/select-company'), description: `Company Menu (${MOD_KEY}+K)` },
      { key: 'y', alt: true, action: () => navigate('/utilities/sync'), description: `Data Menu (${ALT_KEY}+Y)` },
      { key: 'z', alt: true, action: () => navigate('/utilities/sync'), description: `Exchange Menu (${ALT_KEY}+Z)` },
      {
        key: 'g',
        alt: true,
        action: () => (handlers.onFocusSearch ? handlers.onFocusSearch() : navigate('/')),
        description: `Go To / Search (${ALT_KEY}+G)`,
      },
      {
        key: 'g',
        ctrl: true,
        action: () => (handlers.onFocusSearch ? handlers.onFocusSearch() : navigate('/')),
        description: `Go To / Search (${MOD_KEY}+G)`,
      },
      { key: 'i', alt: true, action: () => navigate('/utilities/import'), description: `Import Data (${ALT_KEY}+I)` },
      { key: 'e', alt: true, action: () => navigate('/utilities/export'), description: `Export Data (${ALT_KEY}+E)` },
      { key: 'o', alt: true, action: () => navigate('/transactions/order'), description: `Order Entry (${ALT_KEY}+O)` },
      { key: 'p', alt: true, action: () => window.print(), description: `Print (${ALT_KEY}+P)` },
      { key: 'p', ctrl: true, action: () => window.print(), description: `Print (${MOD_KEY}+P)` },
    ],
    GLOBAL_PRIORITY
  );
}
