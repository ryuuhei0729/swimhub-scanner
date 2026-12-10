/**
 * Sprint Contract v2 (swim-hub docs/specs/scanner-handoff.md) の scanner mobile 分。
 * 結果画面 (app/(app)/index.tsx の ScannerScreen) の「SwimHub に送る」。
 *
 * 対象: §2 S2 / S3 / S4 / S4b / S5 / S7、§4 32〜35・40・52〜54
 *
 * - 文言は t のモックでキーをそのまま出す (キー一覧は報告を参照)。
 *   メッセージの出し方は Alert でも画面内のテキストでもよい (expectMessage が両方を見る)
 * - ResultTable / ExportSheet は置き場所を確かめるためのスタブに差し替える
 *   (中身のテストは各コンポーネントの責務。ここでは store を直接更新して「編集」を表す)
 * - Supabase は lib/supabase の `supabase` を getter で差し替え、null の場合も試す
 *
 * ゲスト廃止 (トラック1 D2・成功条件 8) で書き換えた点:
 * - ゲストのログインシート (旧 S3 / §4 52) の describe と「ゲストで結果 → ログイン後に送る」を削除した。
 *   (app) にはログイン済みしか入れず、送信ボタンは常に送信に進む
 * - 送信先アカウントは常に表示する (旧「ゲストには出さない」を置き換え)
 * - 末尾に、同じ画面 (ScannerScreen) のホーム側 (プラン表示・日次上限・解析) の describe を足した
 */
import React from "react";
import { Alert, Linking, Platform } from "react-native";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import type { ScanTimesheetResponse, SubscriptionInfo } from "@swimhub-scanner/shared";
import { i18nResources } from "@swimhub-scanner/i18n";

// ---------------------------------------------------------------------------
// モック
// ---------------------------------------------------------------------------

// ScannerScreen はテンプレート画像のピンチズームに reanimated を使う。native 部分は jest に無いので
// パッケージ公式の mock を当てる (無いと import 時に WorkletsError で落ちる)
jest.mock("react-native-worklets", () => jest.requireActual("react-native-worklets/src/mock"));
// reanimated 4.7.1 (Expo SDK 58) の公式 mock は実物の src/index を読み込み、その初期化
// (src/initializers.native.ts の initializeReanimatedModule) が、jest で使われる JSReanimated の
// setCSSEventHandler を呼んで「not available in JSReanimated」で throw する。
// 公式 mock (API の揃ったスタブ) はそのまま使い、この初期化だけを止める
jest.mock("react-native-reanimated/src/initializers", () => ({
  initializeReanimatedModule: () => {},
}));
jest.mock("react-native-reanimated", () => jest.requireActual("react-native-reanimated/mock"));

const mockPush = jest.fn();
const mockReplace = jest.fn();
jest.mock("expo-router", () => ({
  useRouter: () => ({ push: mockPush, replace: mockReplace, back: jest.fn() }),
  useSegments: () => ["(app)"],
}));

jest.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts && Object.keys(opts).length > 0 ? `${key} ${JSON.stringify(opts)}` : key,
  }),
}));

type MockAuth = {
  user: { id: string; email: string; user_metadata: Record<string, unknown> } | null;
  isAuthenticated: boolean;
  subscription: SubscriptionInfo | null;
};
let mockAuth: MockAuth;
jest.mock("@/contexts/AuthProvider", () => ({
  useAuth: () => mockAuth,
}));

jest.mock("@/lib/api-client", () => {
  class ApiError extends Error {
    code: string;
    constructor(message: string, code: string) {
      super(message);
      this.code = code;
    }
  }
  return {
    ApiError,
    getUserStatus: jest.fn(() =>
      Promise.resolve({
        plan: "free",
        premiumExpiresAt: null,
        todayScanCount: 0,
        dailyLimit: 1,
        maxSwimmers: null,
        canScan: true,
        remainingScans: 1,
        subscriptionStatus: null,
        tokensUsedToday: 0,
        tokensRemaining: 1,
      }),
    ),
    scanTimesheet: jest.fn(),
  };
});
jest.mock("@/lib/timesheet-print", () => ({
  shareTimesheetPdf: jest.fn(),
  shareTimesheetImage: jest.fn(),
}));
jest.mock("@/lib/ads/interstitial-ad", () => ({
  createInterstitialAdController: jest.fn(() => null),
  isAdsConfigured: jest.fn(() => false),
}));
jest.mock("@/lib/ads/ads-sdk", () => ({
  prepareAdsSdk: jest.fn(() => Promise.resolve(false)),
}));
jest.mock("@/lib/ads/ad-eligibility", () => ({
  shouldShowAds: jest.fn(() => false),
}));
jest.mock("@/components/ads/AdPrivacyOptionsLink", () => ({
  AdPrivacyOptionsLink: () => null,
}));
// ホーム側の describe が、渡されたプラン・残り回数・上限を確かめる (描画はしない)
const mockUsageIndicatorProps: Array<{
  plan: string;
  remaining: number | null;
  dailyLimit: number | null;
  onUpsellPress: () => void;
}> = [];
jest.mock("@/components/plan/UsageIndicator", () => ({
  UsageIndicator: (props: (typeof mockUsageIndicatorProps)[number]) => {
    mockUsageIndicatorProps.push(props);
    return null;
  },
}));
jest.mock("expo-image-picker", () => ({
  launchImageLibraryAsync: jest.fn(),
  launchCameraAsync: jest.fn(),
  requestCameraPermissionsAsync: jest.fn(() => Promise.resolve({ granted: true })),
}));
jest.mock("@/components/scanner/ResultTable", () => {
  const { Text: RNText } = jest.requireActual<typeof import("react-native")>("react-native");
  return { ResultTable: () => <RNText testID="result-table-stub">result-table</RNText> };
});
jest.mock("@/components/scanner/ExportSheet", () => {
  const { Text: RNText } = jest.requireActual<typeof import("react-native")>("react-native");
  return { ExportSheet: () => <RNText testID="export-sheet-stub">export-sheet</RNText> };
});

// handoffId は expo-crypto の randomUUID で作る (Contract S4)。テストでは連番の UUID にする
let mockUuidSeq = 0;
jest.mock("expo-crypto", () => ({
  randomUUID: () => {
    mockUuidSeq += 1;
    return `00000000-0000-4000-8000-${String(mockUuidSeq).padStart(12, "0")}`;
  },
  getRandomBytes: (n: number) => new Uint8Array(n),
}));

// lib/supabase の supabase は null があり得る (Contract S4)
type InsertResult = { data: null; error: { code: string; message: string } | null };
const mockInsert = jest.fn<Promise<InsertResult>, [Record<string, unknown>]>();
const mockFrom = jest.fn((_table: string) => ({ insert: mockInsert }));
let mockSupabaseClient: { from: typeof mockFrom } | null = { from: mockFrom };
jest.mock("@/lib/supabase", () => ({
  get supabase() {
    return mockSupabaseClient;
  },
  clearMmkvCaches: jest.fn(),
}));

import { ActionSheetIOS } from "react-native";
import * as ImagePicker from "expo-image-picker";
import ScannerScreen from "../app/(app)/index";
import { useScanResultStore } from "../stores/scanResultStore";
import { getUserStatus, scanTimesheet } from "@/lib/api-client";

// ---------------------------------------------------------------------------
// フィクスチャ・ヘルパー
// ---------------------------------------------------------------------------

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const APP_STORE_URL = "https://apps.apple.com/app/id6756808731";
const EMAIL = "taro@example.com";

const FREE: SubscriptionInfo = {
  plan: "free",
  status: null,
  cancelAtPeriodEnd: false,
  premiumExpiresAt: null,
  trialEnd: null,
};
const PREMIUM: SubscriptionInfo = {
  plan: "premium",
  status: "active",
  cancelAtPeriodEnd: false,
  premiumExpiresAt: null,
  trialEnd: null,
};

function loggedIn(subscription: SubscriptionInfo = FREE): MockAuth {
  return {
    user: { id: "user-1", email: EMAIL, user_metadata: {} },
    isAuthenticated: true,
    subscription,
  };
}

function times(n: number, start = 65): (number | null)[] {
  return Array.from({ length: n }, (_, i) => (i % 7 === 2 ? null : start + i / 10));
}

/** 6 本 × 3 セット = 18 件 */
function sampleResult(overrides: Partial<ScanTimesheetResponse["menu"]> = {}): ScanTimesheetResponse {
  const menu = { distance: 100, repCount: 6, setCount: 3, circle: 90, description: "100m x 6 x 3", ...overrides };
  const len = menu.repCount * menu.setCount;
  return {
    menu,
    swimmers: [
      { no: 1, name: "田中太郎", style: "Fr", times: times(len) },
      { no: 2, name: "鈴木花子", style: "Br", times: times(Math.min(len, 10), 70) },
    ],
  };
}

/**
 * 結果を store に入れる (= 解析済み。ログインから戻ってきた状態と同じ)。
 * 描画前に呼ぶので act は要らない (RNTL 14 の act は await が必要で、同期で呼ぶと以後の描画が流れなくなる)
 */
function seedStore(result: ScanTimesheetResponse = sampleResult()) {
  useScanResultStore.getState().setResult(result);
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

const OK: InsertResult = { data: null, error: null };

function escapeRe(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Alert か画面内テキストのどちらかで key の文言が出ている */
async function expectMessage(key: string) {
  await waitFor(() => {
    const inText = screen.queryAllByText(new RegExp(escapeRe(key))).length > 0;
    const inAlert = (Alert.alert as jest.Mock).mock.calls.some((call: unknown[]) =>
      call.slice(0, 2).some((s) => typeof s === "string" && s.includes(key)),
    );
    expect(inText || inAlert).toBe(true);
  });
}

/** Alert にボタンがあれば、キャンセル以外の最初のボタンを押す (App Store を開く前の確認など) */
function pressAlertConfirmIfAny() {
  const calls = (Alert.alert as jest.Mock).mock.calls as unknown[][];
  for (const call of calls) {
    const buttons = call[2] as Array<{ style?: string; onPress?: () => void }> | undefined;
    const confirm = buttons?.find((b) => b.style !== "cancel" && b.onPress);
    confirm?.onPress?.();
  }
}

function sendButton() {
  return screen.getByText("scannerHandoff.send");
}

/**
 * 送信ボタンを押して、送信処理 (insert → 本体を開く) の完了まで待つ。
 * RNTL 14 の fireEvent はハンドラが返した Promise を返すので、await すると insert の完了まで待つ
 */
async function pressSend() {
  await fireEvent.press(sendButton());
}

/**
 * 送信ボタンを押し始める。act の処理だけ済ませて、ハンドラの完了 (insert の保留など) は待たない。
 * 戻り値の done を await するとハンドラの完了まで待てる
 */
async function startPressSend(): Promise<{ done: Promise<unknown> }> {
  const done = fireEvent.press(sendButton());
  // fireEvent 内の act を終わらせる (この後の act と重ねない)
  await new Promise((r) => setTimeout(r, 0));
  return { done };
}

/** 描画ツリーを前から順にたどり、テキストと testID を出現順に並べる (toJSON は循環参照があり JSON にできない) */
function renderedOrder(): string[] {
  const out: string[] = [];
  const walk = (node: unknown): void => {
    if (node == null) return;
    if (typeof node === "string") {
      out.push(node);
      return;
    }
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    const n = node as { props?: { testID?: unknown }; children?: unknown };
    if (typeof n.props?.testID === "string") out.push(n.props.testID);
    walk(n.children);
  };
  walk(screen.toJSON());
  return out;
}

function insertedRows() {
  return mockInsert.mock.calls.map((c) => c[0]);
}

let openURLSpy: jest.SpyInstance;
const originalOS = Platform.OS;
function setOS(os: "ios" | "android") {
  Object.defineProperty(Platform, "OS", { get: () => os, configurable: true });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockUuidSeq = 0;
  mockAuth = loggedIn();
  mockSupabaseClient = { from: mockFrom };
  mockInsert.mockResolvedValue(OK);
  useScanResultStore.getState().reset();
  jest.spyOn(Alert, "alert").mockImplementation(() => {});
  openURLSpy = jest.spyOn(Linking, "openURL").mockResolvedValue(true);
  setOS("ios");
});
afterEach(() => {
  openURLSpy.mockRestore();
  (Alert.alert as jest.Mock).mockRestore?.();
  Object.defineProperty(Platform, "OS", { get: () => originalOS, configurable: true });
});

// ---------------------------------------------------------------------------
// S2: ボタンの表示と置き場所
// ---------------------------------------------------------------------------

describe("結果画面の「SwimHub に送る」 (S2 / §4 33)", () => {
  it("結果表のすぐ下・書き出しの上に出る", async () => {
    seedStore();
    await render(<ScannerScreen />);
    expect(sendButton()).toBeTruthy();
    const order = renderedOrder();
    const table = order.indexOf("result-table-stub");
    const button = order.indexOf("scannerHandoff.send");
    const exportSheet = order.indexOf("export-sheet-stub");
    expect(table).toBeGreaterThanOrEqual(0);
    expect(table).toBeLessThan(button);
    expect(button).toBeLessThan(exportSheet);
  });

  it("補足「SwimHub でチームか自分の練習を選んで保存します」が出る", async () => {
    seedStore();
    await render(<ScannerScreen />);
    expect(screen.getByText("scannerHandoff.sendHint")).toBeTruthy();
  });

  it("選手が 0 人のときは出ない", async () => {
    seedStore({ ...sampleResult(), swimmers: [] });
    await render(<ScannerScreen />);
    expect(screen.getByText("scanner.noSwimmersTitle")).toBeTruthy();
    expect(screen.queryByText("scannerHandoff.send")).toBeNull();
  });

  it("全員を削除して 0 人になったら消える", async () => {
    seedStore();
    await render(<ScannerScreen />);
    expect(sendButton()).toBeTruthy();
    await act(async () => {
      useScanResultStore.getState().removeSwimmer(1);
      useScanResultStore.getState().removeSwimmer(1);
    });
    expect(screen.queryByText("scannerHandoff.send")).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// ゲスト廃止後: ログインのシートは無く、押すと送信に進む (トラック1 D2)
// ---------------------------------------------------------------------------

describe("ログインのシートが無い (トラック1 D2)", () => {
  it("押すとログインを促すシートを出さずに insert へ進む", async () => {
    seedStore();
    await render(<ScannerScreen />);
    await pressSend();
    await waitFor(() => expect(mockInsert).toHaveBeenCalledTimes(1));
    expect(screen.queryByText("scannerHandoff.loginRequired")).toBeNull();
    expect(screen.queryByText("scannerHandoff.goToLogin")).toBeNull();
    expect(mockPush).not.toHaveBeenCalledWith("/(app)/login-method");
    expect(mockPush).not.toHaveBeenCalledWith("/(app)/email-signup");
  });

  it("AuthProvider の値に旧版の isGuest: true が残っていても、ログイン済みならシートを出さずに送り、送信先を出す", async () => {
    mockAuth = { ...loggedIn(), isGuest: true } as MockAuth;
    seedStore();
    await render(<ScannerScreen />);
    expect(screen.getByText(/scannerHandoff\.sendingAccount/)).toBeTruthy();
    await pressSend();
    await waitFor(() => expect(mockInsert).toHaveBeenCalledTimes(1));
    expect(screen.queryByText("scannerHandoff.loginRequired")).toBeNull();
  });
});

describe("ログインから戻ったときの step の復元 (S3 / §4 52)", () => {
  it("store に結果があれば、画面を作り直しても最初から結果画面が出る (step の初期値 = result)", async () => {
    seedStore();
    await render(<ScannerScreen />);
    expect(screen.getByText("scanner.resultHeader")).toBeTruthy();
    expect(screen.getByTestId("result-table-stub")).toBeTruthy();
    expect(screen.queryByText("scanner.selectImage")).toBeNull();
  });

  it("store が空なら従来どおり画像選択 (idle) から始まる", async () => {
    await render(<ScannerScreen />);
    expect(screen.getByText("scanner.selectImage")).toBeTruthy();
    expect(screen.queryByText("scanner.resultHeader")).toBeNull();
  });

  it("結果画面 → (セッション切れで get-started へ。再ログイン後に AuthGate の replace で画面が作り直される) → 結果画面が残り、そのまま送れる (仕様 52)", async () => {
    const result = sampleResult();
    seedStore(result);
    const first = await render(<ScannerScreen />);
    expect(screen.getByText("scanner.resultHeader")).toBeTruthy();
    await first.unmount();

    await render(<ScannerScreen />);
    expect(screen.getByText("scanner.resultHeader")).toBeTruthy();
    expect(screen.queryByText("scanner.selectImage")).toBeNull();
    await pressSend();

    await waitFor(() => expect(mockInsert).toHaveBeenCalledTimes(1));
    const row = insertedRows()[0]!;
    expect((row.menu as { distance: number }).distance).toBe(result.menu.distance);
    expect((row.swimmers as Array<{ name: string }>).map((s) => s.name)).toEqual(["田中太郎", "鈴木花子"]);
    await waitFor(() => expect(openURLSpy).toHaveBeenCalledWith(`swimhub://scanner-result/${row.id as string}`));
  });
});

// ---------------------------------------------------------------------------
// S4: 送信
// ---------------------------------------------------------------------------

describe("ログイン済みの送信 (S4 / §4 32・34)", () => {
  it("scanner_handoffs に { id, menu, swimmers } だけを insert し、id は UUID", async () => {
    seedStore();
    await render(<ScannerScreen />);
    await pressSend();
    await waitFor(() => expect(mockInsert).toHaveBeenCalledTimes(1));
    expect(mockFrom).toHaveBeenCalledWith("scanner_handoffs");
    expect(mockFrom.mock.calls.every(([table]) => table === "scanner_handoffs")).toBe(true);
    const row = insertedRows()[0]!;
    // 列 GRANT は id, menu, swimmers だけ (user_id・expires_at などを送ると 42501)
    expect(Object.keys(row).sort()).toEqual(["id", "menu", "swimmers"]);
    expect(row.id).toMatch(UUID_RE);
  });

  it("payload は組み立て (S1) を通る: times が rep×set に揃い、小数第 2 位に丸まる", async () => {
    const result = sampleResult();
    result.swimmers[0]!.times[0] = 65.456;
    seedStore(result);
    await render(<ScannerScreen />);
    await pressSend();
    await waitFor(() => expect(mockInsert).toHaveBeenCalledTimes(1));
    const swimmers = insertedRows()[0]!.swimmers as Array<{ times: (number | null)[] }>;
    expect(swimmers.map((s) => s.times.length)).toEqual([18, 18]);
    expect(swimmers[0]!.times[0]).toBe(65.46);
    // 2 人目は 10 件しか無かったので残り 8 件は null
    expect(swimmers[1]!.times.slice(10)).toEqual(Array(8).fill(null));
  });

  it("結果画面で直した名前・タイム・選手の削除が payload に反映される", async () => {
    seedStore();
    await render(<ScannerScreen />);
    await act(async () => {
      const s = useScanResultStore.getState();
      s.updateSwimmerName(1, "  佐藤 一郎  ");
      s.updateSwimmerStyle(1, "Fly");
      s.updateTime(1, 0, 61.234);
      s.removeSwimmer(2);
    });
    await pressSend();
    await waitFor(() => expect(mockInsert).toHaveBeenCalledTimes(1));
    const swimmers = insertedRows()[0]!.swimmers as Array<{
      no: number;
      name: string;
      style: string;
      times: (number | null)[];
    }>;
    expect(swimmers).toHaveLength(1);
    expect(swimmers[0]).toMatchObject({ no: 1, name: "佐藤 一郎", style: "Fly" });
    expect(swimmers[0]!.times[0]).toBe(61.23);
  });

  it("insert 成功後に swimhub://scanner-result/{id} を開く", async () => {
    seedStore();
    await render(<ScannerScreen />);
    await pressSend();
    await waitFor(() => expect(openURLSpy).toHaveBeenCalled());
    const id = insertedRows()[0]!.id as string;
    expect(openURLSpy).toHaveBeenCalledWith(`swimhub://scanner-result/${id}`);
  });

  it("本体を開くのは insert が終わってから (insert 中は開かない)", async () => {
    const pending = deferred<InsertResult>();
    mockInsert.mockReturnValueOnce(pending.promise);
    seedStore();
    await render(<ScannerScreen />);
    const press = await startPressSend();
    await waitFor(() => expect(mockInsert).toHaveBeenCalledTimes(1));
    expect(openURLSpy).not.toHaveBeenCalled();
    await act(async () => pending.resolve(OK));
    await press.done;
    await waitFor(() => expect(openURLSpy).toHaveBeenCalledTimes(1));
  });

  it("主キー重複 (23505) は成功扱いで本体を開く", async () => {
    mockInsert.mockResolvedValueOnce({
      data: null,
      error: { code: "23505", message: "duplicate key value violates unique constraint" },
    });
    seedStore();
    await render(<ScannerScreen />);
    await pressSend();
    await waitFor(() => expect(openURLSpy).toHaveBeenCalledTimes(1));
    expect(openURLSpy.mock.calls[0]![0]).toMatch(/^swimhub:\/\/scanner-result\//);
    expect((Alert.alert as jest.Mock).mock.calls.flat().join(" ")).not.toContain("scannerHandoff.sendFailed");
  });

  it("権限エラー (42501) は「このアカウントでは送れません」で、本体は開かない", async () => {
    mockInsert.mockResolvedValueOnce({
      data: null,
      error: { code: "42501", message: "new row violates row-level security policy" },
    });
    seedStore();
    await render(<ScannerScreen />);
    await pressSend();
    await expectMessage("scannerHandoff.permissionDenied");
    expect(openURLSpy).not.toHaveBeenCalled();
  });

  it("通信エラー (error が返る) は「送信できませんでした…」で、本体は開かない", async () => {
    mockInsert.mockResolvedValueOnce({
      data: null,
      error: { code: "", message: "TypeError: Network request failed" },
    });
    seedStore();
    await render(<ScannerScreen />);
    await pressSend();
    await expectMessage("scannerHandoff.sendFailed");
    expect(openURLSpy).not.toHaveBeenCalled();
  });

  it("通信エラー (insert が reject) でも落ちずに「送信できませんでした…」", async () => {
    mockInsert.mockRejectedValueOnce(new TypeError("Network request failed"));
    seedStore();
    await render(<ScannerScreen />);
    await pressSend();
    await expectMessage("scannerHandoff.sendFailed");
    expect(openURLSpy).not.toHaveBeenCalled();
  });

  it("失敗の後はもう一度押せる (送信中の状態が解ける)", async () => {
    mockInsert.mockResolvedValueOnce({ data: null, error: { code: "", message: "Network request failed" } });
    seedStore();
    await render(<ScannerScreen />);
    await pressSend();
    await expectMessage("scannerHandoff.sendFailed");
    await pressSend();
    await waitFor(() => expect(mockInsert).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(openURLSpy).toHaveBeenCalledTimes(1));
  });

  it("Supabase クライアントが null なら送らずに「送信できませんでした…」(落ちない)", async () => {
    mockSupabaseClient = null;
    seedStore();
    await render(<ScannerScreen />);
    await pressSend();
    await expectMessage("scannerHandoff.sendFailed");
    expect(openURLSpy).not.toHaveBeenCalled();
  });

  it("送信中の二重タップは insert 1 回だけ", async () => {
    const pending = deferred<InsertResult>();
    mockInsert.mockReturnValueOnce(pending.promise);
    seedStore();
    await render(<ScannerScreen />);
    const first = await startPressSend();
    const second = await startPressSend();
    const third = await startPressSend();
    await waitFor(() => expect(mockInsert).toHaveBeenCalled());
    expect(mockInsert).toHaveBeenCalledTimes(1);
    await act(async () => pending.resolve(OK));
    await Promise.all([first.done, second.done, third.done]);
    await waitFor(() => expect(openURLSpy).toHaveBeenCalledTimes(1));
    expect(mockInsert).toHaveBeenCalledTimes(1);
  });

  it("rep×set を超えたタイムは捨てて送り、捨てた値があれば送る前に「表の本数を超えるタイムは送られません」 (§7.1-1)", async () => {
    // Alert にボタンがあれば「続ける」側を押す (案内してから送る形でも、案内だけ出して送る形でもよい)
    const order: string[] = [];
    (Alert.alert as jest.Mock).mockImplementation(
      (title: string, message?: string, buttons?: Array<{ style?: string; onPress?: () => void }>) => {
        order.push(`alert:${title} ${message ?? ""}`);
        buttons?.find((b) => b.style !== "cancel" && b.onPress)?.onPress?.();
      },
    );
    mockInsert.mockImplementation(async () => {
      order.push("insert");
      return OK;
    });
    const result = sampleResult();
    result.swimmers[0]!.times = [...times(18), 70.5]; // 6×3 = 18 を 1 件超える (null でない)
    seedStore(result);
    await render(<ScannerScreen />);
    await pressSend();
    await expectMessage("scannerHandoff.extraTimesDropped");
    await waitFor(() => expect(mockInsert).toHaveBeenCalledTimes(1));
    const swimmers = insertedRows()[0]!.swimmers as Array<{ times: (number | null)[] }>;
    expect(swimmers[0]!.times).toHaveLength(18);
    expect(swimmers[0]!.times).not.toContain(70.5);
    // Alert で出した場合は insert より前
    const alertAt = order.findIndex((o) => o.includes("scannerHandoff.extraTimesDropped"));
    if (alertAt >= 0) expect(alertAt).toBeLessThan(order.indexOf("insert"));
    await waitFor(() => expect(openURLSpy).toHaveBeenCalledTimes(1));
  });

  it("超えた分が全部 null なら案内を出さずにそのまま送る", async () => {
    const result = sampleResult();
    result.swimmers[0]!.times = [...times(18), null, null];
    seedStore(result);
    await render(<ScannerScreen />);
    await pressSend();
    await waitFor(() => expect(mockInsert).toHaveBeenCalledTimes(1));
    expect((insertedRows()[0]!.swimmers as Array<{ times: unknown[] }>)[0]!.times).toHaveLength(18);
    expect(screen.queryByText(/scannerHandoff\.extraTimesDropped/)).toBeNull();
    expect((Alert.alert as jest.Mock).mock.calls.flat().join(" ")).not.toContain("scannerHandoff.extraTimesDropped");
  });

  it.each([
    ["範囲外の距離 (4001m)", () => sampleResult({ distance: 4001 })],
    [
      "不正な種目",
      () => {
        const r = sampleResult();
        r.swimmers[0]!.style = "XX" as ScanTimesheetResponse["swimmers"][number]["style"];
        return r;
      },
    ],
  ])("組み立てで弾かれる結果 (%s) は送らず「この解析結果は SwimHub に送れる形になっていません」 (§7.1-2)", async (_label, make) => {
    seedStore(make());
    await render(<ScannerScreen />);
    await pressSend();
    await expectMessage("scannerHandoff.invalidPayload");
    expect(mockInsert).not.toHaveBeenCalled();
    expect(openURLSpy).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// S4b / §4 53: 同じ handoffId での再送と、編集後の新しい ID
// ---------------------------------------------------------------------------

describe("再送 (S4b / §4 53)", () => {
  it("編集が無い間の再送は同じ handoffId (2 回目の 23505 は成功扱い)", async () => {
    seedStore();
    await render(<ScannerScreen />);
    await pressSend();
    await waitFor(() => expect(openURLSpy).toHaveBeenCalledTimes(1));

    mockInsert.mockResolvedValueOnce({
      data: null,
      error: { code: "23505", message: "duplicate key value violates unique constraint" },
    });
    await pressSend();
    await waitFor(() => expect(openURLSpy).toHaveBeenCalledTimes(2));

    const [first, second] = insertedRows();
    expect(second!.id).toBe(first!.id);
    expect(openURLSpy.mock.calls[1]![0]).toBe(`swimhub://scanner-result/${first!.id}`);
  });

  it("画面を作り直しても (ログインから戻る等) 編集が無ければ同じ handoffId", async () => {
    seedStore();
    const first = await render(<ScannerScreen />);
    await pressSend();
    await waitFor(() => expect(mockInsert).toHaveBeenCalledTimes(1));
    await first.unmount();
    await render(<ScannerScreen />);
    await pressSend();
    await waitFor(() => expect(mockInsert).toHaveBeenCalledTimes(2));
    const [a, b] = insertedRows();
    expect(b!.id).toBe(a!.id);
  });

  it.each([
    ["名前", () => useScanResultStore.getState().updateSwimmerName(1, "別名")],
    ["種目", () => useScanResultStore.getState().updateSwimmerStyle(1, "IM")],
    ["タイム", () => useScanResultStore.getState().updateTime(1, 0, 59.9)],
    ["選手の追加", () => useScanResultStore.getState().addSwimmer()],
    ["選手の削除", () => useScanResultStore.getState().removeSwimmer(2)],
    ["作り直し (setResult)", () => useScanResultStore.getState().setResult(sampleResult())],
  ])("%s を直した後の送信は新しい handoffId", async (_label, edit) => {
    seedStore();
    await render(<ScannerScreen />);
    await pressSend();
    await waitFor(() => expect(openURLSpy).toHaveBeenCalledTimes(1));
    await act(async () => {
      edit();
    });
    await pressSend();
    await waitFor(() => expect(mockInsert).toHaveBeenCalledTimes(2));
    const [a, b] = insertedRows();
    expect(b!.id).toMatch(UUID_RE);
    expect(b!.id).not.toBe(a!.id);
  });
});

// ---------------------------------------------------------------------------
// S4b / §4 54: 送り元アカウントと無料プランの補足
// ---------------------------------------------------------------------------

describe("送り元アカウント・無料プランの補足 (S4b / §4 54)", () => {
  it("送信ボタンの近くに送り元のアカウント (メール) が出る", async () => {
    seedStore();
    await render(<ScannerScreen />);
    expect(screen.getByText(new RegExp(escapeRe(EMAIL)))).toBeTruthy();
    expect(screen.getByText(/scannerHandoff\.sendingAccount/)).toBeTruthy();
  });

  it.each([
    ["free", FREE],
    ["Premium", PREMIUM],
    ["subscription 未取得 (null)", null],
  ])("送り元アカウントは常に出る (%s)", async (_label, subscription) => {
    mockAuth = { ...loggedIn(), subscription };
    seedStore();
    await render(<ScannerScreen />);
    expect(screen.getByText(`scannerHandoff.sendingAccount ${JSON.stringify({ email: EMAIL })}`)).toBeTruthy();
  });

  const planCases: Array<{
    label: string;
    subscription: SubscriptionInfo | null;
    menu: { repCount: number; setCount: number };
    shown: boolean;
  }> = [
    { label: "非 Premium・6×3 = 18 件", subscription: FREE, menu: { repCount: 6, setCount: 3 }, shown: false },
    { label: "非 Premium・19×1 = 19 件", subscription: FREE, menu: { repCount: 19, setCount: 1 }, shown: true },
    { label: "非 Premium・50×20 = 1000 件", subscription: FREE, menu: { repCount: 50, setCount: 20 }, shown: true },
    { label: "subscription 未取得 (null)・7×3 = 21 件", subscription: null, menu: { repCount: 7, setCount: 3 }, shown: true },
    { label: "Premium・19×1 = 19 件", subscription: PREMIUM, menu: { repCount: 19, setCount: 1 }, shown: false },
    { label: "Premium・50×20 = 1000 件", subscription: PREMIUM, menu: { repCount: 50, setCount: 20 }, shown: false },
  ];

  it.each(planCases)("$label → 補足を出す: $shown", async ({ subscription, menu, shown }) => {
    mockAuth = { ...loggedIn(), subscription };
    seedStore(sampleResult(menu));
    await render(<ScannerScreen />);
    // 補足は結果画面に出す。結果画面が出ていない (未実装) ときに「出ない」で素通りしないよう先に確かめる
    expect(screen.getByText("scanner.resultHeader")).toBeTruthy();
    expect(screen.queryByText("scannerHandoff.freePlanLimitNote") !== null).toBe(shown);
  });
});

// ---------------------------------------------------------------------------
// S5 / §4 35: 本体が無いとき
// ---------------------------------------------------------------------------

describe("本体アプリが開けないとき (S5 / §4 35)", () => {
  it("iOS: openURL が失敗したら App Store (id6756808731) を開き、案内を出す", async () => {
    setOS("ios");
    openURLSpy.mockImplementation((url: string) =>
      url.startsWith("swimhub://") ? Promise.reject(new Error("no app")) : Promise.resolve(true),
    );
    seedStore();
    await render(<ScannerScreen />);
    await pressSend();
    await expectMessage("scannerHandoff.appNotInstalledIos");
    pressAlertConfirmIfAny();
    await waitFor(() => expect(openURLSpy).toHaveBeenCalledWith(APP_STORE_URL));
    expect(openURLSpy.mock.calls[0]![0]).toMatch(/^swimhub:\/\/scanner-result\//);
  });

  it("Android: openURL が失敗したら案内文だけ (ストアは開かない)", async () => {
    setOS("android");
    openURLSpy.mockImplementation((url: string) =>
      url.startsWith("swimhub://") ? Promise.reject(new Error("no app")) : Promise.resolve(true),
    );
    seedStore();
    await render(<ScannerScreen />);
    await pressSend();
    await expectMessage("scannerHandoff.appNotInstalledAndroid");
    pressAlertConfirmIfAny();
    await act(async () => {});
    expect(openURLSpy).toHaveBeenCalledTimes(1);
    expect(openURLSpy).not.toHaveBeenCalledWith(APP_STORE_URL);
    expect(openURLSpy.mock.calls.some(([u]) => /play\.google\.com|market:\/\//.test(String(u)))).toBe(false);
  });

  it("canOpenURL は使わない (LSApplicationQueriesSchemes を足さない前提)", async () => {
    const canOpenSpy = jest.spyOn(Linking, "canOpenURL");
    seedStore();
    await render(<ScannerScreen />);
    await pressSend();
    await waitFor(() => expect(openURLSpy).toHaveBeenCalled());
    expect(canOpenSpy).not.toHaveBeenCalled();
    canOpenSpy.mockRestore();
  });

  it("本体が開けなくても insert は済んでいるので、もう一度押すと同じ ID で送り直す", async () => {
    setOS("ios");
    openURLSpy.mockImplementation((url: string) =>
      url.startsWith("swimhub://") ? Promise.reject(new Error("no app")) : Promise.resolve(true),
    );
    seedStore();
    await render(<ScannerScreen />);
    await pressSend();
    await expectMessage("scannerHandoff.appNotInstalledIos");
    mockInsert.mockResolvedValueOnce({ data: null, error: { code: "23505", message: "duplicate" } });
    await pressSend();
    await waitFor(() => expect(mockInsert).toHaveBeenCalledTimes(2));
    const [a, b] = insertedRows();
    expect(b!.id).toBe(a!.id);
  });
});

// ---------------------------------------------------------------------------
// S7 / §4 40: 文言が 5 ロケールに揃う
// ---------------------------------------------------------------------------

describe("i18n (S7 / §4 40)", () => {
  // 型 (TranslationShape) は「5 ロケールが同じ形」しか保証しないので、キーがあることをここで固定する
  const KEYS = [
    "send",
    "sendHint",
    "sendHintWeb",
    "loginRequired",
    "goToLogin",
    "goToSignUp",
    "sendingAccount",
    "freePlanLimitNote",
    "sendFailed",
    "permissionDenied",
    "appNotInstalledIos",
    "appNotInstalledAndroid",
    "continueSend",
    "openInSwimHub",
    "extraTimesDropped",
    "invalidPayload",
  ] as const;

  it.each(["ja", "en", "zh", "ko", "de"] as const)("%s に scannerHandoff の文言が全部ある", (locale) => {
    const ns = (i18nResources[locale].translation as Record<string, unknown>).scannerHandoff as
      | Record<string, unknown>
      | undefined;
    expect(ns).toBeDefined();
    for (const key of KEYS) {
      expect(typeof ns?.[key]).toBe("string");
      expect((ns?.[key] as string).length).toBeGreaterThan(0);
    }
    // 送り元はメールを差し込む
    expect(ns?.sendingAccount as string).toContain("{{email}}");
  });

  it("ja の文言が Contract §3 の要旨どおり", () => {
    const ns = (i18nResources.ja.translation as Record<string, unknown>).scannerHandoff as Record<string, string>;
    expect(ns.send).toBe("SwimHub に送る");
    // §7.1-1・2 で PM が決めた文言
    expect(ns.extraTimesDropped).toBe("表の本数を超えるタイムは送られません");
    expect(ns.invalidPayload).toBe("この解析結果は SwimHub に送れる形になっていません");
    expect(ns.freePlanLimitNote).toContain("18");
    expect(ns.appNotInstalledIos).toContain("App Store");
    expect(ns.appNotInstalledAndroid).toContain("Android");
    // 「読み取り結果」は使わない (Contract §0.2)
    for (const v of Object.values(ns)) expect(v).not.toContain("読み取り結果");
  });
});

// ---------------------------------------------------------------------------
// ホーム (ScannerScreen の画像選択側): ゲスト廃止後のプラン表示・日次上限・解析 (トラック1 成功条件 8)
// ---------------------------------------------------------------------------

describe("ホーム: ログイン済みのプラン表示と解析 (ゲスト廃止・成功条件 8)", () => {
  const mockedGetUserStatus = getUserStatus as jest.Mock;
  const mockedScanTimesheet = scanTimesheet as jest.Mock;

  function userStatus(overrides: Record<string, unknown> = {}) {
    return {
      plan: "free",
      premiumExpiresAt: null,
      todayScanCount: 0,
      dailyLimit: 1,
      maxSwimmers: null,
      canScan: true,
      remainingScans: 1,
      subscriptionStatus: null,
      tokensUsedToday: 0,
      tokensRemaining: 1,
      ...overrides,
    };
  }

  function lastUsageProps() {
    return mockUsageIndicatorProps[mockUsageIndicatorProps.length - 1];
  }

  let actionSheetSpy: jest.SpyInstance;

  beforeEach(() => {
    mockUsageIndicatorProps.length = 0;
    mockedGetUserStatus.mockResolvedValue(userStatus());
    mockedScanTimesheet.mockResolvedValue(sampleResult());
    (ImagePicker.launchImageLibraryAsync as jest.Mock).mockResolvedValue({
      canceled: false,
      assets: [{ uri: "file:///sheet.jpg", base64: "aGVsbG8=", mimeType: "image/jpeg" }],
    });
    // iOS のアクションシートで「ライブラリから選ぶ」(index 2) を押したことにする
    actionSheetSpy = jest
      .spyOn(ActionSheetIOS, "showActionSheetWithOptions")
      .mockImplementation((_opts, cb) => cb(2));
  });
  afterEach(() => {
    actionSheetSpy.mockRestore();
    mockedGetUserStatus.mockResolvedValue(userStatus());
  });

  async function renderHome() {
    await render(<ScannerScreen />);
    await waitFor(() => expect(mockedGetUserStatus).toHaveBeenCalled());
    await waitFor(() => expect(mockUsageIndicatorProps.length).toBeGreaterThan(0));
  }

  it("free: 利用状況 API を引き、UsageIndicator は free・日次上限 1・残り 1", async () => {
    await renderHome();

    expect(lastUsageProps()).toMatchObject({ plan: "free", remaining: 1, dailyLimit: 1 });
    expect(mockUsageIndicatorProps.some((p) => p.plan === "guest")).toBe(false);
  });

  it("free: UsageIndicator のアップグレードは paywall へ (get-started ではない)", async () => {
    await renderHome();

    await act(async () => {
      lastUsageProps()!.onUpsellPress();
    });
    expect(mockPush).toHaveBeenCalledWith("/(app)/paywall");
    expect(mockPush).not.toHaveBeenCalledWith("/(auth)/get-started");
  });

  it("上のバーはアカウントのチップで、ゲストのバー・ログインのチップ・ゲストのヒントは無い", async () => {
    await renderHome();

    expect(screen.getByTestId("home-account-chip")).toBeTruthy();
    expect(screen.queryByTestId("home-login-chip")).toBeNull();
    expect(screen.queryByText("scanner.guestMode")).toBeNull();
    expect(screen.queryByText("scanner.guestLimitHint")).toBeNull();
    expect(screen.queryByText("scanner.registerUnlockHint")).toBeNull();
  });

  it("free で今日の1回を使い切ったら上限の案内を出し、押すと paywall へ", async () => {
    mockedGetUserStatus.mockResolvedValue(
      userStatus({ canScan: false, remainingScans: 0, todayScanCount: 1, tokensRemaining: 0 }),
    );
    await renderHome();

    expect(await screen.findByText("scanner.dailyLimitReached")).toBeTruthy();
    expect(screen.getByText("scanner.dailyLimitUpgradeLink")).toBeTruthy();
    expect(screen.queryByText("scanner.dailyLimitRegisterLink")).toBeNull();
    expect(lastUsageProps()).toMatchObject({ plan: "free", remaining: 0, dailyLimit: 1 });

    await fireEvent.press(screen.getByText("scanner.dailyLimitReached"));
    expect(mockPush).toHaveBeenCalledWith("/(app)/paywall");
    expect(mockPush).not.toHaveBeenCalledWith("/(auth)/get-started");
  });

  it("free で使い切った後に画像を選んでも、解析ボタンは押せず解析しない", async () => {
    mockedGetUserStatus.mockResolvedValue(
      userStatus({ canScan: false, remainingScans: 0, todayScanCount: 1, tokensRemaining: 0 }),
    );
    await renderHome();
    await fireEvent.press(screen.getByText("scanner.selectImage"));
    await screen.findByText("scanner.scan");

    await fireEvent.press(screen.getByText("scanner.scan"));

    expect(mockedScanTimesheet).not.toHaveBeenCalled();
  });

  it("Premium: UsageIndicator は premium・上限なし (無制限) で、上限の案内は出ない", async () => {
    mockAuth = loggedIn(PREMIUM);
    mockedGetUserStatus.mockResolvedValue(
      userStatus({ plan: "premium", subscriptionStatus: "active", canScan: true, dailyLimit: null, remainingScans: null }),
    );
    await renderHome();

    expect(lastUsageProps()).toMatchObject({ plan: "premium", remaining: null, dailyLimit: null });
    expect(screen.queryByText("scanner.dailyLimitReached")).toBeNull();
  });

  it("画像を選んで解析すると、ログイン用の scanTimesheet を1回呼び、結果画面に進む", async () => {
    await renderHome();
    await fireEvent.press(screen.getByText("scanner.selectImage"));
    await fireEvent.press(await screen.findByText("scanner.scan"));

    await waitFor(() => expect(mockedScanTimesheet).toHaveBeenCalledTimes(1));
    expect(mockedScanTimesheet).toHaveBeenCalledWith({ image: "aGVsbG8=", mimeType: "image/jpeg" });
    expect(await screen.findByText("scanner.resultHeader")).toBeTruthy();
    // 結果画面に「登録してもっと使う」(ゲスト向け) は出ない。送信ボタンと送信先は出る
    expect(screen.queryByText("scanner.registerForMore")).toBeNull();
    expect(sendButton()).toBeTruthy();
    expect(screen.getByText(/scannerHandoff\.sendingAccount/)).toBeTruthy();
  });

  it("サーバーが日次上限 (DAILY_LIMIT_EXCEEDED) を返したら上限の文言を出し、画像選択に戻る", async () => {
    const { ApiError } = jest.requireMock("@/lib/api-client") as {
      ApiError: new (message: string, code: string) => Error;
    };
    mockedScanTimesheet.mockRejectedValueOnce(new ApiError("limit", "DAILY_LIMIT_EXCEEDED"));
    await renderHome();
    await fireEvent.press(screen.getByText("scanner.selectImage"));
    await fireEvent.press(await screen.findByText("scanner.scan"));

    await waitFor(() => expect(mockedScanTimesheet).toHaveBeenCalledTimes(1));
    expect(await screen.findByText("scanner.dailyLimitReached")).toBeTruthy();
    expect(screen.queryByText("scanner.resultHeader")).toBeNull();
  });
});
