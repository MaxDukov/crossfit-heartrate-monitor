import { useEffect, useState } from "react";
import { api } from "../../lib/api";
import type { Movement } from "../../types";
import { THEME_LABELS, THEME_ICONS, FORMAT_LABELS, LEVEL_LABELS, INTENSITY_LABELS } from "../../types";
import ExercisePicker from "./ExercisePicker";

interface Row {
  movement_key: string;
  movement_name: string;
  reps: string;
  weight_male: string;
  weight_female: string;
}

const EMPTY_ROW: Row = { movement_key: "", movement_name: "", reps: "", weight_male: "", weight_female: "" };

// ── Лесенка (ladder): восходящая / нисходящая / волна ──
interface LadderCfg {
  mode: "asc" | "desc" | "wave";
  start: number;
  peak: number;
  step: number;
  custom: string; // «10-8-6-4-2» — перекрывает start/peak/step
  limit: "time" | "top";
}

const DEFAULT_LADDER: LadderCfg = { mode: "asc", start: 1, peak: 10, step: 1, custom: "", limit: "time" };

const LADDER_NOTE_RE = /^Лесенка ([\d]+(?:[-,][\d]+)*)\s*(\(за время\)|\(до вершины\))?/;

function parseScheme(s: string): number[] {
  const nums = (s.match(/\d+/g) || []).map(Number).filter((n) => n >= 1 && n <= 999);
  return nums.slice(0, 30);
}

function ladderSteps(l: LadderCfg): number[] {
  if (l.custom.trim()) return parseScheme(l.custom);
  const s = Math.max(1, l.step || 1);
  const from = Math.max(1, l.start || 1);
  const to = Math.max(1, l.peak || 1);
  const out: number[] = [];
  if (l.mode === "asc") {
    for (let v = from; v <= to; v += s) out.push(v);
  } else if (l.mode === "desc") {
    for (let v = Math.max(from, to); v >= Math.min(from, to); v -= s) out.push(v);
  } else {
    for (let v = from; v <= to; v += s) out.push(v);
    for (let v = to - s; v >= from; v -= s) out.push(v);
  }
  return out.slice(0, 30);
}

// Восстановление конфига лесенки из rounds_note существующего шаблона.
function ladderFromNote(note: string): LadderCfg {
  const m = LADDER_NOTE_RE.exec(note || "");
  if (!m) return { ...DEFAULT_LADDER };
  const steps = parseScheme(m[1]);
  const limit = m[2] === "(до вершины)" ? "top" : "time";
  const cfg: LadderCfg = { ...DEFAULT_LADDER, limit };
  if (steps.length >= 2) {
    const diff = steps[1] - steps[0];
    const uniform = steps.every((v, i) => i === 0 || v - steps[i - 1] === diff);
    const wave = steps.length >= 4 && steps.every((v, i) => v === steps[steps.length - 1 - i]);
    if (wave) {
      const mid = Math.floor((steps.length + 1) / 2) - 1;
      const peak = Math.max(...steps);
      const d = steps[Math.min(mid + 1, steps.length - 1)] - steps[mid];
      cfg.mode = "wave"; cfg.start = steps[0]; cfg.peak = peak; cfg.step = Math.abs(d) || 1;
    } else if (uniform && diff > 0) {
      cfg.mode = "asc"; cfg.start = steps[0]; cfg.peak = steps[steps.length - 1]; cfg.step = diff;
    } else if (uniform && diff < 0) {
      cfg.mode = "desc"; cfg.start = steps[0]; cfg.peak = steps[steps.length - 1]; cfg.step = -diff;
    } else {
      cfg.custom = steps.join("-");
    }
  } else {
    cfg.custom = steps.join("-");
  }
  return cfg;
}

const chip = (active: boolean) =>
  `px-2.5 py-1 rounded text-xs transition-colors ${
    active
      ? "bg-emerald-600 text-white font-medium"
      : "bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700"
  }`;

// Конструктор тренировки — Экран 4 draft1.MD.
// editTemplateId: режим правки существующего шаблона из библиотеки.
export default function Constructor({
  editTemplateId = null,
  onDone,
}: {
  editTemplateId?: string | null;
  onDone?: () => void;
}) {
  const [name, setName] = useState("");
  const [format, setFormat] = useState("amrap");
  const [duration, setDuration] = useState(15);
  const [intensity, setIntensity] = useState("medium");
  const [theme, setTheme] = useState("full_body");
  const [description, setDescription] = useState("");
  const [rows, setRows] = useState<Row[]>([{ ...EMPTY_ROW }]);
  const [movements, setMovements] = useState<Movement[]>([]);
  const [warnings, setWarnings] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [level, setLevel] = useState("intermediate");
  const [pickerRow, setPickerRow] = useState<number | null>(null);
  const [ladder, setLadder] = useState<LadderCfg>({ ...DEFAULT_LADDER });

  const steps = format === "ladder" ? ladderSteps(ladder) : [];
  const ladderNote =
    steps.length >= 2
      ? `Лесенка ${steps.join("-")} ${ladder.limit === "time" ? "(за время)" : "(до вершины)"}`
      : "";

  useEffect(() => {
    api.movements.list().then(setMovements).catch(() => setMovements([]));
  }, []);

  // Предзаполнение из шаблона (режим правки).
  useEffect(() => {
    if (!editTemplateId) return;
    Promise.all([api.wods.templateRaw(editTemplateId), api.movements.list()])
      .then(([tpl, movs]) => {
        setMovements(movs);
        setName(tpl.name);
        setFormat(tpl.format);
        setDuration(tpl.duration_min);
        setIntensity(tpl.intensity);
        setTheme(tpl.theme);
        setDescription(tpl.description || "");
        setLadder(ladderFromNote(tpl.movements[0]?.rounds_note || ""));
        const byKey = new Map(movs.map((m) => [m.key, m.name]));
        setRows(
          tpl.movements.map((m) => ({
            movement_key: m.movement_key,
            movement_name: byKey.get(m.movement_key) || m.movement_key,
            reps: m.reps != null ? String(m.reps) : "",
            weight_male: m.weight_male != null ? String(m.weight_male) : "",
            weight_female: m.weight_female != null ? String(m.weight_female) : "",
          }))
        );
      })
      .catch((e) => setError((e as Error).message));
  }, [editTemplateId]);

  const setRow = (i: number, patch: Partial<Row>) =>
    setRows((rs) => rs.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));

  const suggestions = (row: Row): Movement[] => {
    const q = row.movement_name.trim().toLowerCase();
    if (!q) return [];
    return movements
      .filter((m) => m.name.toLowerCase().includes(q) || m.key.includes(q))
      .slice(0, 6);
  };

  const submit = async () => {
    setBusy(true);
    setError(null);
    setWarnings(null);
    setSaved(null);
    try {
      if (format === "ladder" && steps.length < 2) {
        throw new Error("Схема лесенки должна содержать минимум 2 ступени");
      }
      const payload = {
        name: name || undefined,
        format,
        duration_min: duration,
        intensity,
        theme,
        description: description || undefined,
        movements: rows
          .filter((r) => r.movement_key)
          .map((r) => ({
            movement_key: r.movement_key,
            reps: format === "ladder" ? null : r.reps ? Number(r.reps) : null,
            weight_male: r.weight_male ? Number(r.weight_male) : null,
            weight_female: r.weight_female ? Number(r.weight_female) : null,
            rounds_note: format === "ladder" ? ladderNote : undefined,
          })),
      };
      if (editTemplateId) {
        const res = await api.wods.updateTemplate(editTemplateId, payload);
        setWarnings(res.warnings);
        setSaved(res.template_id);
      } else {
        const res = await api.wods.custom(payload);
        setWarnings(res.warnings);
        setSaved(res.template_id);
        setRows([{ ...EMPTY_ROW }]);
        setName("");
        setDescription("");
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const filled = rows.filter((r) => r.movement_key).length;
  const canSubmit = filled > 0 && !busy && (format !== "ladder" || steps.length >= 2);

  return (
    <div className="max-w-4xl mx-auto p-6">
      <p className="text-slate-500 dark:text-slate-400 mb-4">
        {editTemplateId
          ? "Редактирование тренировки из библиотеки. Изменения применятся и к запланированным, и к будущим запускам."
          : "Соберите тренировку по протоколу: система проверит инвентарь, баланс паттернов и стимул. Сохранённая тренировка попадает в библиотеку и доступна для назначения на слоты."}
      </p>

      <div className="mb-4">
        <span className="text-xs text-slate-500 dark:text-slate-400">Протокол</span>
        <div className="flex gap-1.5 mt-1 flex-wrap">
          {Object.entries(FORMAT_LABELS).map(([id, label]) => (
            <button key={id} className={chip(format === id)} onClick={() => setFormat(id)}>
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 mb-4">
        <div>
          <span className="text-xs text-slate-500 dark:text-slate-400">Интенсивность</span>
          <div className="flex gap-1.5 mt-1">
            {Object.entries(INTENSITY_LABELS).map(([id, label]) => (
              <button key={id} className={chip(intensity === id)} onClick={() => setIntensity(id)}>
                {label}
              </button>
            ))}
          </div>
        </div>
        <label className="block">
          <span className="text-xs text-slate-500 dark:text-slate-400">Длительность, мин</span>
          <input
            type="number"
            min={1}
            max={120}
            className="mt-1 w-full bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded px-2 py-2 text-sm text-slate-900 dark:text-white"
            value={duration}
            onChange={(e) => setDuration(Number(e.target.value) || 15)}
          />
        </label>
      </div>

      <label className="block mb-6">
        <span className="text-xs text-slate-500 dark:text-slate-400">Имя (необязательно)</span>
        <input
          className="mt-1 w-full bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded px-2 py-2 text-sm text-slate-900 dark:text-white"
          placeholder="авто: протокол · тема"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </label>

      <div className="grid grid-cols-4 gap-2 mb-6">
        {Object.keys(THEME_LABELS).map((t) => (
          <button
            key={t}
            onClick={() => setTheme(t)}
            className={chip(theme === t)}
          >
            {THEME_ICONS[t]} {THEME_LABELS[t]}
          </button>
        ))}
      </div>

      {format === "ladder" && (
        <div className="mb-6 border border-emerald-300 dark:border-emerald-500/30 rounded-lg p-4 bg-emerald-50/50 dark:bg-emerald-950/20">
          <div className="flex gap-6 flex-wrap mb-3">
            <div>
              <span className="text-xs text-slate-500 dark:text-slate-400">Направление</span>
              <div className="flex gap-1.5 mt-1">
                <button className={chip(ladder.mode === "asc")} onClick={() => setLadder({ ...ladder, mode: "asc" })}>▲ Вверх</button>
                <button className={chip(ladder.mode === "desc")} onClick={() => setLadder({ ...ladder, mode: "desc" })}>▼ Вниз</button>
                <button className={chip(ladder.mode === "wave")} onClick={() => setLadder({ ...ladder, mode: "wave" })}>◆ Волна</button>
              </div>
            </div>
            <div>
              <span className="text-xs text-slate-500 dark:text-slate-400">Ограничитель</span>
              <div className="flex gap-1.5 mt-1">
                <button className={chip(ladder.limit === "time")} onClick={() => setLadder({ ...ladder, limit: "time" })}>За время</button>
                <button className={chip(ladder.limit === "top")} onClick={() => setLadder({ ...ladder, limit: "top" })}>До вершины</button>
              </div>
            </div>
          </div>
          <div className="flex gap-2 flex-wrap items-end mb-3">
            <label className="block">
              <span className="text-xs text-slate-500 dark:text-slate-400">Старт</span>
              <input
                type="number" min={1} className="w-16 mt-1 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded px-2 py-2 text-sm text-slate-900 dark:text-white"
                value={ladder.start}
                onChange={(e) => setLadder({ ...ladder, start: Number(e.target.value) || 1 })}
              />
            </label>
            <label className="block">
              <span className="text-xs text-slate-500 dark:text-slate-400">{ladder.mode === "desc" ? "Финиш" : "Вершина"}</span>
              <input
                type="number" min={1} className="w-16 mt-1 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded px-2 py-2 text-sm text-slate-900 dark:text-white"
                value={ladder.peak}
                onChange={(e) => setLadder({ ...ladder, peak: Number(e.target.value) || 1 })}
              />
            </label>
            <label className="block">
              <span className="text-xs text-slate-500 dark:text-slate-400">Шаг ±</span>
              <input
                type="number" min={1} className="w-16 mt-1 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded px-2 py-2 text-sm text-slate-900 dark:text-white"
                value={ladder.step}
                onChange={(e) => setLadder({ ...ladder, step: Number(e.target.value) || 1 })}
              />
            </label>
            <label className="block flex-1 min-w-40">
              <span className="text-xs text-slate-500 dark:text-slate-400">Свой ряд (перекрывает выше)</span>
              <input
                className="w-full mt-1 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded px-3 py-2 text-sm text-slate-900 dark:text-white"
                placeholder="напр. 10-8-6-4-2 или 1,2,3,2,1"
                value={ladder.custom}
                onChange={(e) => setLadder({ ...ladder, custom: e.target.value })}
              />
            </label>
          </div>
          <div className="text-sm">
            {steps.length >= 2 ? (
              <span className="text-slate-600 dark:text-slate-300">
                Схема: <b className="text-emerald-600 dark:text-emerald-400">{steps.join(" → ")}</b>
                {" "}· всего {steps.reduce((a, b) => a + b, 0)} повт. на движение ·
                каждый раунд — все упражнения с текущим числом повторов
              </span>
            ) : (
              <span className="text-red-500">Задайте схему: минимум 2 ступени</span>
            )}
          </div>
        </div>
      )}

      <div className="mb-4">
        <div className="flex items-center justify-between mb-2">
          <span className="text-sm font-medium text-slate-700 dark:text-slate-300">
            Упражнения
          </span>
          <button
            className="text-sm text-emerald-600 dark:text-emerald-400"
            onClick={() => setRows((rs) => [...rs, { ...EMPTY_ROW }])}
          >
            + строка
          </button>
        </div>
        <div className="space-y-2">
          {rows.map((r, i) => (
            <div key={i} className="relative flex gap-2">
              <div className="flex-1 relative flex gap-1.5">
                <input
                  className="flex-1 min-w-0 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded px-3 py-2 text-sm text-slate-900 dark:text-white"
                  placeholder="Упражнение (начните вводить)"
                  value={r.movement_name}
                  onChange={(e) => setRow(i, { movement_name: e.target.value, movement_key: "" })}
                />
                <button
                  className="whitespace-nowrap text-xs border border-slate-300 dark:border-slate-700 rounded px-2 text-slate-500 dark:text-slate-300 hover:border-emerald-400 dark:hover:border-emerald-500/50 transition-colors"
                  onClick={() => setPickerRow(i)}
                  title="Выбрать из каталога с фильтрами"
                >
                  Каталог…
                </button>
                {r.movement_name && !r.movement_key && suggestions(r).length > 0 && (
                  <div className="absolute z-10 left-0 right-0 mt-1 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded shadow-lg overflow-hidden">
                    {suggestions(r).map((m) => (
                      <button
                        key={m.key}
                        className="block w-full text-left px-3 py-2 text-sm text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700"
                        onClick={() => setRow(i, { movement_key: m.key, movement_name: m.name })}
                      >
                        {m.name}
                        <span className="text-xs text-slate-400 ml-2">
                          {m.difficulty} · {m.modality}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
              {format !== "ladder" && (
                <input
                  className="w-20 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded px-2 py-2 text-sm text-slate-900 dark:text-white"
                  placeholder="повт."
                  type="number"
                  value={r.reps}
                  onChange={(e) => setRow(i, { reps: e.target.value })}
                />
              )}
              <input
                className="w-24 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded px-2 py-2 text-sm text-slate-900 dark:text-white"
                placeholder="кг М"
                type="number"
                value={r.weight_male}
                onChange={(e) => setRow(i, { weight_male: e.target.value })}
              />
              <input
                className="w-24 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded px-2 py-2 text-sm text-slate-900 dark:text-white"
                placeholder="кг Ж"
                type="number"
                value={r.weight_female}
                onChange={(e) => setRow(i, { weight_female: e.target.value })}
              />
              {rows.length > 1 && (
                <button
                  className="text-red-400 hover:text-red-300 px-2"
                  onClick={() => setRows((rs) => rs.filter((_, idx) => idx !== i))}
                >
                  ✕
                </button>
              )}
            </div>
          ))}
        </div>
      </div>

      <label className="block mb-6">
        <span className="text-xs text-slate-500 dark:text-slate-400">Описание / стандарты</span>
        <textarea
          className="mt-1 w-full bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded px-3 py-2 text-sm text-slate-900 dark:text-white"
          rows={2}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
      </label>

      {error && (
        <div className="bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-500/30 rounded-lg p-3 mb-4 text-sm text-red-700 dark:text-red-300">
          {error}
        </div>
      )}
      {warnings && (
        <div className="bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-500/30 rounded-lg p-3 mb-4 text-sm text-amber-700 dark:text-amber-300 space-y-1">
          <p className="font-semibold">Проверки системы:</p>
          {warnings.length === 0 ? (
            <p>✓ Замечаний нет — сбалансированная тренировка</p>
          ) : (
            warnings.map((w, i) => <p key={i}>⚠ {w}</p>)
          )}
        </div>
      )}
      {saved && (
        <div className="bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-500/30 rounded-lg p-3 mb-4 text-sm text-emerald-700 dark:text-emerald-300 flex items-center justify-between">
          <span>{editTemplateId ? "✓ Изменения сохранены" : "✓ Тренировка сохранена в библиотеку"}</span>
          <div className="flex gap-2">
            {editTemplateId ? (
              onDone && (
                <button className="text-emerald-600 dark:text-emerald-400 font-medium" onClick={onDone}>
                  К библиотеке
                </button>
              )
            ) : (
              <button
                className="text-emerald-600 dark:text-emerald-400 font-medium"
                onClick={async () => {
                  await api.wods.select(saved, level);
                  window.location.href = "/";
                }}
              >
                Запустить сейчас
              </button>
            )}
          </div>
        </div>
      )}

      <div className="flex items-center gap-3">
        <button
          className="bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 px-5 py-2 rounded text-sm font-medium"
          disabled={!canSubmit}
          onClick={submit}
        >
          {busy ? "Сохранение…" : editTemplateId ? "Сохранить изменения" : "Сохранить в библиотеку"}
        </button>
        {editTemplateId && onDone && (
          <button
            className="px-5 py-2 rounded text-sm font-medium text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200"
            onClick={onDone}
          >
            Отмена
          </button>
        )}
        <span className="text-xs text-slate-400">
          Уровень для запуска:{" "}
          <select
            className="bg-transparent border-none text-xs text-emerald-500"
            value={level}
            onChange={(e) => setLevel(e.target.value)}
          >
            {Object.entries(LEVEL_LABELS).map(([id, label]) => (
              <option key={id} value={id} className="text-slate-900">{label}</option>
            ))}
          </select>
        </span>
      </div>

      {pickerRow != null && (
        <ExercisePicker
          movements={movements}
          onClose={() => setPickerRow(null)}
          onPick={(m) => {
            setRow(pickerRow, { movement_key: m.key, movement_name: m.name });
            setPickerRow(null);
          }}
        />
      )}
    </div>
  );
}
