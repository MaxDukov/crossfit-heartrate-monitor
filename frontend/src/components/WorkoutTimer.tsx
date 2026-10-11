import { useEffect } from "react";
import { formatStopwatch, useStopwatch } from "../lib/useStopwatch";

interface WorkoutTimerProps {
  format: string;
  durationMin: number;
  wodId?: string;
}

// Таймер тренировки: старт с 0, счёт вверх.
// Управление: Enter или кнопка (Старт → Стоп → Сброс).
// Новый WoD (смена wodId) сбрасывает таймер.
export default function WorkoutTimer({ format, durationMin, wodId }: WorkoutTimerProps) {
  const { phase, elapsed, start, stop, reset } = useStopwatch();

  useEffect(() => {
    reset();
  }, [wodId, reset]);

  // EMOM minute indicator
  const emomMinute = format === "emom" ? Math.floor(elapsed / 60) + 1 : 0;

  // Tabata round indicator (20s work / 10s rest)
  const tabataRound =
    format === "tabata"
      ? Math.floor(elapsed / 30) + 1
      : 0;
  const tabataPhase =
    format === "tabata" ? (elapsed % 30 < 20 ? "work" : "rest") : "";

  const timerColor =
    phase === "stopped"
      ? "text-emerald-600 dark:text-emerald-400"
      : phase === "idle"
      ? "text-slate-400 dark:text-slate-300"
      : "text-slate-900 dark:text-white";

  const mainLabel =
    phase === "idle" ? "Старт" : phase === "running" ? "Стоп" : "Сброс";

  const mainAction = phase === "idle" ? start : phase === "running" ? stop : reset;

  const showMeta = (tabataRound > 0 && tabataRound <= 8) || (emomMinute > 0 && emomMinute <= durationMin);

  return (
    <div className="flex items-center gap-4">
      <div className="flex flex-col items-center">
        {/* Метки для Tabata/EMOM */}
        <div className="flex items-center gap-2 h-5">
          {tabataRound > 0 && tabataRound <= 8 && (
            <>
              <span className="text-xs text-slate-400">
                Раунд {tabataRound}/8
              </span>
              <span
                className={`text-xs font-bold px-2 rounded ${
                  tabataPhase === "work"
                    ? "bg-green-600/30 text-green-400"
                    : "bg-blue-600/30 text-blue-400"
                }`}
              >
                {tabataPhase === "work" ? "Работа" : "Отдых"}
              </span>
            </>
          )}
          {emomMinute > 0 && emomMinute <= durationMin && (
            <span className="text-xs text-slate-400">
              Минута {emomMinute}/{durationMin}
            </span>
          )}
          {phase === "stopped" && !showMeta && (
            <span className="text-xs text-emerald-600 dark:text-emerald-400">
              Финальное время
            </span>
          )}
        </div>
        <div className={`font-mono font-bold tabular-nums leading-none ${timerColor}`}
             style={{ fontSize: "2.5rem" }}>
          {formatStopwatch(elapsed)}
        </div>
      </div>

      <div className="flex gap-2">
        <button
          onClick={mainAction}
          className={`px-4 py-2 rounded-lg font-medium text-sm transition-colors text-white ${
            phase === "idle"
              ? "bg-green-600 hover:bg-green-500"
              : phase === "running"
              ? "bg-red-600 hover:bg-red-500"
              : "bg-slate-500 hover:bg-slate-400"
          }`}
        >
          {mainLabel}
        </button>
        {phase === "running" && (
          <button
            onClick={reset}
            className="px-3 py-2 bg-slate-200 dark:bg-slate-700 hover:bg-slate-300 dark:hover:bg-slate-600 rounded-lg font-medium text-sm text-slate-700 dark:text-slate-200 transition-colors"
          >
            Сброс
          </button>
        )}
      </div>
    </div>
  );
}
