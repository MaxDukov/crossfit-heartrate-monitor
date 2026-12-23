package ant

import (
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/maxdukov/openant-go/easy"

	openant "github.com/maxdukov/openant-go/ant"

	"github.com/maxdukov/cf/backend-go/internal/collectors"
	"github.com/maxdukov/cf/backend-go/internal/db"
)

// newPairingEnv — стенд для pairing-тестов: один фейк-стик, реальная
// in-memory sqlite (колбэки found/data пишут в БД), tick 50 мс.
func newPairingEnv(t *testing.T, cb collectors.Callbacks) (*Collector, *fakeSticks) {
	t.Helper()

	d, err := db.Open(":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	t.Cleanup(func() { _ = d.Close() })
	if err := db.Migrate(d); err != nil {
		t.Fatalf("migrate: %v", err)
	}

	fs := newFakeSticks("stick-a")
	col := newCollector(d, 8, 1, cb,
		fs.lister,
		func(info openant.StickInfo) (*easy.Node, error) {
			if info.Serial != "stick-a" {
				return nil, fmt.Errorf("unknown stick %q", info.Serial)
			}
			return easy.NewWithDriver(fs.sim("stick-a"))
		},
		50*time.Millisecond, 0)
	return col, fs
}

// TestPairingLifecycle: start → found → авто-стоп по таймеру → повторный
// старт ок; hr=0 не шлёт событие; StopPairing идемпотентен.
func TestPairingLifecycle(t *testing.T) {
	var (
		mu    sync.Mutex
		found [][2]int // (deviceID, hr) в порядке поступления
	)
	col, fs := newPairingEnv(t, collectors.Callbacks{
		OnPairingFound: func(deviceID, hr int) {
			mu.Lock()
			defer mu.Unlock()
			found = append(found, [2]int{deviceID, hr})
		},
	})
	col.Start()
	defer col.Stop()

	count := func() int {
		mu.Lock()
		defer mu.Unlock()
		return len(found)
	}
	// startPairingReady — старт с ожиданием готовности сессий: сразу после
	// Start() сессия стика ещё настраивает каналы, и честный ответ —
	// «no free channel»; ждём готовности ретраем (до 2 с).
	startPairingReady := func(d time.Duration) error {
		deadline := time.Now().Add(2 * time.Second)
		for {
			err := col.StartPairing(d)
			if err == nil || !strings.Contains(err.Error(), "no free channel") || time.Now().After(deadline) {
				return err
			}
			time.Sleep(20 * time.Millisecond)
		}
	}
	waitFound := func(want int) {
		t.Helper()
		deadline := time.Now().Add(2 * time.Second)
		for time.Now().Before(deadline) {
			if count() == want {
				return
			}
			time.Sleep(20 * time.Millisecond)
		}
		mu.Lock()
		defer mu.Unlock()
		t.Fatalf("timeout: жду %d pairing-событий, есть %d (%v)", want, len(found), found)
	}

	// 1) Старт; повторный старт — ошибка already active.
	if err := startPairingReady(200 * time.Millisecond); err != nil {
		t.Fatalf("StartPairing: %v", err)
	}
	if err := col.StartPairing(time.Second); err == nil || !strings.Contains(err.Error(), "already") {
		t.Fatalf("повторный StartPairing = %v, хочу ошибку already active", err)
	}

	// 2) Датчик найден proximity-каналом → событие (999, 140).
	fs.sim("stick-a").EmitBroadcast(0, hrExtendedPage(999, 140))
	waitFound(1)
	mu.Lock()
	if found[0] != [2]int{999, 140} {
		mu.Unlock()
		t.Fatalf("found[0] = %v, хочу [999 140]", found[0])
	}
	mu.Unlock()

	// 3) hr=0 (страница без пульса) — события нет.
	fs.sim("stick-a").EmitBroadcast(0, hrExtendedPage(999, 0))
	time.Sleep(150 * time.Millisecond)
	if got := count(); got != 1 {
		t.Fatalf("hr=0 добавил событие: %d", got)
	}

	// 4) Авто-стоп по таймеру (200 мс истекли): события больше не шлются.
	time.Sleep(300 * time.Millisecond)
	fs.sim("stick-a").EmitBroadcast(0, hrExtendedPage(999, 141))
	time.Sleep(150 * time.Millisecond)
	if got := count(); got != 1 {
		t.Fatalf("после авто-стопа пришло событие: %d", got)
	}

	// 5) Сессия переиспользуема: после авто-стопа старт снова ок.
	if err := startPairingReady(50 * time.Millisecond); err != nil {
		t.Fatalf("StartPairing после авто-стопа: %v", err)
	}

	// 6) StopPairing идемпотентен, в том числе рядом со сработавшим таймером.
	time.Sleep(100 * time.Millisecond)
	col.StopPairing()
	col.StopPairing()
}

// TestPairingNoFreeChannel: все 8 каналов заняты датчиками →
// StartPairing возвращает «no free channel», StopPairing — no-op.
func TestPairingNoFreeChannel(t *testing.T) {
	var (
		mu     sync.Mutex
		newIDs []int
	)
	col, fs := newPairingEnv(t, collectors.Callbacks{
		OnNewSensor: func(deviceID int) {
			mu.Lock()
			defer mu.Unlock()
			newIDs = append(newIDs, deviceID)
		},
	})
	col.Start()
	defer col.Stop()

	// Занять все 8 каналов: по датчику на канал.
	for i := 0; i < 8; i++ {
		fs.sim("stick-a").EmitBroadcast(byte(i), hrExtendedPage(100+i, 120))
	}
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		mu.Lock()
		n := len(newIDs)
		mu.Unlock()
		if n >= 8 {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	mu.Lock()
	got := len(newIDs)
	mu.Unlock()
	if got < 8 {
		t.Fatalf("заняли %d/8 каналов (found: %v)", got, newIDs)
	}

	if err := col.StartPairing(time.Second); err == nil || !strings.Contains(err.Error(), "no free channel") {
		t.Fatalf("StartPairing на полном классе = %v, хочу no free channel", err)
	}
	col.StopPairing() // no-op
}
