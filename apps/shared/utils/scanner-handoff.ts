import type { MenuInfo, ScanTimesheetResponse, SwimmerResult, SwimStroke } from "../types/api";

/**
 * SwimHub 本体の FREE_PLAN_LIMITS.PRACTICE_TIMES_PER_LOG
 * (swim-hub packages/shared/constants/premium.ts) と同じ値。本体を変えたらここも変える。
 */
export const SWIMHUB_FREE_PRACTICE_TIMES_PER_LOG = 18;

/** scanner_handoffs に入れる { menu, swimmers }。ScanTimesheetResponse と同じ形 */
export type ScannerHandoffPayload = ScanTimesheetResponse;

export type ScannerHandoffBuildError = {
  code:
    | "menu"
    | "swimmers"
    | "swimmer_no"
    | "swimmer_style"
    | "time"
    | "size";
};

export type ScannerHandoffBuildResult =
  | { ok: true; payload: ScannerHandoffPayload; droppedTimes: boolean }
  | { ok: false; error: ScannerHandoffBuildError };

// 境界の正本: validation/scan-result.ts と swim-hub supabase/functions/scan-timesheet/index.ts。
// DB の scanner_handoff_payload_is_valid・本体 parseScannerHandoffPayload と同じ値を持つ。
const MAX_SWIMMERS = 200;
const MAX_NAME_LENGTH = 100;
const MAX_DESCRIPTION_LENGTH = 500;
const MAX_CIRCLE_SECONDS = 3600;
const MAX_TIME_SECONDS_EXCLUSIVE = 36000;
const MAX_MENU_BYTES = 4096;
const MAX_SWIMMERS_BYTES = 262144;

/** SwimHub が受け取れるメニューの範囲。結果画面の編集ダイアログも同じ範囲で入力を受ける */
export const MENU_LIMITS = {
  distance: { min: 1, max: 4000 },
  repCount: { min: 1, max: 50 },
  setCount: { min: 1, max: 20 },
  circle: { min: 1, max: MAX_CIRCLE_SECONDS },
} as const;
const STROKES: readonly SwimStroke[] = ["Fr", "Br", "Ba", "Fly", "IM"];

const fail = (code: ScannerHandoffBuildError["code"]): ScannerHandoffBuildResult => ({
  ok: false,
  error: { code },
});

const isIntInRange = (v: unknown, min: number, max: number): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;

/** コードポイント単位で切る (サロゲートペアを割らない) */
const truncateCodePoints = (s: string, max: number): string => {
  const chars = Array.from(s);
  return chars.length <= max ? s : chars.slice(0, max).join("");
};

const round2 = (v: number): number => Math.round(v * 100) / 100;

const byteLength = (value: unknown): number => new TextEncoder().encode(JSON.stringify(value)).length;

export function buildScannerHandoffPayload(
  menu: MenuInfo,
  swimmers: SwimmerResult[],
): ScannerHandoffBuildResult {
  if (
    !isIntInRange(menu.distance, MENU_LIMITS.distance.min, MENU_LIMITS.distance.max) ||
    !isIntInRange(menu.repCount, MENU_LIMITS.repCount.min, MENU_LIMITS.repCount.max) ||
    !isIntInRange(menu.setCount, MENU_LIMITS.setCount.min, MENU_LIMITS.setCount.max)
  ) {
    return fail("menu");
  }
  if (swimmers.length > MAX_SWIMMERS) return fail("swimmers");

  const slots = menu.repCount * menu.setCount;
  const seenNo = new Set<number>();
  let droppedTimes = false;
  const outSwimmers: SwimmerResult[] = [];

  for (const s of swimmers) {
    if (!isIntInRange(s.no, 1, 1000) || seenNo.has(s.no)) return fail("swimmer_no");
    seenNo.add(s.no);
    if (!STROKES.includes(s.style)) return fail("swimmer_style");

    const times: (number | null)[] = [];
    for (let i = 0; i < slots; i += 1) {
      const raw = s.times[i] ?? null;
      if (raw === null) {
        times.push(null);
        continue;
      }
      if (typeof raw !== "number" || !Number.isFinite(raw)) return fail("time");
      const rounded = round2(raw);
      if (!(rounded > 0 && rounded < MAX_TIME_SECONDS_EXCLUSIVE)) return fail("time");
      times.push(rounded);
    }
    // 格子に出ない分は捨てる。値が入っていたときだけ画面が知らせる
    if (s.times.slice(slots).some((t) => t !== null && t !== undefined)) droppedTimes = true;

    outSwimmers.push({
      no: s.no,
      name: truncateCodePoints(s.name.trim(), MAX_NAME_LENGTH),
      style: s.style,
      times,
    });
  }

  const outMenu: MenuInfo = {
    distance: menu.distance,
    repCount: menu.repCount,
    setCount: menu.setCount,
    // サークルは本体のフォームで直せるので、欠落・範囲外は null にして送る (送信は止めない)
    circle:
      typeof menu.circle === "number" && menu.circle > 0 && menu.circle <= MAX_CIRCLE_SECONDS
        ? menu.circle
        : null,
    description:
      typeof menu.description === "string"
        ? truncateCodePoints(menu.description, MAX_DESCRIPTION_LENGTH)
        : "",
  };

  // JSON.stringify は jsonb::text より空白が少ないため、DB の上限判定とは最大で数 % ずれる。
  // 超えた場合の最終判定は DB の CHECK (scanner 側は 23514 → 送信失敗の文言)。
  if (byteLength(outMenu) > MAX_MENU_BYTES || byteLength(outSwimmers) > MAX_SWIMMERS_BYTES) {
    return fail("size");
  }

  return { ok: true, payload: { menu: outMenu, swimmers: outSwimmers }, droppedTimes };
}
