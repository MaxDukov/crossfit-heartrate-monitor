// Package ant — ANT+-коллектор на базе openant-go.
//
// Поддерживает несколько USB-стиков: supervisor опрашивает список стиков
// (ant.Sticks) и управляет per-stick сессиями — по 8 wildcard-каналов
// на стик. Восстановление после сбоя стика выполняет auto-reconnect
// внутри easy.Node.Run; подключение нового стика подхватывается
// supervisor'ом без перезапуска коллектора.
package ant

import (
	"context"
	"database/sql"
	"errors"
	"log/slog"
	"sync"
	"sync/atomic"
	"time"

	openant "github.com/maxdukov/openant-go/ant"
	"github.com/maxdukov/openant-go/devices"
	"github.com/maxdukov/openant-go/easy"

	"github.com/maxdukov/cf/backend-go/internal/collectors"
)

// silenceThreshold — тишина дольше этого интервала при живых сессиях
// считается сбоем приёма: громкий ERROR + рестарт сессий (HR-пояс шлёт
// ~1 раз/сек, так что 5 минут молчания — гарантированно не норма).
const silenceThreshold = 5 * time.Minute

// Collector — фоновый ANT+-коллектор (один или несколько USB-стиков).
type Collector struct {
	db               *sql.DB
	callbacks        collectors.Callbacks
	maxSensors       int
	pairingThreshold byte // порог proximity search для режима привязки

	// stickLister возвращает список подключённых стиков (прод — openant.Sticks,
	// тесты — фейк). stickOpener строит Node для конкретного стика
	// (прод — easy.NewStick, тесты — фейк).
	stickLister func() []openant.StickInfo
	stickOpener func(openant.StickInfo) (*easy.Node, error)
	tick        time.Duration // интервал опроса списка стиков

	// Диагностика молчания приёма: отражает Health (ant_last_data_at),
	// один раз на эпизод молчания поднимает ERROR и перезапускает сессии.
	lastDataAt     atomic.Int64 // unix nanos; 0 — данных не было
	silenceAlerted atomic.Bool
	silence        time.Duration

	// mu защищает knownIDs, dedups и sessions.
	mu       sync.Mutex
	knownIDs map[int]bool
	dedups   map[int]*dedupEntry
	sessions map[string]*stickSession

	// Режим привязки (proximity search): одна активная сессия на коллектор.
	// pairingMu удерживается на время SetProximitySearch (ожидание ACK
	// стика до ~10 с на стик при подвисшем USB): Start/StopPairing и
	// graceful shutdown в этом случае блокируются на секунды — принятый
	// трейдофф (ревью Important #3): операция редкая, на живом стике —
	// миллисекунды, деградация самовосстанавливается.
	pairingMu    sync.Mutex
	pairingOn    bool
	pairingTimer *time.Timer

	stopOnce sync.Once
	stopCh   chan struct{}
	done     chan struct{}
}

// dedupEntry — состояние дедупликатора одного устройства.
type dedupEntry struct {
	dedup *collectors.Dedup
}

// stickSession — жизненный цикл одного стика.
type stickSession struct {
	key    string // StickInfo.String()
	cancel context.CancelFunc
	done   chan struct{}

	// node и heartRates записываются в горутине сессии до close(ready);
	// pairing-код читает их только после <-ready (happens-before через канал).
	node       *easy.Node
	heartRates []*devices.HeartRate
	ready      chan struct{}
	// pairingIdx — номер канала, переведённого в proximity-поиск
	// (-1 — режима нет); читается из колбэков данных.
	pairingIdx atomic.Int32
}

// New создаёт ANT+-коллектор с авто-детектом всех стиков
// (до maxSensors wildcard-каналов на каждом) и порогом proximity search
// pairingThreshold (1..255; 0 у стика означает «обычный поиск»).
func New(d *sql.DB, maxSensors int, pairingThreshold byte, cb collectors.Callbacks) *Collector {
	return newCollector(d, maxSensors, pairingThreshold, cb,
		openant.Sticks,
		func(info openant.StickInfo) (*easy.Node, error) { return easy.NewStick(info) },
		10*time.Second, silenceThreshold)
}

func newCollector(d *sql.DB, maxSensors int, pairingThreshold byte, cb collectors.Callbacks,
	stickLister func() []openant.StickInfo,
	stickOpener func(openant.StickInfo) (*easy.Node, error),
	tick time.Duration, silence time.Duration) *Collector {
	if maxSensors <= 0 {
		maxSensors = 8
	}
	if tick <= 0 {
		tick = 10 * time.Second
	}
	if silence <= 0 {
		silence = silenceThreshold
	}
	return &Collector{
		db:               d,
		callbacks:        cb,
		maxSensors:       maxSensors,
		pairingThreshold: pairingThreshold,
		stickLister:      stickLister,
		stickOpener:      stickOpener,
		tick:             tick,
		silence:          silence,
		knownIDs:         make(map[int]bool),
		dedups:           make(map[int]*dedupEntry),
		sessions:         make(map[string]*stickSession),
		stopCh:           make(chan struct{}),
		done:             make(chan struct{}),
	}
}

// Start запускает supervisor в фоновой горутине.
func (c *Collector) Start() {
	go c.run()
	slog.Info("ANT+ collector started", "max_sensors_per_stick", c.maxSensors)
}

// Stop останавливает supervisor и все сессии (idempotent).
func (c *Collector) Stop() {
	c.StopPairing() // погасить proximity-режим до отмены сессий
	c.stopOnce.Do(func() { close(c.stopCh) })
	<-c.done
	slog.Info("ANT+ collector stopped")
}

// run — supervisor: сверяет список стиков с активными сессиями,
// следит за молчанием приёма.
func (c *Collector) run() {
	defer close(c.done)
	ticker := time.NewTicker(c.tick)
	defer ticker.Stop()

	c.reconcileSticks()
	for {
		select {
		case <-c.stopCh:
			c.stopAllSessions()
			return
		case <-ticker.C:
			c.reconcileSticks()
			c.checkSilence()
		}
	}
}

// reconcileSticks синхронизирует активные сессии со списком стиков.
func (c *Collector) reconcileSticks() {
	sticks := c.stickLister()
	want := make(map[string]openant.StickInfo, len(sticks))
	for _, s := range sticks {
		want[s.String()] = s
	}

	c.mu.Lock()
	defer c.mu.Unlock()
	for key, sess := range c.sessions {
		if _, ok := want[key]; !ok {
			slog.Info("stick removed", "stick", key)
			delete(c.sessions, key)
			sess.cancel()
		}
	}
	// Мёртвые сессии (стик не открылся, ошибка каналов, Node.Run вернулся)
	// вычищаются — add-проход ниже пересоздаст сессию на этом же тике.
	for key, sess := range c.sessions {
		select {
		case <-sess.done:
			delete(c.sessions, key)
		default:
		}
	}
	for key, info := range want {
		if _, ok := c.sessions[key]; ok {
			continue
		}
		c.sessions[key] = c.startStickLocked(key, info)
	}
}

// startStickLocked запускает сессию стика. Вызывающий держит c.mu.
func (c *Collector) startStickLocked(key string, info openant.StickInfo) *stickSession {
	ctx, cancel := context.WithCancel(context.Background())
	sess := &stickSession{key: key, cancel: cancel, done: make(chan struct{}), ready: make(chan struct{})}
	sess.pairingIdx.Store(-1)
	slog.Info("stick added", "stick", key)
	go func() {
		defer close(sess.done)
		if err := c.runStick(ctx, info, sess); err != nil {
			// Восстановление внутри Node.Run (auto-reconnect); если сессия
			// всё же завершилась (ошибка открытия, каналов или Run вернулся) —
			// следующий тик reconcileSticks вычистит мёртвую запись
			// (sess.done закрыт) и пересоздаст сессию.
			slog.Error("ANT stick session failed", "stick", key, "err", err)
		}
	}()
	return sess
}

// stopAllSessions останавливает все сессии (используется Stop()).
func (c *Collector) stopAllSessions() {
	c.mu.Lock()
	dones := make([]chan struct{}, 0, len(c.sessions))
	for key, sess := range c.sessions {
		sess.cancel()
		dones = append(dones, sess.done)
		delete(c.sessions, key)
	}
	c.mu.Unlock()
	for _, done := range dones {
		<-done // Stop() возвращает управление только после полной остановки
	}
}

// checkSilence — детектор «стик есть, сессии живы, данных нет»: при
// молчании дольше silence один раз за эпизод поднимает ERROR и
// перезапускает все сессии (следующий тик reconcile откроет заново).
// Если данных не было вообще (lastDataAt == 0) — датчики могли просто
// не включаться, тревога не поднимается.
func (c *Collector) checkSilence() {
	c.mu.Lock()
	open := 0
	for _, sess := range c.sessions {
		select {
		case <-sess.done:
		default:
			open++
		}
	}
	c.mu.Unlock()
	if open == 0 {
		return
	}

	nanos := c.lastDataAt.Load()
	if nanos == 0 { // 0 = данных не было; time.Unix(0,0) — это 1970 год, не zero-time
		return
	}
	silent := time.Since(time.Unix(0, nanos))
	if silent < c.silence {
		return
	}
	if !c.silenceAlerted.CompareAndSwap(false, true) {
		return // уже алертнули и перезапустили в этом эпизоде
	}

	slog.Error("ANT+ data silence detected",
		"since_last_data", silent.Truncate(time.Second).String(),
		"open_sticks", open,
		"action", "restarting stick sessions")

	c.mu.Lock()
	for key, sess := range c.sessions {
		slog.Warn("stick session restart due to inactivity", "stick", key)
		delete(c.sessions, key)
		sess.cancel()
	}
	c.mu.Unlock()
}

// Status — снимок состояния приёма для /api/health.
func (c *Collector) Status() collectors.Status {
	c.mu.Lock()
	open := 0
	for _, sess := range c.sessions {
		select {
		case <-sess.done:
		default:
			open++
		}
	}
	c.mu.Unlock()
	st := collectors.Status{SticksOpen: open}
	if nanos := c.lastDataAt.Load(); nanos != 0 {
		st.LastDataAt = time.Unix(0, nanos)
	}
	return st
}

// runStick — один жизненный цикл Node: подключение, каналы, диспетчер.
// node.Run блокируется до отмены ctx; сбои стика восстанавливает
// auto-reconnect внутри Node (openant-go v0.1.2).
func (c *Collector) runStick(ctx context.Context, info openant.StickInfo, sess *stickSession) error {
	node, err := c.stickOpener(info)
	if err != nil {
		return err
	}
	defer node.Stop()
	sess.node = node

	if err := node.SetNetworkKey(0x00, devices.ANTPLUS_NETWORK_KEY); err != nil {
		return err
	}

	if err := c.setupChannels(node, sess); err != nil {
		return err
	}
	// Каналы готовы: pairing-код может читать sess.node/sess.heartRates.
	close(sess.ready)

	runDone := make(chan struct{})
	go func() {
		defer close(runDone)
		node.Run(ctx)
	}()

	select {
	case <-ctx.Done():
	case <-runDone:
	}
	// Дренируем диспетчер событий: node.Run может ещё доставлять
	// буферизованные данные в колбэки; Stop не должен возвращаться,
	// пока последний колбэк не отработал (контракт Run v0.1.2 —
	// гарантированный выход по ctx.Done, ожидание не зависает).
	<-runDone
	return nil
}

// setupChannels назначает maxSensors wildcard-каналов HR на Node и
// запоминает их в сессии (для pairing-режима). Порядок создания каналов
// соответствует их ID на стике.
func (c *Collector) setupChannels(node *easy.Node, sess *stickSession) error {
	for i := 0; i < c.maxSensors; i++ {
		hr, err := devices.NewHeartRate(node, 0 /* wildcard */, 0)
		if err != nil {
			return err
		}
		sess.heartRates = append(sess.heartRates, hr)
		idx := i

		hr.OnFound = func() {
			deviceID := hr.DeviceID // реальный ID после wildcard-поиска
			if deviceID == 0 {
				return
			}
			c.markDataReceived()

			c.mu.Lock()
			isNew := !c.knownIDs[deviceID]
			c.knownIDs[deviceID] = true
			c.mu.Unlock()

			slog.Info("sensor found", "device_id", deviceID)

			collectors.UpsertSensor(c.db, deviceID)

			if isNew && c.callbacks.OnNewSensor != nil &&
				!collectors.IsSensorAssigned(c.db, deviceID) &&
				!collectors.IsSensorIgnored(c.db, deviceID) {
				c.callbacks.OnNewSensor(deviceID)
			}
		}

		hr.OnDeviceData = func(_page int, _pageName string, data devices.DeviceData) {
			d, ok := data.(devices.HeartRateData)
			if !ok {
				return
			}
			hrVal := d.HeartRate
			if hrVal == 0 {
				return
			}
			c.markDataReceived()

			c.mu.Lock()
			st := c.dedups[hr.DeviceID]
			if st == nil {
				st = &dedupEntry{dedup: collectors.NewDedup(2 * time.Second)}
				c.dedups[hr.DeviceID] = st
			}
			pass := st.dedup.Pass(hrVal, time.Now())
			c.mu.Unlock()
			if !pass {
				return
			}

			collectors.UpdateSensorHR(c.db, hr.DeviceID, hrVal, d.BatteryPercentage)

			if c.callbacks.OnHRData != nil {
				c.callbacks.OnHRData(hr.DeviceID, hrVal, d.BatteryPercentage)
			}

			// Роутинг в режим привязки: событие шлёт только канал,
			// находящийся в proximity-поиске.
			if sess.pairingIdx.Load() == int32(idx) && c.callbacks.OnPairingFound != nil {
				c.callbacks.OnPairingFound(hr.DeviceID, hrVal)
			}
		}
	}
	return nil
}

// markDataReceived фиксирует факт приёма и закрывает эпизод молчания.
func (c *Collector) markDataReceived() {
	c.lastDataAt.Store(time.Now().UnixNano())
	if c.silenceAlerted.CompareAndSwap(true, false) {
		slog.Info("ANT+ data resumed after silence")
	}
}

// StartPairing переводит по одному свободному wildcard-каналу на каждом
// стике в proximity-поиск (порог pairingThreshold) на duration; по
// истечении — авто-стоп. Обычный скан остальных каналов не прерывается.
// Ошибки: «pairing already active» при активной сессии; «no free channel»,
// если все каналы уже заняты датчиками (или стики ещё не готовы).
func (c *Collector) StartPairing(duration time.Duration) error {
	c.pairingMu.Lock()
	defer c.pairingMu.Unlock()
	if c.pairingOn {
		return errors.New("pairing already active")
	}

	started := 0
	for _, sess := range c.liveSessions() {
		ok, err := sess.startPairing(c.pairingThreshold)
		if err != nil {
			slog.Warn("pairing: channel setup failed", "stick", sess.key, "err", err)
			continue
		}
		if ok {
			started++
		}
	}
	if started == 0 {
		return errors.New("no free channel for pairing")
	}
	c.pairingOn = true
	c.pairingTimer = time.AfterFunc(duration, c.StopPairing)
	slog.Info("pairing session started",
		"threshold", c.pairingThreshold, "channels", started, "duration", duration)
	return nil
}

// StopPairing досрочно гасит сессию привязки: сбрасывает таймер,
// возвращает каналы в обычный поиск. Идемпотентен.
func (c *Collector) StopPairing() {
	c.pairingMu.Lock()
	defer c.pairingMu.Unlock()
	if c.pairingTimer != nil {
		c.pairingTimer.Stop()
	}
	if !c.pairingOn {
		return
	}
	c.pairingOn = false
	for _, sess := range c.liveSessions() {
		idx := sess.pairingIdx.Swap(-1)
		if idx < 0 {
			continue
		}
		if ch := sess.node.Channel(byte(idx)); ch != nil {
			if err := ch.SetProximitySearch(0); err != nil {
				slog.Warn("pairing: proximity off failed", "stick", sess.key, "err", err)
			}
		}
	}
	slog.Info("pairing session stopped")
}

// liveSessions — снимок живых (не завершённых и с готовыми каналами)
// сессий. Вызывающий НЕ держит c.mu; для pairing-кода чтение
// sess.node/sess.heartRates безопасно после <-ready.
func (c *Collector) liveSessions() []*stickSession {
	c.mu.Lock()
	defer c.mu.Unlock()
	out := make([]*stickSession, 0, len(c.sessions))
	for _, sess := range c.sessions {
		select {
		case <-sess.done: // сессия завершилась — пропустить
		default:
			select {
			case <-sess.ready:
				out = append(out, sess)
			default: // каналы ещё настраиваются — пропустить
			}
		}
	}
	return out
}

// startPairing переводит первый свободный (не acquired) канал сессии в
// proximity-поиск. Возвращает false, если свободного канала нет.
func (s *stickSession) startPairing(threshold byte) (bool, error) {
	select {
	case <-s.ready:
	default:
		return false, nil // каналы сессии ещё настраиваются
	}
	for i, hr := range s.heartRates {
		if hr.Found() {
			continue
		}
		ch := s.node.Channel(byte(i))
		if ch == nil {
			continue
		}
		if err := ch.SetProximitySearch(threshold); err != nil {
			return false, err
		}
		s.pairingIdx.Store(int32(i))
		slog.Info("pairing: proximity search on",
			"stick", s.key, "channel", i, "threshold", threshold)
		return true, nil
	}
	return false, nil
}
