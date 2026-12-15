import { Outlet } from '@tanstack/react-router';
import { Maximize2, Menu, Minimize2, Moon, Sun } from 'lucide-react';
import { useEffect, useState } from 'react';

import { ConsoleOnboardingReminder } from '../features/onboarding/reminder/console-onboarding-reminder';
import { usePreferences } from '../features/preferences/preferences-provider';
import {
  ConnectionState,
  useRuntimeConnection,
  type RuntimeConnectionState,
} from '../ui/compositions/connection-state';
import { Button } from '../ui/primitives/button';
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogTrigger,
} from '../ui/primitives/dialog';
import { toast } from '../ui/primitives/toast';
import { AppNavigation } from './app-navigation';

const sidebarPreference = 'gantry.console.sidebar-collapsed';

function readSidebarPreference() {
  try {
    return localStorage.getItem(sidebarPreference) === 'true';
  } catch (error) {
    if (!(error instanceof DOMException)) throw error;
    return false;
  }
}

export function AppShell() {
  const [navigationOpen, setNavigationOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(readSidebarPreference);
  const [online, setOnline] = useState(() => navigator.onLine);
  const { effectiveTheme, setTheme } = usePreferences();
  const runtime = useRuntimeConnection();
  const nextTheme = effectiveTheme === 'dark' ? 'light' : 'dark';
  const runtimeState: RuntimeConnectionState =
    !online || runtime.isError
      ? 'unavailable'
      : runtime.isPending
        ? 'checking'
        : runtime.data.status;

  useEffect(() => {
    const sync = () => setOnline(navigator.onLine);
    window.addEventListener('online', sync);
    window.addEventListener('offline', sync);
    return () => {
      window.removeEventListener('online', sync);
      window.removeEventListener('offline', sync);
    };
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(sidebarPreference, String(collapsed));
    } catch (error) {
      if (!(error instanceof DOMException)) throw error;
    }
  }, [collapsed]);

  useEffect(() => {
    const desktop = window.matchMedia('(min-width: 48rem)');
    const closePhoneMenu = () => {
      if (desktop.matches) setNavigationOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        !desktop.matches ||
        event.defaultPrevented ||
        event.repeat ||
        !(event.metaKey || event.ctrlKey) ||
        event.altKey ||
        event.shiftKey ||
        event.key.toLowerCase() !== 'b' ||
        (event.target instanceof HTMLElement &&
          (event.target.isContentEditable ||
            event.target.closest('input, textarea, select, [role="dialog"]')))
      )
        return;
      event.preventDefault();
      setCollapsed((value) => !value);
    };
    desktop.addEventListener('change', closePhoneMenu);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      desktop.removeEventListener('change', closePhoneMenu);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  return (
    <div className="console-shell" data-collapsed={collapsed || undefined}>
      <a
        className="absolute top-[-48px] left-3 z-30 bg-ink px-3 py-2 text-sm text-ink-on focus-visible:top-3"
        href="#main-content"
      >
        Skip to content
      </a>
      <aside
        id="primary-navigation"
        aria-label="Primary navigation"
        className="console-sidebar"
      >
        <AppNavigation
          collapsed={collapsed}
          onToggleCollapse={() => setCollapsed((value) => !value)}
        />
      </aside>
      <div className="min-w-0">
        <header
          className="console-header"
          data-connected={runtimeState === 'connected'}
        >
          <Dialog open={navigationOpen} onOpenChange={setNavigationOpen}>
            <DialogTrigger asChild>
              <Button
                size="icon"
                variant="outline"
                className="size-11 md:hidden"
                aria-label="Open navigation"
              >
                <Menu aria-hidden="true" />
              </Button>
            </DialogTrigger>
            <DialogContent
              drawer
              aria-describedby={undefined}
              className="top-0 left-0 h-dvh w-[min(288px,100vw)] max-w-none translate-x-0 translate-y-0 overflow-y-auto rounded-none border-0 bg-surface px-3 py-4 shadow-drawer sm:max-w-none [&_a]:min-h-11 [&_[data-slot=dialog-close]]:size-11"
            >
              <DialogTitle className="sr-only">Navigation</DialogTitle>
              <AppNavigation onNavigate={() => setNavigationOpen(false)} />
            </DialogContent>
          </Dialog>
          <div className="sr-only">
            <ConnectionState state={runtimeState} />
          </div>
          <div className="ml-auto flex items-center gap-2.5">
            <Button
              size="icon"
              variant="outline"
              className="size-11 md:size-[30px]"
              aria-label={`Switch to ${nextTheme} theme`}
              title={`Switch to ${nextTheme} theme`}
              onClick={() => setTheme(nextTheme)}
            >
              {effectiveTheme === 'dark' ? (
                <Sun aria-hidden="true" />
              ) : (
                <Moon aria-hidden="true" />
              )}
            </Button>
            <FullscreenButton />
          </div>
        </header>
        <main id="main-content" tabIndex={-1} className="console-content">
          {online ? null : (
            <p
              className="mb-4 rounded-md border border-border bg-surface p-3 text-text"
              role="status"
            >
              You are offline. Reconnect to use the Console.
            </p>
          )}
          <ConsoleOnboardingReminder />
          <Outlet />
        </main>
      </div>
    </div>
  );
}

function FullscreenButton() {
  const [fullscreen, setFullscreen] = useState(() =>
    Boolean(document.fullscreenElement),
  );

  useEffect(() => {
    const sync = () => setFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', sync);
    return () => document.removeEventListener('fullscreenchange', sync);
  }, []);

  async function toggleFullscreen() {
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else {
        await document.documentElement.requestFullscreen();
      }
    } catch (error) {
      if (!(error instanceof TypeError || error instanceof DOMException)) {
        throw error;
      }
      toast.error(
        'Full screen is unavailable. Check your browser settings or continue in this window.',
      );
    }
  }

  const label = fullscreen ? 'Exit full screen' : 'Enter full screen';
  return (
    <Button
      aria-label={label}
      className="hidden size-[30px] md:inline-flex"
      size="icon"
      title={label}
      variant="outline"
      onClick={() => void toggleFullscreen()}
    >
      {fullscreen ? (
        <Minimize2 aria-hidden="true" />
      ) : (
        <Maximize2 aria-hidden="true" />
      )}
    </Button>
  );
}
