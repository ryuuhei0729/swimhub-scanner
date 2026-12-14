/**
 * Sprint Contract v2 (swim-hub docs/specs/scanner-handoff.md) §2 S4b / §4 53
 *
 * 結果ごとに handoffId を store に持ち、setResult と名前・種目・タイム・選手の追加削除の更新で作り直す。
 * 編集が無い間は同じ ID (= 同じ ID で再送し、23505 を成功扱いにする前提)。
 * ID は expo-crypto の randomUUID で作る (Contract S4)。
 */
import type { ScanTimesheetResponse } from "@swimhub-scanner/shared";

let mockUuidSeq = 0;
jest.mock("expo-crypto", () => ({
  randomUUID: () => {
    mockUuidSeq += 1;
    return `00000000-0000-4000-8000-${String(mockUuidSeq).padStart(12, "0")}`;
  },
}));

import { useScanResultStore } from "../scanResultStore";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function result(): ScanTimesheetResponse {
  return {
    menu: { distance: 50, repCount: 2, setCount: 1, circle: null, description: "" },
    swimmers: [
      { no: 1, name: "A", style: "Fr", times: [30.1, 30.2] },
      { no: 2, name: "B", style: "Br", times: [35.1, null] },
    ],
  };
}

const store = () => useScanResultStore.getState();

beforeEach(() => {
  mockUuidSeq = 0;
  store().reset();
});

describe("scanResultStore の handoffId", () => {
  it("結果が無いときは null", () => {
    expect(store().handoffId).toBeNull();
  });

  it("setResult で UUID が入る", () => {
    store().setResult(result());
    expect(store().handoffId).toMatch(UUID_RE);
  });

  it("編集しなければ何度読んでも同じ", () => {
    store().setResult(result());
    const id = store().handoffId;
    expect(id).toMatch(UUID_RE);
    expect(store().handoffId).toBe(id);
    expect(useScanResultStore.getState().handoffId).toBe(id);
  });

  it("setResult をやり直すと (作り直し) 新しい ID", () => {
    store().setResult(result());
    const before = store().handoffId;
    store().setResult(result());
    expect(store().handoffId).toMatch(UUID_RE);
    expect(store().handoffId).not.toBe(before);
  });

  it.each([
    ["updateMenu", () => store().updateMenu({ distance: 100 })],
    ["updateSwimmerName", () => store().updateSwimmerName(1, "C")],
    ["updateSwimmerStyle", () => store().updateSwimmerStyle(1, "IM")],
    ["updateTime", () => store().updateTime(1, 0, 29.9)],
    ["updateTime (null にする)", () => store().updateTime(1, 0, null)],
    ["addSwimmer", () => store().addSwimmer()],
    ["removeSwimmer", () => store().removeSwimmer(2)],
  ])("%s の後は新しい ID", (_name, edit) => {
    store().setResult(result());
    const before = store().handoffId;
    edit();
    expect(store().handoffId).toMatch(UUID_RE);
    expect(store().handoffId).not.toBe(before);
  });

  // §7.1 R1: 値を変えずに編集を終えただけ (名前のセルを開いて閉じた、同じタイムを入れ直した、同じ種目を選び直した) なら
  // ID を作り直さない。作り直すと、同じ結果の再送が別の受け渡しになり、本体で二重に取り込める
  it.each([
    ["updateMenu (同じ値)", () => store().updateMenu({ distance: 50, repCount: 2, setCount: 1, circle: null })],
    ["updateSwimmerName (同じ名前)", () => store().updateSwimmerName(1, "A")],
    ["updateSwimmerStyle (同じ種目)", () => store().updateSwimmerStyle(2, "Br")],
    ["updateTime (同じタイム)", () => store().updateTime(1, 0, 30.1)],
    ["updateTime (null の欄に null)", () => store().updateTime(2, 1, null)],
    ["存在しない選手の更新", () => store().updateSwimmerName(99, "X")],
  ])("%s では ID は変わらない (§7.1 R1)", (_name, edit) => {
    store().setResult(result());
    const before = store().handoffId;
    expect(before).toMatch(UUID_RE);
    edit();
    expect(store().handoffId).toBe(before);
  });

  it("同じ値の更新では解析結果も変わらない", () => {
    store().setResult(result());
    const swimmersBefore = JSON.stringify(store().swimmers);
    store().updateSwimmerName(1, "A");
    store().updateTime(1, 0, 30.1);
    store().updateSwimmerStyle(2, "Br");
    expect(JSON.stringify(store().swimmers)).toBe(swimmersBefore);
  });

  it("reset で null に戻る", () => {
    store().setResult(result());
    store().reset();
    expect(store().handoffId).toBeNull();
  });
});

describe("scanResultStore の updateMenu", () => {
  it("渡した項目だけを書き換える", () => {
    store().setResult(result());
    store().updateMenu({ distance: 100, circle: 90 });
    expect(store().menu).toEqual({ distance: 100, repCount: 2, setCount: 1, circle: 90, description: "" });
  });

  it("本数・セット数を増やすと、足りない枠を null で埋める", () => {
    store().setResult(result());
    store().updateMenu({ setCount: 2 });
    expect(store().swimmers.map((s) => s.times)).toEqual([
      [30.1, 30.2, null, null],
      [35.1, null, null, null],
    ]);
  });

  it("減らしたとき、余った枠は全員が空の分だけ削る (入力済みのタイムは残す)", () => {
    store().setResult(result());
    store().updateMenu({ repCount: 4 });
    store().updateTime(2, 2, 36.0);
    store().updateMenu({ repCount: 1 });
    // 3本目に B のタイムがあるので 3 枠までは残り、全員が空の 4 枠目だけ消える
    expect(store().swimmers.map((s) => s.times)).toEqual([
      [30.1, 30.2, null],
      [35.1, null, 36.0],
    ]);
  });

  // タイムは読み取り順の1列のまま持ち、セットの区切りは本数から数え直す。
  // 本数の読み違いを直す操作なので、セットごとに枠を足したり詰めたりはしない
  it("セット数が2以上で本数を変えても、タイムの並び順は変えない", () => {
    store().setResult({
      menu: { distance: 50, repCount: 2, setCount: 2, circle: null, description: "" },
      swimmers: [{ no: 1, name: "A", style: "Fr", times: [30.1, 30.2, 30.3, 30.4] }],
    });
    store().updateMenu({ repCount: 3 });
    expect(store().swimmers[0]?.times).toEqual([30.1, 30.2, 30.3, 30.4, null, null]);
  });

  it("結果が無いときは何もしない", () => {
    store().updateMenu({ distance: 100 });
    expect(store().menu).toBeNull();
    expect(store().handoffId).toBeNull();
  });
});
