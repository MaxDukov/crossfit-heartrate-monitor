# Привязка новых датчиков (proximity search) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Режим «Привязка новых датчиков»: 30-секундный proximity-поиск на ANT-стике, в UI-диалоге — только датчики рядом (~5–6 м), привязка — существующим флоу через вкладку «обнаруженные».

**Architecture:** Один свободный wildcard-канал ANT-коллектора на время сессии переводится в `SetProximitySearch(порог)` (openant-go, уже реализовано). Находки proximity-канала → callback → WS `pairing_found` → диалог на SensorsPage. Обычный скан (остальные каналы) не останавливается. Mock-коллектор режим не поддерживает → 409.

**Tech Stack:** Go (chi, openant-go v0.1.2), React + TypeScript + Zustand, SQLite (без изменений схемы).

**Spec:** `docs/superpowers/specs/2026-12-23-sensor-pairing-design.md` (результаты spike на проде — там же).

## Global Constraints

- Ветка `feat/sensor-pairing`, коммиты в течение работы, PR в master в конце.
- Порог proximity: env `CF_PAIRING_PROXIMITY`, валидное значение 1..255, иначе дефолт **1** (0 = «обычный поиск» — для фичи запрещён).
- Длительность сессии: **30 * time.Second**, константа `pairingDuration` в `handlers/app.go`.
- WS-событие: `{"type":"pairing_found","device_id":int,"hr":int}` — snake_case json, как `new_sensor`.
- Обычный фоновый скан не останавливать; заняты все 8 каналов → `409`.
- Python/pylint из репо удалены — линт только Go (`go vet`) и frontend (`tsc`, `eslint`).
- Схема БД не меняется.

## Review Focus

1. **Повторный `StartPairing`** (двойной клик, две вкладки) → ошибка «pairing already active», без паники/гонок. → Test Task 1.
2. **Клиент закрыл вкладку** — collector-таймер сам гасит сессию через 30 с; события после стопа не шлются. → Test Task 1 (авто-стоп через 200 мс).
3. **Все 8 каналов заняты** (полный класс) → `409` «no free channel», UI показывает ошибку. → Test Task 1 + Task 2 (409-шейп).
4. **hr=0** (фоновая страница без HR) → `pairing_found` не шлётся, в диалоге нет нулевого пульса. → Test Task 1.
5. **`StopPairing` без активной сессии / без стиков / mock-режим** — идемпотентен: handler возвращает 200, collector — no-op. → Test Task 2.

---

### Task 1: Collector — proximity-режим (ядро фичи)

**Files:**
- Modify: `backend-go/internal/collectors/collector.go` (Callbacks + PairingController)
- Modify: `backend-go/internal/collectors/ant/ant.go` (сессия: node/heartRates/pairingIdx; StartPairing/StopPairing; Stop → StopPairing)
- Modify: `backend-go/internal/handlers/app.go:71` (вызов `ant.New` — новая сигнатура)
- Test: `backend-go/internal/collectors/ant/ant_pairing_test.go` (новый; хелперы `newFakeSticks`, `hrExtendedPage` — из соседних тестов того же пакета)

**Interfaces:**
- Consumes: `easy.Channel.SetProximitySearch(byte) error` (0 — выключить), `devices.HeartRate.Found() bool`, `easy.Node.Channel(byte) *easy.Channel`, `easy.Channel.ID` каналов == индекс создания (setupChannels создаёт последовательно).
- Produces:
  - `collectors.Callbacks` — новое поле `OnPairingFound func(deviceID int, hr int)`.
  - `collectors.PairingController interface { StartPairing(duration time.Duration) error; StopPairing() }` (опциональный: реализует только ant; mock — нет).
  - `ant.New(d *sql.DB, maxSensors int, pairingThreshold byte, cb collectors.Callbacks) *Collector` — +1 параметр; внутренний `newCollector` тоже принимает `pairingThreshold byte` (тесты передают 1).

- [ ] **Step 1: Ветка**

```bash
git checkout master && git pull origin master --quiet
git checkout -b feat/sensor-pairing
```

- [ ] **Step 2: Написать падающие тесты** `ant_pairing_test.go`

```go
// TestPairingLifecycle: start → found → авто-стоп по таймеру → повторный старт ок.
// 1) pc.StartPairing(200*ms) — nil; повторный StartPairing — ошибка "already".
// 2) fs.sim("stick-a").EmitBroadcast(0, hrExtendedPage(999, 140)) → в течение 2с OnPairingFound(999,140).
// 3) EmitBroadcast(0, hrExtendedPage(999, 0)) (hr=0) → НЕ добавляет событие.
// 4) Sleep(300ms) — таймер погасил сессию; EmitBroadcast(999,141) → число событий не растёт.
// 5) После авто-стопа pc.StartPairing(50*ms) снова nil (сессия переиспользуема).
// 6) pc.StopPairing() — идемпотентен, без паники.
// Collector: newCollector(nil, 8, 1, Callbacks{OnPairingFound: ...}, fs.lister, fs.opener, time.Second, time.Minute);
// замыкание пишет (id, hr) в слайс под мьютексом; ожидание — polling с deadline (как в соседних тестах).

// TestPairingNoFreeChannel: эмитом hrExtendedPage(100+i, 120) на каналы 0..7 занять все
// (дождаться Found); StartPairing(time.Second) → ошибка "no free channel"; StopPairing() — no-op.
```

- [ ] **Step 3: Прогнать тесты — падение компиляции** (`OnPairingFound`/`StartPairing` не существует)

Run: `cd backend-go && go test ./internal/collectors/ant/ -run TestPairing -v`
Expected: FAIL (compile error: undefined)

- [ ] **Step 4: Реализация**

- `collectors/collector.go`: поле `OnPairingFound` в `Callbacks`; интерфейс `PairingController` (комментарий: «опциональный, реализует ant; mock — нет»).
- `ant.go`:
  - `stickSession` + поля: `node *easy.Node`, `heartRates []*devices.HeartRate`, `pairingIdx atomic.Int32` (init −1). `setupChannels` → метод, сохраняющий слайс в сессию.
  - Collector + поля: `pairingMu sync.Mutex`, `pairingOn bool`, `pairingTimer *time.Timer`.
  - `func (c *Collector) StartPairing(duration time.Duration) error`: под `pairingMu` — если `pairingOn` → err «pairing already active»; снапшот сессий под `c.mu`; для каждой `s.startPairing(c.pairingThreshold)`; ни одна не стартовала → err «no free channel»; иначе `pairingOn=true`, `pairingTimer = time.AfterFunc(duration, c.StopPairing)`.
  - `func (s *stickSession) startPairing(threshold byte) (bool, error)`: первый `heartRates[i]` с `Found()==false`; `node.Channel(byte(i)).SetProximitySearch(threshold)`; успех → `pairingIdx.Store(int32(i))`.
  - `func (c *Collector) StopPairing()`: под `pairingMu` — Stop таймера; если `!pairingOn` → return; `pairingOn=false`; для каждой сессии: `idx := pairingIdx.Swap(-1)`; `idx>=0` → `SetProximitySearch(0)`.
  - `Collector.Stop()`: первой строкой `c.StopPairing()`.
  - Роутинг событий: в `setupChannels` замыкания получают `(s *stickSession, idx int)`; в `OnDeviceData` после штатной обработки: `if s.pairingIdx.Load() == int32(idx) && hrVal > 0 && c.callbacks.OnPairingFound != nil { c.callbacks.OnPairingFound(hr.DeviceID, hrVal) }`.
- `handlers/app.go:71`: `ant.New(a.DB, 8, 1, collectors.Callbacks{...})` (порог по-умолчанию; env-чтение — Task 2).

- [ ] **Step 5: Тесты зелёные**

Run: `cd backend-go && go test ./internal/collectors/ant/ -v && go vet ./... && go build ./...`
Expected: PASS, vet/build чисто.

- [ ] **Step 6: Commit**

```bash
git add -A && git commit -m "feat: proximity pairing core в ANT-коллекторе (StartPairing/StopPairing)"
```

### Task 2: WS-событие, handlers, routes, env-порог

**Files:**
- Modify: `backend-go/internal/services/hrprocessor.go` (PairingFoundEvent + OnPairingFound)
- Modify: `backend-go/internal/handlers/app.go` (`pairingDuration`, `pairingThreshold()` из env, OnPairingFound в Callbacks)
- Modify: `backend-go/internal/handlers/sensors.go` (два handler'а)
- Modify: `backend-go/internal/handlers/routes.go:45-51`
- Test: `backend-go/internal/handlers/sensors_pairing_test.go` (новый)

**Interfaces:**
- Consumes: `collectors.PairingController` (Task 1), `ws.Hub.Broadcast`, фикстуры `newTestServer`/`ts.doJSON` (cycles_test.go / wods_test.go).
- Produces: REST `POST /api/sensors/pairing/start` → `200 {"status":"started","duration_sec":30}` | `409 {"error":...}`; `POST /api/sensors/pairing/stop` → `200 {"status":"stopped"}` (всегда); WS `pairing_found`.

- [ ] **Step 1: Падающий тест** `sensors_pairing_test.go`

```go
// TestPairingUnavailableInMock: в mock-режиме (newTestServer) старт → 409 с "error",
// стоп → 200 {"status":"stopped"} (идемпотентно даже без контроллера).
// TestPairingRoutesRegistered: GET несуществующего /api/sensors/pairing → не 404-на-роутере
// (метод не разрешён / маршруты существуют): проверка OPTIONS/405 не нужна — достаточно
// двух тестов выше: start возвращает 409-JSON, а не 404.
```

- [ ] **Step 2: Прогнать — падение** (404: роутов нет)

Run: `cd backend-go && go test ./internal/handlers/ -run TestPairing -v`
Expected: FAIL (404 != 409)

- [ ] **Step 3: Реализация**

- `hrprocessor.go`: `PairingFoundEvent{Type, DeviceID `json:"device_id"`, Hr `json:"hr"`}`; `func (p *HRProcessor) OnPairingFound(deviceID int, hr int) { p.hub.Broadcast(...) }`.
- `app.go`: `const pairingDuration = 30 * time.Second`; `func pairingThreshold() byte` (env `CF_PAIRING_PROXIMITY`, 1..255 иначе 1; import os, strconv); в `newCollector` для ant: `ant.New(a.DB, 8, pairingThreshold(), ...)` + `OnPairingFound: a.HR.OnPairingFound`.
- `sensors.go`: `StartSensorPairing` (currentCollector → type assert `collectors.PairingController`; nil/нет → 409 «pairing available only with ANT+ collector»; `StartPairing(pairingDuration)` err → 409 err.Error(); ок → `{"status":"started","duration_sec":30}`); `StopSensorPairing` (assert → `StopPairing()`; всегда 200 `{"status":"stopped"}`).
- `routes.go`: в блок `/api/sensors` — `r.Post("/pairing/start", a.StartSensorPairing)`, `r.Post("/pairing/stop", a.StopSensorPairing)`.

- [ ] **Step 4: Тесты зелёные + весь пакет**

Run: `cd backend-go && go test ./... && go vet ./... && go build ./...`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: REST /api/sensors/pairing/start|stop + WS pairing_found"
```

### Task 3: Frontend — типы, api, store

**Files:**
- Modify: `frontend/src/types/index.ts:41-46` (PairingFoundEvent + WsMessage)
- Modify: `frontend/src/lib/api.ts:47-60` (pairingStart/pairingStop)
- Modify: `frontend/src/lib/store.ts` (состояние pairing, экшены, ветка ws.onmessage)

**Interfaces:**
- Produces (для Task 4):
  - `store.pairing: { active: boolean; found: Array<{ device_id: number; hr: number; at: number }> }`
  - `store.startPairing(): Promise<void>` (api-вызов + сброс found + active=true), `store.stopPairing(): Promise<void>` (finally active=false + fetchSensors()).

- [ ] **Step 1: Реализация** (тип `PairingFoundEvent { type: "pairing_found"; device_id: number; hr: number }` в union `WsMessage`; в api — `pairingStart`/`pairingStop` POST; в store — состояние `pairing`, экшены, ветка `else if (msg.type === "pairing_found")` — upsert по device_id с обновлением hr/at).

- [ ] **Step 2: Верификация**

Run: `cd frontend && npx tsc -b --noEmit && npm run lint`
Expected: 0 errors.

- [ ] **Step 3: Commit**

```bash
git add -A && git commit -m "feat(front): pairing state, api и ws-событие в store"
```

### Task 4: Frontend — кнопка и диалог на SensorsPage

**Files:**
- Create: `frontend/src/components/PairingDialog.tsx`
- Modify: `frontend/src/pages/SensorsPage.tsx` (кнопка + монтаж диалога + inline-ошибка 409)

**Interfaces:**
- Consumes: `store.pairing`, `startPairing/stopPairing` (Task 3); стили — существующие классы Tailwind страницы.

- [ ] **Step 1: PairingDialog** — фикс. поведение: на монтировании уже active (стартует кнопка страницы); локальный отсчёт 30→0 (setInterval 1с, чистится в cleanup); по 0 — `stopPairing()` + `onClose()`; кнопка «Остановить» — то же сразу; список `pairing.found` (device_id, `${hr} bpm`); бейдж «уже в системе» если `store.sensors` содержит device_id, иначе «новый»; подсказка «Ваш датчик показывает ваш текущий пульс — выберите его в списке»; приглушённая строка прогресса (width = осталось/30).
- [ ] **Step 2: SensorsPage** — кнопка «Привязка новых датчиков» рядом с заголовком; onClick: `await startPairing()` → `setPairingOpen(true)`; catch → inline-текст ошибки (409: «нет свободного канала / нужен ANT+режим»).
- [ ] **Step 3: Верификация**

Run: `cd frontend && npx tsc -b --noEmit && npm run lint && npm run build`
Expected: 0 errors, build ок.

- [ ] **Step 4: Commit**

```bash
git add -A && git commit -m "feat(front): диалог привязки новых датчиков на SensorsPage"
```

### Task 5: Доки, версия 0.5.0, PR

**Files:**
- Modify: `CHANGELOG.md` (секция `[0.5.0] — 2026-12-23`)
- Modify: `README.md:64` (55 → 57 эндпоинтов), строка таблицы `sensors | 5` → `7` + «привязка новых (proximity)»
- Modify: `frontend/package.json:4` (`"version": "0.5.0"`)

- [ ] **Step 1: CHANGELOG** — `[0.5.0]`: Добавлено — режим привязки новых датчиков (proximity search, ~5–6 м, WS `pairing_found`, env `CF_PAIRING_PROXIMITY`); spike-результаты ссылкой на spec.
- [ ] **Step 2: README counts + package.json version.**
- [ ] **Step 3: Финальная верификация всей ветки**

Run: `cd backend-go && go vet ./... && go test ./... && go build ./... && cd ../frontend && npx tsc -b --noEmit && npm run lint --quiet && npm run build`
Expected: всё зелёное.

- [ ] **Step 4: Push и PR**

```bash
git push -u origin feat/sensor-pairing
gh pr create --base master --title "feat: привязка новых датчиков (proximity search)" --body "Спека: docs/superpowers/specs/2026-12-23-sensor-pairing-design.md. План: docs/superpowers/plans/2026-12-23-sensor-pairing.md"
gh pr checks --watch
```

Expected: CI (Go + Frontend) зелёный. Merge — после подтверждения пользователем (правило «Жизненный цикл веток»: слить в master, удалить ветку).
