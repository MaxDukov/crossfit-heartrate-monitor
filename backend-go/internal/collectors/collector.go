// Package collectors — интерфейс источников ЧСС-данных (mock / ANT+).
package collectors

import (
	"database/sql"
	"log/slog"
	"strings"
	"sync"
	"time"

	"github.com/maxdukov/cf/backend-go/internal/db"
)

// Callbacks — события, которые источник данных отправляет в приложение.
type Callbacks struct {
	// OnHRData вызывается при каждом новом значении пульса.
	OnHRData func(deviceID int, hr int, battery int)
	// OnNewSensor вызывается при обнаружении нового датчика.
	OnNewSensor func(deviceID int)
	// OnPairingFound вызывается при находке датчика в режиме привязки
	// (proximity search): только датчики рядом с консолью.
	OnPairingFound func(deviceID int, hr int)
}

// PairingController — опциональное расширение Collector: управляемый
// режим привязки новых датчиков. Реализует только ant-коллектор;
// mock не поддерживает (handlers обрабатывают отсутствие через 409).
type PairingController interface {
	// StartPairing переводит свободные каналы в proximity-поиск на
	// duration; по истечении — авто-стоп.
	StartPairing(duration time.Duration) error
	// StopPairing досрочно гасит сессию привязки (идемпотентен).
	StopPairing()
}

// Collector — источник ЧСС-данных. Реализации: mock, ant (ANT+ USB-стик).
type Collector interface {
	Start()
	Stop()
	// Status — снимок состояния для /api/health.
	Status() Status
}

// Status — состояние источника ЧСС-данных.
type Status struct {
	// SticksOpen — число живых сессий стиков (0 — приём не работает).
	SticksOpen int
	// LastDataAt — время последнего принятого HR-пакета
	// (zero — данных ещё не было; датчики могли просто не включаться).
	LastDataAt time.Time
}

// Healthy —true, если есть хотя бы одна живая сессия стика.
func (s Status) Healthy() bool { return s.SticksOpen > 0 }

// UpsertSensor создаёт запись датчика, если её ещё нет.
func UpsertSensor(d *sql.DB, deviceID int) {
	_, err := d.Exec(
		`INSERT INTO sensors (device_id, athlete_id, ignored) VALUES (?, NULL, 0)
		 ON CONFLICT(device_id) DO NOTHING`,
		deviceID,
	)
	if err != nil {
		slog.Error("upsert sensor", "device_id", deviceID, "err", err)
	}
}

// UpdateSensorHR обновляет последние показания датчика.
// battery == 0xFF (255) — маркер «батарея неизвестна», не перезаписываем.
func UpdateSensorHR(d *sql.DB, deviceID, hr, battery int) {
	var sb strings.Builder
	sb.WriteString(`UPDATE sensors SET last_hr = ?, last_seen_at = ?`)
	args := []any{hr, db.NowDB()}
	if battery != 0xFF {
		sb.WriteString(`, battery_level = ?`)
		args = append(args, battery)
	}
	sb.WriteString(` WHERE device_id = ?`)
	args = append(args, deviceID)
	_, err := d.Exec(sb.String(), args...)
	if err != nil {
		slog.Error("update sensor hr", "device_id", deviceID, "err", err)
	}
}

// IsSensorAssigned — привязан ли датчик к спортсмену.
func IsSensorAssigned(d *sql.DB, deviceID int) bool {
	var athleteID sql.NullString
	err := d.QueryRow(`SELECT athlete_id FROM sensors WHERE device_id = ?`, deviceID).Scan(&athleteID)
	if err != nil {
		return false
	}
	return athleteID.Valid && athleteID.String != ""
}

// IsSensorIgnored — помечен ли датчик как проигнорированный.
func IsSensorIgnored(d *sql.DB, deviceID int) bool {
	var ignored bool
	err := d.QueryRow(`SELECT ignored FROM sensors WHERE device_id = ?`, deviceID).Scan(&ignored)
	return err == nil && ignored
}

// Dedup — дедупликатор «тот же пульс чаще, чем раз в N секунд».
type Dedup struct {
	mu      sync.Mutex
	lastHR  int
	hasLast bool
	lastAt  time.Time
	window  time.Duration
}

// NewDedup создаёт дедупликатор с окном (например, 2 секунды).
func NewDedup(window time.Duration) *Dedup { return &Dedup{window: window} }

// Pass возвращает true, если событие нужно обработать.
func (dd *Dedup) Pass(hr int, now time.Time) bool {
	dd.mu.Lock()
	defer dd.mu.Unlock()
	if dd.hasLast && dd.lastHR == hr && now.Sub(dd.lastAt) < dd.window {
		return false
	}
	dd.lastHR = hr
	dd.lastAt = now
	dd.hasLast = true
	return true
}
