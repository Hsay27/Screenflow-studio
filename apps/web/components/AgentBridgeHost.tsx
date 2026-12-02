'use client';
/**
 * Keeps the Claude Code bridge alive on every page (dashboard and editor), so
 * an agent can list, open and import projects without a human opening one
 * first. Mounted once in the root layout.
 *
 * - `?agent=1` turns the bridge switch on for this browser profile (used by
 *   `sf-cli start`). It grants nothing by itself: callers still need the
 *   bridge token in ~/.screenflow/agent-bridge.json.
 * - The heavy editor/AI code is only loaded when the switch is on.
 */
import { usePathname, useRouter } from 'next/navigation';
import { useEffect } from 'react';

const REMEMBER_KEY = 'screenflow.claudeBridge';

export function AgentBridgeHost() {
  const router = useRouter();
  const pathname = usePathname();

  useEffect(() => {
    // Client-side navigation for agent tools (open_project, imports).
    const w = window as unknown as { __screenflowNavigate?: (href: string) => void };
    w.__screenflowNavigate = (href) => router.push(href);
    return () => {
      delete w.__screenflowNavigate;
    };
  }, [router]);

  useEffect(() => {
    let on = false;
    try {
      const url = new URL(window.location.href);
      if (url.searchParams.get('agent') === '1') {
        localStorage.setItem(REMEMBER_KEY, '1');
        url.searchParams.delete('agent');
        window.history.replaceState(null, '', url.pathname + url.search + url.hash);
      }
      on = localStorage.getItem(REMEMBER_KEY) === '1';
    } catch {
      on = false;
    }
    if (!on) return;
    let cancelled = false;
    void import('@/lib/agent-bridge/client').then((bridge) => {
      if (cancelled) return;
      bridge.restoreClaudeBridge();
      bridge.bridgePageChanged();
    });
    return () => {
      cancelled = true;
    };
  }, [pathname]);

  return null;
}
