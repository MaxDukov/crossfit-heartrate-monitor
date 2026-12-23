package handlers

import (
	"strings"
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
