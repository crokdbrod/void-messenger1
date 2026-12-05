import { useCallback, useEffect, useState } from 'react';

const SIDEBAR_STORAGE_KEY = 'void_sidebar_collapsed';

function readInitialCollapsedState(): boolean {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return false;
    }
    return window.localStorage.getItem(SIDEBAR_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

function persistCollapsedState(collapsed: boolean): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(SIDEBAR_STORAGE_KEY, collapsed ? 'true' : 'false');
    }
  } catch {
    // Ignore localStorage quota or privacy mode errors
  }
}

function isEditableEventTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (target.isContentEditable) return true;
  return Boolean(target.closest('[contenteditable="true"]'));
}

export interface UseSidebarLayoutResult {
  isSidebarCollapsed: boolean;
  /** True only after expand animation finishes so NavRail popovers are never clipped */
  allowSidebarOverflow: boolean;
  toggleSidebar: () => void;
  setSidebarCollapsed: (collapsed: boolean) => void;
}

/**
 * Isolated desktop sidebar layout state hook with localStorage persistence
 * and global Ctrl+\ / Cmd+\ keyboard shortcut (ignored inside text inputs).
 */
export function useSidebarLayout(): UseSidebarLayoutResult {
  const [isSidebarCollapsed, setIsSidebarCollapsedState] = useState<boolean>(() =>
    readInitialCollapsedState()
  );
  const [allowSidebarOverflow, setAllowSidebarOverflow] = useState<boolean>(
    () => !readInitialCollapsedState()
  );

  const setSidebarCollapsed = useCallback((next: boolean) => {
    setIsSidebarCollapsedState(next);
    persistCollapsedState(next);
  }, []);

  const toggleSidebar = useCallback(() => {
    setIsSidebarCollapsedState((prev) => {
      const next = !prev;
      persistCollapsedState(next);
      return next;
    });
  }, []);

  // Keep overflow clipped during collapse/expand animation, then restore overflow-visible
  // once expanded so NavRail dropdown menus can extend cleanly past the sidebar edge.
  useEffect(() => {
    if (isSidebarCollapsed) {
      setAllowSidebarOverflow(false);
      return;
    }
    const timer = window.setTimeout(() => {
      setAllowSidebarOverflow(true);
    }, 220);
    return () => window.clearTimeout(timer);
  }, [isSidebarCollapsed]);

  // Global desktop shortcut: Ctrl+\ (Windows/Linux) or Cmd+\ (macOS)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
      if (e.code !== 'Backslash' && e.key !== '\\') return;
      if (isEditableEventTarget(e.target)) return;

      // Only toggle on desktop viewports (>= 768px) to avoid affecting mobile state unexpectedly
      if (typeof window !== 'undefined' && window.innerWidth < 768) return;

      e.preventDefault();
      toggleSidebar();
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [toggleSidebar]);

  return {
    isSidebarCollapsed,
    allowSidebarOverflow,
    toggleSidebar,
    setSidebarCollapsed,
  };
}
