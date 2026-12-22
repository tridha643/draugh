import { useCallback, useEffect, useRef, useState } from "react";
import { AGENT_WRITE_GLOW_MS } from "../engine/agentWorking";

export function useAgentWriteGlow() {
  const [agentWrites, setAgentWrites] = useState<ReadonlySet<string>>(() => new Set());
  const timersRef = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const awaitingReadRef = useRef(new Set<string>());

  const startGlow = useCallback((id: string) => {
    const timers = timersRef.current;
    clearTimeout(timers.get(id));
    setAgentWrites((was) => (was.has(id) ? was : new Set([...was, id])));
    timers.set(
      id,
      setTimeout(() => {
        timers.delete(id);
        setAgentWrites((was) => new Set([...was].filter((k) => k !== id)));
      }, AGENT_WRITE_GLOW_MS),
    );
  }, []);

  const glowAgentWrite = useCallback((id: string) => {
    startGlow(id);
    awaitingReadRef.current.add(id);
  }, [startGlow]);

  const restartGlowAfterRead = useCallback(() => {
    const ids = [...awaitingReadRef.current];
    awaitingReadRef.current.clear();
    for (const id of ids) startGlow(id);
  }, [startGlow]);

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      for (const t of timers.values()) clearTimeout(t);
      timers.clear();
    };
  }, []);

  return { agentWrites, glowAgentWrite, restartGlowAfterRead };
}
