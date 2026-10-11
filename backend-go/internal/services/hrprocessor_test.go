package services

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/maxdukov/cf/backend-go/internal/db"
	"github.com/maxdukov/cf/backend-go/internal/ws"
)

// Сенсор без привязанного атлета — валидное состояние (пояс ещё не назначен).
// OnHRData должен рассылать hr_update с дефолтным max_hr, а не падать
// на Scan NULL (LEFT JOIN athletes даёт NULL max_hr) — регресс «датчик
// не обнаруживается».
func TestOnHRDataSensorWithoutAthlete(t *testing.T) {
	d, err := db.Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()
	if err := db.Migrate(d); err != nil {
		t.Fatal(err)
	}
	if _, err := d.Exec(`INSERT INTO sensors (device_id) VALUES (52881)`); err != nil {
		t.Fatal(err)
	}

	hub := ws.NewHub()
	srv := httptest.NewServer(http.HandlerFunc(hub.HandleWS))
	defer srv.Close()
	wsURL := "ws" + srv.URL[len("http"):]

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	conn, _, err := websocket.Dial(ctx, wsURL, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close(websocket.StatusNormalClosure, "")
	time.Sleep(100 * time.Millisecond) // даём hub зарегистрировать клиента

	p := NewHRProcessor(d, hub)
	p.OnHRData(52881, 150, 60)

	_, msg, err := conn.Read(ctx)
	if err != nil {
		t.Fatalf("нет broadcast: %v", err)
	}
	var payload struct {
		Type      string `json:"type"`
		DeviceID  int    `json:"device_id"`
		HeartRate int    `json:"heart_rate"`
		MaxHr     int    `json:"max_hr"`
		AthleteID *string `json:"athlete_id"`
	}
	if err := json.Unmarshal(msg, &payload); err != nil {
		t.Fatalf("bad json: %v", err)
	}
	if payload.Type != "hr_update" || payload.DeviceID != 52881 || payload.HeartRate != 150 {
		t.Fatalf("неожиданный payload: %s", msg)
	}
	if payload.MaxHr != 190 {
		t.Fatalf("max_hr: хочу дефолт 190, получено %d", payload.MaxHr)
	}
	if payload.AthleteID != nil {
		t.Fatalf("athlete_id: хочу null, получено %v", *payload.AthleteID)
	}
}
