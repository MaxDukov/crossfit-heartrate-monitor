import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../../lib/api";
import type { WodTemplateItem } from "../../types";
import {
  THEME_LABELS,
  THEME_ICONS,
  LEVEL_LABELS,
  FORMAT_LABELS,
  INTENSITY_LABELS,
} from "../../types";

const THEMES = Object.keys(THEME_LABELS);
const THEMES_PER_ROW = 4;
const CARDS_PER_ROW = 3;

type FocusZone = "themes" | "cards";

const fmt = (label: Record<string, string>, code: string) => label[code] || code;

// Быстрый выбор WoD без планирования: все шаблоны библиотеки на выбранную тему.
// Управляемо пультом ТВ: стрелки — перемещение, ОК/Enter — подтверждение.
// Фазы: темы → подтверждение ОК → карточки → ОК → монитор.
export default function QuickPick() {
  const [theme, setTheme] = useState("full_body");
  const [level, setLevel] = useState("intermediate");
  const [cards, setCards] = useState<WodTemplateItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [zone, setZone] = useState<FocusZone>("themes");
  const [themeIdx, setThemeIdx] = useState(() => Math.max(0, THEMES.indexOf("full_body")));
  const [cardIdx, setCardIdx] = useState(0);
  const cardRefs = useRef<Array<HTMLDivElement | null>>([]);
  const navigate = useNavigate();

  const load = async (t = theme) => {
    setBusy(true);
    setError(null);
    try {
      const list = await api.wods.templates({ theme: t });
      setCards(list);
    } catch (e) {
      setError((e as Error).message);
      setCards([]);
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => { load(); }, []);

  const pick = async (templateId: string) => {
    await api.wods.select(templateId, level);
    navigate("/");
  };

  const confirmTheme = (t: string) => {
    setTheme(t);
    setCardIdx(0);
    setZone("cards");
    load(t);
  };

  const confirmCard = (c: WodTemplateItem | undefined) => {
    if (!c) return;
    pick(c.template_id);
  };

  // Пультовая навигация: Arrow* — перемещение, Enter/ОК — подтверждение.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Enter"].includes(e.key)) return;
      e.preventDefault();
      if (zone === "themes") {
        if (e.key === "ArrowLeft") setThemeIdx((i) => Math.max(0, i - 1));
        if (e.key === "ArrowRight") setThemeIdx((i) => Math.min(THEMES.length - 1, i + 1));
        if (e.key === "ArrowUp") setThemeIdx((i) => Math.max(0, i - THEMES_PER_ROW));
        if (e.key === "ArrowDown") setThemeIdx((i) => Math.min(THEMES.length - 1, i + THEMES_PER_ROW));
        if (e.key === "Enter") confirmTheme(THEMES[themeIdx]);
      } else {
        if (!cards.length) return;
        const cols = Math.min(CARDS_PER_ROW, cards.length);
        if (e.key === "ArrowLeft") setCardIdx((i) => Math.max(0, i - 1));
        if (e.key === "ArrowRight") setCardIdx((i) => Math.min(cards.length - 1, i + 1));
        if (e.key === "ArrowUp") {
          if (cardIdx < cols) { setZone("themes"); return; }
          setCardIdx((i) => Math.max(0, i - cols));
        }
        if (e.key === "ArrowDown") setCardIdx((i) => Math.min(cards.length - 1, i + cols));
        if (e.key === "Enter") confirmCard(cards[cardIdx]);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [zone, themeIdx, cardIdx, cards]);

  // Ряд с фокусной карточкой — по центру экрана (скролл вниз/вверх).
  useEffect(() => {
    if (zone !== "cards") return;
    cardRefs.current[cardIdx]?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [zone, cardIdx, cards]);

  const themeFocused = (i: number) => zone === "themes" && i === themeIdx;
  const cardFocused = (i: number) => zone === "cards" && i === cardIdx;

  const focusRing = "ring-2 ring-emerald-400 ring-offset-2 ring-offset-slate-50 dark:ring-offset-slate-900";

  return (
    <div className="max-w-5xl mx-auto p-6">
      <p className="text-slate-500 dark:text-slate-400 mb-4">
        Все тренировки библиотеки на выбранную тему. Пульт: стрелки — выбор,
        ОК — подтвердить, Back — монитор.
      </p>

      <div className="grid grid-cols-4 gap-2 mb-4">
        {THEMES.map((t, i) => (
          <button
            key={t}
            onClick={() => { setThemeIdx(i); confirmTheme(t); }}
            className={`rounded-lg p-3 text-sm font-medium transition-colors ${
              theme === t
                ? "bg-emerald-600 text-white"
                : "bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700"
            } ${themeFocused(i) ? focusRing : ""}`}
          >
            <span className="mr-1">{THEME_ICONS[t]}</span> {THEME_LABELS[t]}
          </button>
        ))}
      </div>

      <div className="flex items-center gap-2 mb-6">
        <span className="text-sm text-slate-500 dark:text-slate-400">Уровень группы:</span>
        {Object.entries(LEVEL_LABELS).map(([id, label]) => (
          <button
            key={id}
            onClick={() => setLevel(id)}
            className={`px-3 py-1.5 rounded text-sm ${
              level === id
                ? "bg-slate-800 dark:bg-slate-200 text-white dark:text-slate-900 font-semibold"
                : "bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {error && <div className="text-red-500 text-sm mb-4">{error}</div>}
      {busy && <div className="text-slate-400">Загрузка…</div>}
      {!busy && !cards.length && !error && (
        <div className="text-slate-400">На эту тему в библиотеке пока пусто.</div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {cards.map((c, i) => (
          <div
            key={c.template_id}
            ref={(el) => { cardRefs.current[i] = el; }}
            className={`bg-white dark:bg-slate-800/50 border rounded-xl p-4 flex flex-col ${
              cardFocused(i)
                ? `border-emerald-400 ${focusRing}`
                : "border-slate-200 dark:border-slate-700"
            }`}
          >
            <div className="flex items-center gap-2 mb-2">
              {c.is_benchmark && (
                <span className="text-xs font-bold text-amber-500">★ Benchmark</span>
              )}
              <span className="text-xs text-slate-400">{THEME_LABELS[c.theme]}</span>
            </div>
            <div className="font-bold text-slate-900 dark:text-white mb-1">{c.name}</div>
            <div className="text-sm text-slate-500 dark:text-slate-400 mb-3">
              {fmt(FORMAT_LABELS, c.format)} · {c.duration_min} мин · {fmt(INTENSITY_LABELS, c.intensity)}
            </div>
            {c.description && (
              <p className="text-xs text-slate-400 mb-2">{c.description}</p>
            )}
            <ul className="text-sm text-slate-600 dark:text-slate-300 space-y-1 mb-4 flex-1">
              {(c.movements || []).map((m, j) => (
                <li key={j}>
                  {m.reps ? `${m.reps} × ` : ""}{m.movement_name}
                  {m.rounds_note && <span className="text-slate-400"> ({m.rounds_note})</span>}
                  {m.weight_male != null && ` (М ${m.weight_male}кг`}
                  {m.weight_female != null && ` / Ж ${m.weight_female}кг`}
                  {m.weight_male != null && ")"}
                </li>
              ))}
            </ul>
            <button
              className="bg-emerald-600 hover:bg-emerald-500 px-4 py-2 rounded text-sm font-medium"
              onClick={() => pick(c.template_id)}
            >
              Запустить сейчас
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
