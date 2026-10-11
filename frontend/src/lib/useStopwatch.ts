import { useCallback, useEffect, useRef, useState } from "react";

export type StopwatchPhase = "idle" | "running" | "stopped";

// useStopwatch — секундомер «Enter → старт с 0, счёт вверх».
// idle: 00:00, ожидание старта.
// running: счёт вверх; Enter/действие — стоп (фиксация финального времени).
// stopped: финальное время; Enter/действие — сброс в idle.
// Дополнительно слушает Enter на window (управление с клавиатуры TV).
export function useStopwatch() {
  const [phase, setPhase] = useState<StopwatchPhase>("idle");
  const [elapsed, setElapsed] = useState(0);
  const startAtRef = useRef(0);

  const start = useCallback(() => {
    startAtRef.current = Date.now();
    setElapsed(0);
    setPhase("running");
  }, []);

  const stop = useCallback(() => {
    setElapsed(Math.floor((Date.now() - startAtRef.current) / 1000));
    setPhase("stopped");
  }, []);

  const reset = useCallback(() => {
    setElapsed(0);
    setPhase("idle");
  }, []);

  const toggle = useCallback(() => {
    if (phase === "idle") start();
    else if (phase === "running") stop();
    else reset();
  }, [phase, start, stop, reset]);

  // Тик 4 раза/сек: визуальная плавность, финальное время фиксируется
  // в stop() по Date.now() без потери секунд.
  useEffect(() => {
    if (phase !== "running") return;
    const id = setInterval(() => {
      setElapsed(Math.floor((Date.now() - startAtRef.current) / 1000));
    }, 250);
    return () => clearInterval(id);
  }, [phase]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Enter") return;
      e.preventDefault();
      toggle();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggle]);

  return { phase, elapsed, start, stop, reset, toggle };
}

export function formatStopwatch(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m.toString().padStart(2, "0")}:${s.toString().padStart(2, "0")}`;
}
