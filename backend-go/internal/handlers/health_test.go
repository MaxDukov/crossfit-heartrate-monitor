package handlers

import (
	"testing"
)

// TestHealthAntStickOffInMock: в mock-режиме поле ant_stick = "off" —
// приём не используется, fail был бы ложной тревогой.
func TestHealthAntStickOffInMock(t *testing.T) {
	ts := newTestServer(t)
	defer ts.close()

	out := ts.doJSON(t, "GET", "/api/health", 200)
	if out["ant_stick"] != "off" {
		t.Fatalf("ant_stick = %v, хочу off", out["ant_stick"])
	}
	if out["status"] != "ok" {
		t.Fatalf("status = %v, хочу ok", out["status"])
	}
}

// TestHealthAntStickFailWithoutSticks: в ant-режиме без открытых стиков
// health обязан сообщать ant_stick = "fail" — громко, а не молча.
func TestHealthAntStickFailWithoutSticks(t *testing.T) {
	ts := newTestServerAntMode(t)
	defer ts.close()

	out := ts.doJSON(t, "GET", "/api/health", 200)
	if out["ant_stick"] != "fail" {
		t.Fatalf("ant_stick = %v, хочу fail", out["ant_stick"])
	}
	if sticks, ok := out["ant_sticks"].(float64); !ok || sticks != 0 {
		t.Fatalf("ant_sticks = %v, хочу 0", out["ant_sticks"])
	}
}
