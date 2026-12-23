import { useCallback, useEffect, useRef, useState } from "react";
import {
  clearAuthSession, isDefinitiveAuthFailure, loadAuthConfig, loadNetworkIdentity,
  restoreAuthSession, signOut, subscribeAuthSession, validAuthSession,
  type AuthSession, type NetworkIdentity, type PublicAuthConfig,
} from "../auth";

export function useEngineSession() {
  const [config, setConfig] = useState<PublicAuthConfig>({ enabled: false });
  const [ready, setReady] = useState(false);
  const [session, setSession] = useState<AuthSession | null>(null);
  const [identity, setIdentity] = useState<NetworkIdentity | null>(null);
  const current = useRef<AuthSession | null>(null);
  const [attempt, setAttempt] = useState(0);
  const replace = useCallback((next: AuthSession | null, role: NetworkIdentity | null = null) => {
    current.current = next;
    setSession(next);
    setIdentity(role);
  }, []);

  useEffect(() => {
    let active = true;
    setReady(false);

    async function restore() {
      const settings = await loadAuthConfig();
      if (!active) return;
      const next = await restoreAuthSession(settings);
      if (!active) return;
      setConfig(settings);
      replace(next);
    }
    void restore().catch(() => {
      if (active) setConfig({ enabled: false });
    }).finally(() => { if (active) setReady(true); });
    return () => { active = false; };
  }, [attempt, replace]);

  useEffect(() => {
    if (ready && config.enabled) return subscribeAuthSession(next => replace(next));
  }, [config.enabled, ready, replace]);

  const getSession = useCallback(async () => {
    const before = current.current;
    if (!before || before.user.id !== session?.user.id) return null;
    try {
      const next = await validAuthSession(config, before);
      if (current.current === before && next !== before) replace(next);
      return current.current?.user.id === before.user.id ? current.current : null;
    } catch (error) {
      if (current.current !== before) return null;
      if (!isDefinitiveAuthFailure(error) && before.expiresAt > Date.now()) return before;
      if (isDefinitiveAuthFailure(error)) clearAuthSession();
      replace(null);
      return null;
    }
  }, [config, replace, session?.user.id]);

  useEffect(() => {
    if (!session) return;
    let active = true;
    let timer: number;
    function schedule() {
      if (!active || !current.current) return;
      const remaining = current.current.expiresAt - Date.now();
      timer = window.setTimeout(() => void getSession().then(schedule),
        remaining > 90_000 ? remaining - 90_000 : Math.max(1000, Math.min(remaining, 15_000)));
    }
    schedule();
    const visible = () => { if (!document.hidden) void getSession(); };
    document.addEventListener("visibilitychange", visible);
    return () => {
      active = false;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [session, getSession]);

  const retryRole = useCallback(async () => {
    const next = await getSession();
    if (!next) return;
    const role = await loadNetworkIdentity(next.accessToken);
    if (current.current === next) setIdentity(role);
  }, [getSession]);

  return {
    config, setConfig, ready, session, identity, replace, getSession, retryRole,
    retry: () => setAttempt(n => n + 1),
    logout: () => {
      const previous = current.current;
      replace(null);
      if (previous) void signOut(config, previous);
    },
  };
}
