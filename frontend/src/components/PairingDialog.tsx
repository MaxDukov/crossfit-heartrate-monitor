import { useEffect, useState } from "react";
import { useHrStore } from "../lib/store";

// Длительность окна привязки — синхронно с бэкендом (pairingDuration).
const PAIRING_DURATION_SEC = 30;

// PairingDialog — окно привязки новых датчиков: 30-секундный отсчёт и
// список найденных РЯДОМ датчиков (proximity search) с живым пульсом.
// Диалог только показывает: привязка к атлету — на вкладке «Обнаруженные».
export default function PairingDialog({ onClose }: { onClose: () => void }) {
  const pairing = useHrStore((s) => s.pairing);
  const sensors = useHrStore((s) => s.sensors);
  const stopPairing = useHrStore((s) => s.stopPairing);
  const [left, setLeft] = useState(PAIRING_DURATION_SEC);

  // Отсчёт 30 → 0; чистится в cleanup при размонтировании.
  useEffect(() => {
    const t = setInterval(() => setLeft((v) => v - 1), 1000);
    return () => clearInterval(t);
  }, []);

  const finish = () => {
    stopPairing()
      .catch(() => {}) // сеть могла отвалиться — сессия погаснет по таймеру бэкенда
      .finally(onClose);
  };

  useEffect(() => {
    if (left <= 0) finish();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [left]);

  // Свежие показания сверху.
  const found = [...pairing.found].sort((a, b) => b.at - a.at);

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
      <div className="bg-white dark:bg-slate-900 rounded-xl max-w-lg w-full p-6">
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-lg font-bold text-slate-900 dark:text-white">
            Привязка новых датчиков
          </h3>
          <span className="text-2xl font-bold text-blue-600 dark:text-blue-400 tabular-nums">
            {Math.max(left, 0)} с
          </span>
        </div>

        {/* Прогресс окна привязки */}
        <div className="h-1.5 bg-slate-200 dark:bg-slate-700 rounded-full mb-4 overflow-hidden">
          <div
            className="h-full bg-blue-600 rounded-full transition-all duration-1000 ease-linear"
            style={{ width: `${(Math.max(left, 0) / PAIRING_DURATION_SEC) * 100}%` }}
          />
        </div>

        <p className="text-sm text-slate-500 dark:text-slate-400 mb-4">
          Встаньте рядом с экраном и наденьте пояс. Ваш датчик показывает ваш
          текущий пульс — выберите его в списке, а затем привяжите к атлету на
          вкладке «Обнаруженные».
        </p>

        <div className="space-y-2 max-h-72 overflow-y-auto mb-4">
          {found.map((f) => {
            const known = sensors.some((s) => s.device_id === f.device_id);
            return (
              <div
                key={f.device_id}
                className="border rounded-lg p-3 flex items-center justify-between bg-slate-50 dark:bg-slate-800/50 border-slate-200 dark:border-slate-700"
              >
                <div className="font-medium text-slate-900 dark:text-slate-100">
                  ID: {f.device_id}
                </div>
                <div className="flex items-center gap-3">
                  {f.hr > 0 && (
                    <span className="text-emerald-600 dark:text-emerald-400 font-semibold tabular-nums">
                      {f.hr} bpm
                    </span>
                  )}
                  <span
                    className={`text-xs px-1.5 py-0.5 rounded text-white ${
                      known ? "bg-slate-400" : "bg-emerald-600"
                    }`}
                  >
                    {known ? "уже в системе" : "новый"}
                  </span>
                </div>
              </div>
            );
          })}
          {found.length === 0 && (
            <div className="text-slate-400 dark:text-slate-500 text-center py-8">
              Ищу датчики рядом…
            </div>
          )}
        </div>

        <button
          className="w-full bg-slate-200 dark:bg-slate-700 hover:bg-slate-300 dark:hover:bg-slate-600 text-slate-700 dark:text-slate-200 px-4 py-2.5 rounded-lg font-medium"
          onClick={finish}
        >
          Остановить
        </button>
      </div>
    </div>
  );
}
