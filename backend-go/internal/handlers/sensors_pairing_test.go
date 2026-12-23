package handlers

import (
	"strings"
	"sync"
	"testing"
)

// TestPairingUnavailableInMock: без ANT-коллектора (mock-режим/не запущен)
// PairingController нет — старт → 409 с текстом в detail, стоп →
// 200 stopped (идемпотентно даже без контроллера).
func TestPairingUnavailableInMock(t *testing.T) {
	ts := newTestServer(t)
	defer ts.close()

	out := ts.doJSON(t, "POST", "/api/sensors/pairing/start", 409)
	detail, _ := out["detail"].(string)
	if detail == "" {
		t.Fatalf("start: хочу detail с причиной, got %v", out)
	}

	out = ts.doJSON(t, "POST", "/api/sensors/pairing/stop", 200)
	if out["status"] != "stopped" {
		t.Fatalf("stop: хочу {\"status\":\"stopped\"}, got %v", out)
	}
}

// TestCurrentCollectorConcurrent: параллельные читатели (двойной клик по
// «Привязка», две вкладки) обязаны получать установленный коллектор, а не
// nil из-за гонки channel-slot (ревью: Important #1) — иначе второй запрос
// видит 409 «only with ANT+ collector» вместо честного ответа контроллера.
func TestCurrentCollectorConcurrent(t *testing.T) {
	ts := newTestServerAntMode(t)
	defer ts.close()
	a := ts.app

	const (
		goroutines = 64
		iterations = 500
	)
	nils := make(chan struct{}, goroutines*iterations)
	var wg sync.WaitGroup
	for i := 0; i < goroutines; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for j := 0; j < iterations; j++ {
				if a.currentCollector() == nil {
					nils <- struct{}{}
				}
			}
		}()
	}
	wg.Wait()
	close(nils)
	if n := len(nils); n > 0 {
		t.Fatalf("currentCollector вернул nil %d раз(а) при установленном коллекторе — гонка channel-slot", n)
	}
}

// TestPairingRoutesRegistered: роуты pairing существуют — POST без
// контроллера даёт 409-JSON, а не 404 роутера.
func TestPairingRoutesRegistered(t *testing.T) {
	ts := newTestServer(t)
	defer ts.close()

	out := ts.doJSON(t, "POST", "/api/sensors/pairing/start", 409)
	if !strings.Contains(out["detail"].(string), "pairing") {
		t.Fatalf("start: detail без слова pairing: %v", out)
	}
}
