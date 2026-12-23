import { create } from "zustand";
import type { HrUpdate, Sensor } from "../types";
import { api } from "../lib/api";

export interface HrPoint {
  t: number;
  hr: number;
}

// PairingFoundDevice — датчик, найденный в окне привязки (proximity);
// at — время последнего пакета (для сортировки «свежие сверху»).
export interface PairingFoundDevice {
  device_id: number;
  hr: number;
  at: number;
}

interface HrState {
  hrData: Record<number, HrUpdate>;
  hrHistory: Record<number, HrPoint[]>;
  sensors: Sensor[];
  newSensors: number[];
  pairing: { active: boolean; found: PairingFoundDevice[] };
  ws: WebSocket | null;
  demoMode: boolean;
  connectWs: () => void;
  disconnectWs: () => void;
  fetchSensors: () => Promise<void>;
  dismissNewSensor: (deviceId: number) => void;
  startPairing: () => Promise<void>;
  stopPairing: () => Promise<void>;
  initMode: () => Promise<void>;
  toggleDemo: () => Promise<void>;
}

const FIFTEEN_MIN = 15 * 60 * 1000;

export const useHrStore = create<HrState>((set, get) => ({
  hrData: {},
  hrHistory: {},
  sensors: [],
  newSensors: [],
  pairing: { active: false, found: [] },
  ws: null,
  demoMode: false,

  connectWs: () => {
    const existing = get().ws;
    if (existing && existing.readyState === WebSocket.OPEN) return;

    const protocol = location.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(`${protocol}//${location.host}/ws`);

    ws.onmessage = (e) => {
      const msg = JSON.parse(e.data);
      if (msg.type === "hr_update") {
        const now = Date.now();
        const point = { t: now, hr: msg.heart_rate };
        set((s) => {
          const prev = s.hrHistory[msg.device_id] || [];
          const cutoff = now - FIFTEEN_MIN;
          const next = [...prev, point].filter((p) => p.t >= cutoff);
          return {
            hrData: { ...s.hrData, [msg.device_id]: msg },
            hrHistory: { ...s.hrHistory, [msg.device_id]: next },
          };
        });
      } else if (msg.type === "new_sensor") {
        get().fetchSensors().then(() => {
          const sensor = get().sensors.find(
            (s) => s.device_id === msg.device_id,
          );
          if (sensor && sensor.athlete_id) return;
          set((s) => ({
            newSensors: s.newSensors.includes(msg.device_id)
              ? s.newSensors
              : [...s.newSensors, msg.device_id],
          }));
        });
      } else if (msg.type === "pairing_found") {
        // Окно привязки закрыто — события после стопа не показываем.
        set((s) => {
          if (!s.pairing.active) return s;
          const rest = s.pairing.found.filter(
            (f) => f.device_id !== msg.device_id,
          );
          return {
            pairing: {
              active: true,
              found: [
                ...rest,
                { device_id: msg.device_id, hr: msg.hr, at: Date.now() },
              ],
            },
          };
        });
      }
    };

    ws.onclose = () => {
      setTimeout(() => get().connectWs(), 3000);
    };

    set({ ws });
  },

  disconnectWs: () => {
    const ws = get().ws;
    if (ws) ws.close();
    set({ ws: null });
  },

  fetchSensors: async () => {
    const sensors = await api.sensors.list();
    set({ sensors });
  },

  dismissNewSensor: (deviceId: number) => {
    set((s) => ({
      newSensors: s.newSensors.filter((id) => id !== deviceId),
    }));
  },

  startPairing: async () => {
    await api.sensors.pairingStart();
    set({ pairing: { active: true, found: [] } });
  },

  stopPairing: async () => {
    try {
      await api.sensors.pairingStop();
    } finally {
      set((s) => ({ pairing: { ...s.pairing, active: false } }));
      // Список датчиков мог пополниться за окно привязки.
      get().fetchSensors().catch(() => {});
    }
  },

  initMode: async () => {
    try {
      const { mode } = await api.system.getMode();
      set({ demoMode: mode === "mock" });
    } catch {
      // нет связи с сервером — остаётся режим по умолчанию
    }
  },

  toggleDemo: async () => {
    const newMode = get().demoMode ? "ant" : "mock";
    try {
      await api.system.setMode(newMode);
      set(() => ({
        demoMode: newMode === "mock",
        hrData: {},
        hrHistory: {},
        newSensors: [],
      }));
      get().disconnectWs();
      setTimeout(() => {
        get().connectWs();
        get().fetchSensors();
      }, 500);
    } catch (e) {
      console.error("Failed to toggle demo mode:", e);
    }
  },
}));
