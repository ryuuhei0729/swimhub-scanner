import { create } from "zustand";
import { randomUUID } from "expo-crypto";
import type {
  ScanTimesheetResponse,
  MenuInfo,
  SwimmerResult,
  SwimStroke,
} from "@swimhub-scanner/shared";

interface ScanResultStore {
  menu: MenuInfo | null;
  swimmers: SwimmerResult[];
  /** SwimHub への受け渡し ID。結果を編集・作り直すたびに変わり、それまでは同じ ID で再送する */
  handoffId: string | null;
  setResult: (response: ScanTimesheetResponse) => void;
  /** 距離・本数・セット数・サークルの手直し。本数・セット数が変わったらタイムの枠数も合わせる */
  updateMenu: (patch: Partial<Pick<MenuInfo, "distance" | "repCount" | "setCount" | "circle">>) => void;
  updateSwimmerName: (no: number, name: string) => void;
  updateSwimmerStyle: (no: number, style: SwimStroke) => void;
  updateTime: (no: number, index: number, time: number | null) => void;
  addSwimmer: () => void;
  removeSwimmer: (no: number) => void;
  reset: () => void;
}

export const useScanResultStore = create<ScanResultStore>((set) => ({
  menu: null,
  swimmers: [],
  handoffId: null,

  setResult: (response) =>
    set({
      menu: response.menu,
      swimmers: response.swimmers,
      handoffId: randomUUID(),
    }),

  updateMenu: (patch) =>
    set((state) => {
      if (!state.menu) return state;
      const menu = { ...state.menu, ...patch };
      const unchanged =
        menu.distance === state.menu.distance &&
        menu.repCount === state.menu.repCount &&
        menu.setCount === state.menu.setCount &&
        menu.circle === state.menu.circle;
      if (unchanged) return state;

      // 枠数は 本数×セット数 に合わせる。足りない分は未読み取り (null) で埋め、
      // 余る分は全員が空のときだけ削る (入力済みのタイムは消さない)
      const slots = menu.repCount * menu.setCount;
      let lastFilled = 0;
      for (const s of state.swimmers) {
        s.times.forEach((time, i) => {
          if (time !== null && time !== undefined && i + 1 > lastFilled) lastFilled = i + 1;
        });
      }
      const length = Math.max(slots, lastFilled);
      const swimmers = state.swimmers.map((s) =>
        s.times.length === length
          ? s
          : { ...s, times: Array.from({ length }, (_, i) => s.times[i] ?? null) },
      );
      return { menu, swimmers, handoffId: randomUUID() };
    }),

  // 値が変わらない更新 (セルを開いて閉じただけなど) は state をそのまま返し、ID も作り直さない
  updateSwimmerName: (no, name) =>
    set((state) => {
      if (!state.swimmers.some((s) => s.no === no && s.name !== name)) return state;
      return {
        swimmers: state.swimmers.map((s) => (s.no === no ? { ...s, name } : s)),
        handoffId: randomUUID(),
      };
    }),

  updateSwimmerStyle: (no, style) =>
    set((state) => {
      if (!state.swimmers.some((s) => s.no === no && s.style !== style)) return state;
      return {
        swimmers: state.swimmers.map((s) => (s.no === no ? { ...s, style } : s)),
        handoffId: randomUUID(),
      };
    }),

  updateTime: (no, index, time) =>
    set((state) => {
      if (!state.swimmers.some((s) => s.no === no && (s.times[index] ?? null) !== time)) return state;
      return {
        swimmers: state.swimmers.map((s) => {
          if (s.no !== no) return s;
          const newTimes = [...s.times];
          newTimes[index] = time;
          return { ...s, times: newTimes };
        }),
        handoffId: randomUUID(),
      };
    }),

  addSwimmer: () =>
    set((state) => {
      const maxNo = state.swimmers.reduce((max, s) => Math.max(max, s.no), 0);
      const timeLength = state.swimmers[0]?.times.length ?? 0;
      const newSwimmer: SwimmerResult = {
        no: maxNo + 1,
        name: "",
        style: "Fr",
        times: Array(timeLength).fill(null) as (number | null)[],
      };
      return { swimmers: [...state.swimmers, newSwimmer], handoffId: randomUUID() };
    }),

  removeSwimmer: (no) =>
    set((state) => ({
      swimmers: state.swimmers.filter((s) => s.no !== no).map((s, i) => ({ ...s, no: i + 1 })),
      handoffId: randomUUID(),
    })),

  reset: () => set({ menu: null, swimmers: [], handoffId: null }),
}));
