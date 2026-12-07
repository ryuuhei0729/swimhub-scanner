/**
 * Sprint Contract v2 (swim-hub docs/specs/scanner-handoff.md) §2 S1 / §1.2 / §4 32・50・54
 *
 * buildScannerHandoffPayload(menu, swimmers) は scanner_handoffs に送る { menu, swimmers } を組み立てる純関数。
 * - times を repCount × setCount の長さに揃える (足りなければ null 埋め、超えた分は捨てて送る。§7.1-1)
 * - 各タイムを小数第 2 位に丸める (丸めた後に範囲を検査する。§7.1-7)
 * - name は trim して 100 文字 (コードポイント) まで、description は 500 文字 (コードポイント) まで (§7.1-1・7)
 * - style が 5 種でなければ送らない。範囲外のメニュー (距離・本数・セット) も送らない
 * - §1.2 と同じ境界で検証し、通らなければ送らずエラー
 *
 * 返り値の形は QA が決めた:
 *   { ok: true, payload, droppedTimes } | { ok: false, error }
 *   droppedTimes … 捨てた (rep×set を超えた) 分に null でない値があったら true。
 *     画面はこれが true のときだけ、送る前に scannerHandoff.extraTimesDropped を出す (§7.1-1)
 *   error の中身は自由。画面は scannerHandoff.invalidPayload を出す (§7.1-2)
 *
 * 境界の正本は validateScanResult (validation/scan-result.ts) と
 * swim-hub の supabase/functions/scan-timesheet/index.ts。DB の CHECK
 * (scanner_handoff_payload_is_valid) と本体 parseScannerHandoffPayload にも
 * 同じ値の境界テストがある (Contract §1.2「3 か所に同じ境界値のテスト」)。
 * 値を変えるときは全部を同時に直すこと。
 */
import { describe, expect, expectTypeOf, it } from "vitest";
import type { MenuInfo, ScanTimesheetResponse, SwimmerResult } from "../../types/api";
import { validateScanResult } from "../../validation/scan-result";
import {
  buildScannerHandoffPayload,
  SWIMHUB_FREE_PRACTICE_TIMES_PER_LOG,
  type ScannerHandoffPayload,
} from "../scanner-handoff";
import * as sharedIndex from "../../index";

// 6 本 × 3 セット = 18 件。実物の記録表と同じ形 (null が混ざる)。
const baseMenu = (): MenuInfo => ({
  distance: 100,
  repCount: 6,
  setCount: 3,
  circle: 90,
  description: "100m x 6 x 3",
});

const times18 = (): (number | null)[] => [
  65.1, 65.4, null, 66.0, 65.8, 66.2, 64.9, 65.0, 65.3, null, 65.7, 66.1, 64.8, 65.2, 65.5, 65.9, 66.3, null,
];

const baseSwimmers = (): SwimmerResult[] => [
  { no: 1, name: "田中太郎", style: "Fr", times: times18() },
  { no: 2, name: "鈴木花子", style: "Br", times: times18() },
];

function build(menu: MenuInfo = baseMenu(), swimmers: SwimmerResult[] = baseSwimmers()) {
  return buildScannerHandoffPayload(menu, swimmers);
}

function okOf(result: ReturnType<typeof buildScannerHandoffPayload>) {
  if (!result.ok) {
    throw new Error(`expected ok but got error: ${JSON.stringify(result.error)}`);
  }
  return result;
}

function payloadOf(result: ReturnType<typeof buildScannerHandoffPayload>): ScannerHandoffPayload {
  if (!result.ok) {
    throw new Error(`expected ok but got error: ${JSON.stringify(result.error)}`);
  }
  return result.payload;
}

/** 1 選手だけの payload を作る (times の検証用) */
function buildWithTimes(times: (number | null)[], menu: Partial<MenuInfo> = {}) {
  return build({ ...baseMenu(), ...menu }, [{ no: 1, name: "A", style: "Fr", times }]);
}

describe("buildScannerHandoffPayload — 正常系", () => {
  it("実物の形 (6本×3セット = 18 件に null が混ざる) は通り、menu・swimmers がそのまま入る", () => {
    const payload = payloadOf(build());
    expect(payload.menu).toEqual(baseMenu());
    expect(payload.swimmers).toHaveLength(2);
    expect(payload.swimmers[0]).toEqual({ no: 1, name: "田中太郎", style: "Fr", times: times18() });
    expect(payload.swimmers[1]?.style).toBe("Br");
  });

  it("payload は menu と swimmers だけを持つ (id・user_id・日付などを混ぜない)", () => {
    const payload = payloadOf(build());
    expect(Object.keys(payload).sort()).toEqual(["menu", "swimmers"]);
    expect(Object.keys(payload.menu).sort()).toEqual(
      ["circle", "description", "distance", "repCount", "setCount"].sort(),
    );
    for (const s of payload.swimmers) {
      expect(Object.keys(s).sort()).toEqual(["name", "no", "style", "times"]);
    }
  });

  it("JSON にしても値が変わらない (jsonb に入れる前提)", () => {
    const payload = payloadOf(build());
    expect(JSON.parse(JSON.stringify(payload))).toEqual(payload);
  });

  it.each(["Fr", "Br", "Ba", "Fly", "IM"] as const)("style %s は通る", (style) => {
    const result = build(baseMenu(), [{ no: 1, name: "A", style, times: times18() }]);
    expect(payloadOf(result).swimmers[0]?.style).toBe(style);
  });

  it("circle が null でも通る", () => {
    expect(payloadOf(build({ ...baseMenu(), circle: null })).menu.circle).toBeNull();
  });

  it("入力の menu・swimmers を書き換えない (純関数)", () => {
    const menu = baseMenu();
    const swimmers: SwimmerResult[] = [
      { no: 1, name: "  田中  ", style: "Fr", times: [65.456, null] },
    ];
    const snapshot = JSON.parse(JSON.stringify({ menu, swimmers }));
    build(menu, swimmers);
    expect({ menu, swimmers }).toEqual(snapshot);
  });
});

describe("buildScannerHandoffPayload — times を repCount × setCount に揃える", () => {
  it("足りない分は末尾を null で埋めて repCount × setCount 件にする", () => {
    const payload = payloadOf(buildWithTimes([65.1, 66.2, 67.3]));
    expect(payload.swimmers[0]?.times).toHaveLength(18);
    expect(payload.swimmers[0]?.times.slice(0, 3)).toEqual([65.1, 66.2, 67.3]);
    expect(payload.swimmers[0]?.times.slice(3)).toEqual(Array(15).fill(null));
  });

  it("空の times は全部 null の 18 件になる", () => {
    const payload = payloadOf(buildWithTimes([]));
    expect(payload.swimmers[0]?.times).toEqual(Array(18).fill(null));
  });

  it("ちょうど repCount × setCount 件ならそのまま", () => {
    const payload = payloadOf(buildWithTimes(times18()));
    expect(payload.swimmers[0]?.times).toEqual(times18());
  });

  it("足りないとき・ちょうどのときは droppedTimes = false", () => {
    expect(okOf(buildWithTimes([65.1])).droppedTimes).toBe(false);
    expect(okOf(buildWithTimes(times18())).droppedTimes).toBe(false);
  });

  it("repCount × setCount を超えた分は捨てて送る (送信は止めない)", () => {
    const result = okOf(buildWithTimes([...times18(), 70.0, 71.0]));
    expect(result.payload.swimmers[0]?.times).toEqual(times18());
  });

  it("捨てた分に null でない値があれば droppedTimes = true (画面が警告を出す)", () => {
    expect(okOf(buildWithTimes([...times18(), null, 70.0])).droppedTimes).toBe(true);
  });

  it("捨てた分が全部 null なら droppedTimes = false (警告しない)", () => {
    const result = okOf(buildWithTimes([...times18(), null, null, null]));
    expect(result.droppedTimes).toBe(false);
    expect(result.payload.swimmers[0]?.times).toEqual(times18());
  });

  it("1 人でも捨てた値があれば droppedTimes = true", () => {
    const result = okOf(
      build(baseMenu(), [
        { no: 1, name: "A", style: "Fr", times: times18() },
        { no: 2, name: "B", style: "Br", times: [...times18(), 99.9] },
      ]),
    );
    expect(result.droppedTimes).toBe(true);
    expect(result.payload.swimmers.map((s) => s.times.length)).toEqual([18, 18]);
  });

  it("捨てる分の値は検査しない (範囲外の 0 や 36000 があっても、捨てるので送れる)", () => {
    const result = okOf(buildWithTimes([...times18(), 0, 36000]));
    expect(result.payload.swimmers[0]?.times).toEqual(times18());
    expect(result.droppedTimes).toBe(true);
  });

  it("選手ごとに長さが違っても、全員 repCount × setCount に揃う", () => {
    const payload = payloadOf(
      build(baseMenu(), [
        { no: 1, name: "A", style: "Fr", times: [60] },
        { no: 2, name: "B", style: "Ba", times: times18() },
      ]),
    );
    expect(payload.swimmers.map((s) => s.times.length)).toEqual([18, 18]);
  });

  it("最大の 50 本 × 20 セット = 1000 件まで揃えられる", () => {
    const payload = payloadOf(buildWithTimes([30], { repCount: 50, setCount: 20 }));
    expect(payload.swimmers[0]?.times).toHaveLength(1000);
  });
});

describe("buildScannerHandoffPayload — タイムを小数第 2 位に丸める", () => {
  it.each([
    [65.456, 65.46],
    [65.454, 65.45],
    [30.1, 30.1],
    [65.0, 65],
    [0.006, 0.01],
  ])("%s → %s", (input, expected) => {
    const payload = payloadOf(buildWithTimes([input]));
    expect(payload.swimmers[0]?.times[0]).toBe(expected);
  });

  it("丸めた結果に浮動小数の端数 (65.10000000000001 など) が残らない", () => {
    const payload = payloadOf(buildWithTimes([65.1 + 0.000000001, 30.3, 0.1 + 0.2]));
    const [a, b, c] = payload.swimmers[0]!.times;
    expect(a).toBe(65.1);
    expect(b).toBe(30.3);
    expect(c).toBe(0.3);
  });

  it("null は null のまま", () => {
    const payload = payloadOf(buildWithTimes([null, 61.234]));
    expect(payload.swimmers[0]?.times.slice(0, 2)).toEqual([null, 61.23]);
  });
});

describe("buildScannerHandoffPayload — 名前", () => {
  it("前後の空白を trim する", () => {
    const payload = payloadOf(
      build(baseMenu(), [{ no: 1, name: "  田中 太郎　 ", style: "Fr", times: [] }]),
    );
    expect(payload.swimmers[0]?.name).toBe("田中 太郎");
  });

  it("空文字は空文字のまま通る (読み取れなかった名前)", () => {
    const payload = payloadOf(build(baseMenu(), [{ no: 1, name: "   ", style: "Fr", times: [] }]));
    expect(payload.swimmers[0]?.name).toBe("");
  });

  it("100 文字ちょうどはそのまま", () => {
    const name = "あ".repeat(100);
    const payload = payloadOf(build(baseMenu(), [{ no: 1, name, style: "Fr", times: [] }]));
    expect(payload.swimmers[0]?.name).toBe(name);
  });

  it("101 文字以上は 100 文字に切る (エラーにはしない)", () => {
    const name = "あ".repeat(150);
    const payload = payloadOf(build(baseMenu(), [{ no: 1, name, style: "Fr", times: [] }]));
    expect(payload.swimmers[0]?.name).toBe("あ".repeat(100));
  });

  it("trim してから 100 文字に切る (先頭の空白で文字数を食わない)", () => {
    const name = `${" ".repeat(10)}${"a".repeat(100)}`;
    const payload = payloadOf(build(baseMenu(), [{ no: 1, name, style: "Fr", times: [] }]));
    expect(payload.swimmers[0]?.name).toBe("a".repeat(100));
  });

  it("サロゲートペア (絵文字) の途中で切らない (孤立サロゲートは jsonb が拒否する)", () => {
    const name = `${"a".repeat(99)}😀😀`;
    const payload = payloadOf(build(baseMenu(), [{ no: 1, name, style: "Fr", times: [] }]));
    const out = payload.swimmers[0]!.name;
    expect(out).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
    expect(Array.from(out).length).toBeLessThanOrEqual(100);
    expect(out.startsWith("a".repeat(99))).toBe(true);
  });
});

describe("buildScannerHandoffPayload — 送らない (エラー) 入力", () => {
  it.each(["XX", "", "fr", "FR"])("style %j は送らない", (style) => {
    const result = build(baseMenu(), [
      { no: 1, name: "A", style: style as SwimmerResult["style"], times: [] },
    ]);
    expect(result.ok).toBe(false);
  });

  it.each([
    ["0", 0],
    ["負数", -1],
    ["36000 (10 時間)", 36000],
    ["NaN", Number.NaN],
    ["Infinity", Number.POSITIVE_INFINITY],
  ])("タイム %s は送らない", (_label, value) => {
    expect(buildWithTimes([value]).ok).toBe(false);
  });

  it("タイム 35999.99 は通る (36000 未満)", () => {
    expect(buildWithTimes([35999.99]).ok).toBe(true);
  });

  it("丸めた後で 36000 になるタイム (35999.996) は送らない (DB は丸めた値を受け取る)", () => {
    expect(buildWithTimes([35999.996]).ok).toBe(false);
  });

  it("丸めた後で 0 になるタイム (0.004) は送らない (DB は 0 < x を要求する)", () => {
    expect(buildWithTimes([0.004]).ok).toBe(false);
  });

  it("no が重複していたら送らない", () => {
    const result = build(baseMenu(), [
      { no: 1, name: "A", style: "Fr", times: [] },
      { no: 1, name: "B", style: "Fr", times: [] },
    ]);
    expect(result.ok).toBe(false);
  });

  it.each([
    ["0", 0],
    ["1001", 1001],
    ["小数", 1.5],
  ])("no %s は送らない", (_label, no) => {
    expect(build(baseMenu(), [{ no, name: "A", style: "Fr", times: [] }]).ok).toBe(false);
  });

  it.each([
    ["1", 1],
    ["1000", 1000],
  ])("no %s は通る", (_label, no) => {
    expect(build(baseMenu(), [{ no, name: "A", style: "Fr", times: [] }]).ok).toBe(true);
  });

  it("選手 200 人は通り、201 人は送らない", () => {
    const swimmers = (n: number): SwimmerResult[] =>
      Array.from({ length: n }, (_, i) => ({ no: i + 1, name: "", style: "Fr", times: [] }));
    expect(build(baseMenu(), swimmers(200)).ok).toBe(true);
    expect(build(baseMenu(), swimmers(201)).ok).toBe(false);
  });

  it("circle 3600 は通る", () => {
    expect(payloadOf(build({ ...baseMenu(), circle: 3600 })).menu.circle).toBe(3600);
  });

  it("description 500 文字はそのまま", () => {
    const description = "あ".repeat(500);
    expect(payloadOf(build({ ...baseMenu(), description })).menu.description).toBe(description);
  });

  it("description 501 文字以上は 500 文字 (コードポイント) に切って送る (§7.1-1)", () => {
    const payload = payloadOf(build({ ...baseMenu(), description: "あ".repeat(800) }));
    expect(payload.menu.description).toBe("あ".repeat(500));
  });

  it("description を切るとき絵文字 (サロゲートペア) を割らない", () => {
    const payload = payloadOf(build({ ...baseMenu(), description: `${"a".repeat(499)}😀😀` }));
    const out = payload.menu.description;
    expect(out).toBe(`${"a".repeat(499)}😀`);
    expect(Array.from(out).length).toBe(500);
  });
});

describe("buildScannerHandoffPayload — circle が無い・範囲外なら null にして送る (§7.1 R2)", () => {
  // サークルは本体のフォームで直せるので、送信は止めない。DB の CHECK は null を受け入れる
  it.each([
    ["欠落 (undefined)", undefined],
    ["0", 0],
    ["負数", -10],
    ["3601", 3601],
    ["NaN", Number.NaN],
    ["文字列", "90"],
  ])("circle が %s → 送れて、payload の circle は null", (_label, circle) => {
    const menu = { ...baseMenu(), circle } as unknown as MenuInfo;
    if (circle === undefined) delete (menu as Partial<MenuInfo>).circle;
    const result = build(menu);
    expect(result.ok).toBe(true);
    expect(payloadOf(result).menu.circle).toBeNull();
    // JSON にしても circle のキーが残る (jsonb で null と欠落を区別させない)
    expect(JSON.parse(JSON.stringify(payloadOf(result).menu))).toHaveProperty("circle", null);
  });

  it.each([
    ["90", 90],
    ["0.5 (0 より大きい)", 0.5],
    ["3600 (上限)", 3600],
  ])("範囲内の circle %s はそのまま", (_label, circle) => {
    expect(payloadOf(build({ ...baseMenu(), circle })).menu.circle).toBe(circle);
  });

  it("null は null のまま", () => {
    expect(payloadOf(build({ ...baseMenu(), circle: null })).menu.circle).toBeNull();
  });
});

describe("buildScannerHandoffPayload — description が文字列でなければ \"\" にして送る (§7.1 R3)", () => {
  it.each([
    ["数値 123", 123],
    ["null", null],
    ["欠落 (undefined)", undefined],
    ["オブジェクト", { text: "x" }],
  ])("description が %s → 送れて、payload の description は \"\"", (_label, description) => {
    const menu = { ...baseMenu(), description } as unknown as MenuInfo;
    if (description === undefined) delete (menu as Partial<MenuInfo>).description;
    const result = build(menu);
    expect(result.ok).toBe(true);
    expect(payloadOf(result).menu.description).toBe("");
  });
});

/**
 * §1.2 の境界。正本 validateScanResult と同じ値で受け入れ・拒否することを、
 * 値の表ではなく validateScanResult の判定そのものと突き合わせて確かめる
 * (正本だけ変わったときにここが落ちる)。
 */
describe("buildScannerHandoffPayload — 境界が validateScanResult (正本) と同じ", () => {
  const cases: Array<{ field: "distance" | "repCount" | "setCount"; value: number; ok: boolean }> = [
    { field: "distance", value: 1, ok: true },
    { field: "distance", value: 4000, ok: true },
    { field: "distance", value: 0, ok: false },
    { field: "distance", value: 4001, ok: false },
    { field: "distance", value: 50.5, ok: false },
    { field: "repCount", value: 1, ok: true },
    { field: "repCount", value: 50, ok: true },
    { field: "repCount", value: 0, ok: false },
    { field: "repCount", value: 51, ok: false },
    { field: "repCount", value: 2.5, ok: false },
    { field: "setCount", value: 1, ok: true },
    { field: "setCount", value: 20, ok: true },
    { field: "setCount", value: 0, ok: false },
    { field: "setCount", value: 21, ok: false },
  ];

  it.each(cases)("$field = $value → ok=$ok", ({ field, value, ok }) => {
    const menu: MenuInfo = { ...baseMenu(), [field]: value };
    // times は空にして、長さの検証ではなく menu の範囲で判定させる
    const swimmers: SwimmerResult[] = [{ no: 1, name: "A", style: "Fr", times: [] }];
    const response: ScanTimesheetResponse = { menu, swimmers };

    // 期待値の表が正本とずれていないこと
    expect(validateScanResult(response)).toBe(ok);
    // 組み立ても正本と同じ判定をすること
    expect(buildScannerHandoffPayload(menu, swimmers).ok).toBe(ok);
  });
});

describe("SWIMHUB_FREE_PRACTICE_TIMES_PER_LOG", () => {
  it("本体の FREE_PLAN_LIMITS.PRACTICE_TIMES_PER_LOG (swim-hub packages/shared/constants/premium.ts) と同じ 18", () => {
    // 本体の値を変えたらここも変えること (Contract S4b)。
    // 本体 DB のトリガ enforce_free_practice_times_limit も 18 件/ログ。
    expect(SWIMHUB_FREE_PRACTICE_TIMES_PER_LOG).toBe(18);
  });
});

describe("@swimhub-scanner/shared の入口から使える (mobile・web で共用)", () => {
  it("index から buildScannerHandoffPayload と定数を re-export している", () => {
    expect(typeof (sharedIndex as Record<string, unknown>).buildScannerHandoffPayload).toBe("function");
    expect((sharedIndex as Record<string, unknown>).SWIMHUB_FREE_PRACTICE_TIMES_PER_LOG).toBe(18);
  });
});

describe("型 (Contract §4 11 の scanner 側。tsc --noEmit で検査され、vitest 実行時は何もしない)", () => {
  it("insert する行 { id } & payload のキーは列 GRANT の id, menu, swimmers だけ", () => {
    // payload に列が増えると (例: date・user_id) 列 GRANT で 42501 になるので、型の段階で止める
    expectTypeOf<keyof ({ id: string } & ScannerHandoffPayload)>().toEqualTypeOf<"id" | "menu" | "swimmers">();
  });

  it("payload の menu と swimmers[] のキーは本体の TimesheetScanResult と同じ形", () => {
    expectTypeOf<keyof ScannerHandoffPayload["menu"]>().toEqualTypeOf<
      "distance" | "repCount" | "setCount" | "circle" | "description"
    >();
    expectTypeOf<keyof ScannerHandoffPayload["swimmers"][number]>().toEqualTypeOf<"no" | "name" | "style" | "times">();
  });

  it("組み立ての成功時の payload は ScannerHandoffPayload で、droppedTimes を持つ", () => {
    type Ok = Extract<ReturnType<typeof buildScannerHandoffPayload>, { ok: true }>;
    expectTypeOf<Ok["payload"]>().toEqualTypeOf<ScannerHandoffPayload>();
    expectTypeOf<Ok["droppedTimes"]>().toEqualTypeOf<boolean>();
  });
});
