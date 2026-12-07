/**
 * Sprint Contract v2 (swim-hub docs/specs/scanner-handoff.md) の scanner web 分。
 * ScannerFlow の結果画面の「SwimHub に送る」。
 *
 * 対象: §2 SW1 / SW2 / SW3 / SW4、§4 32〜34・36・53〜55
 *
 * - 文言は t のモックでキーをそのまま出す (キー一覧は報告を参照)
 * - ImageUploader / ResultTable / ExportButtons はスタブ。ResultTable のスタブは onDataChange を
 *   呼ぶボタンを持ち、結果画面での「編集」を表す (中身のテストは ResultTable 側の責務)
 * - ログインが切れたときの退避先は sessionStorage の "scannerHandoffPending" (QA が Phase A で決めた名前)
 * - Web はゲスト利用なし。未ログインでは読み取れないので、ログインを促すのは結果画面にいる間にログインが切れた場合
 * - PM 裁定 (Contract §7.1) を反映: 超過タイムは捨てて送る / 弾いたときの文言 / 失敗時はタブを閉じてリンクなし /
 *   退避は復元時に消し、buildScannerHandoffPayload を通らなければ捨てる / 新規登録もログインと同じ行き先
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ScanTimesheetResponse, SubscriptionInfo } from "@swimhub-scanner/shared";

// ---------------------------------------------------------------------------
// モック
// ---------------------------------------------------------------------------

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts && Object.keys(opts).length > 0 ? `${key} ${JSON.stringify(opts)}` : key,
  }),
}));

const mockRouter = { push: vi.fn(), replace: vi.fn(), back: vi.fn(), refresh: vi.fn() };
let mockLocale = "ja";
vi.mock("next/navigation", () => ({
  useRouter: () => mockRouter,
  useParams: () => ({ locale: mockLocale }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => `/${mockLocale}`,
}));
vi.mock("next/image", () => ({
  // eslint-disable-next-line @next/next/no-img-element, jsx-a11y/alt-text
  default: (props: Record<string, unknown>) => <img {...props} />,
}));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

type MockAuth = {
  user: { id: string; email: string } | null;
  loading: boolean;
  isAuthenticated: boolean;
  subscription: SubscriptionInfo | null;
};
let mockAuth: MockAuth;
vi.mock("@/hooks/useAuth", () => ({
  useAuth: () => mockAuth,
}));

vi.mock("@/components/ui/PullToRefresh", () => ({
  PullToRefresh: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("@/lib/timesheet-print", () => ({ openTimesheetPrintWindow: vi.fn() }));
vi.mock("../ImageUploader", () => ({
  ImageUploader: ({ onImageSelect }: { onImageSelect: (b: string, m: "image/png") => void }) => (
    <button type="button" data-testid="stub-pick-image" onClick={() => onImageSelect("aGVsbG8=", "image/png")}>
      pick
    </button>
  ),
}));
vi.mock("../ResultTable", () => ({
  ResultTable: ({
    data,
    onDataChange,
  }: {
    data: ScanTimesheetResponse;
    onDataChange: (d: ScanTimesheetResponse) => void;
  }) => (
    <div data-testid="result-table-stub">
      <button
        type="button"
        data-testid="stub-edit"
        onClick={() =>
          onDataChange({
            ...data,
            swimmers: data.swimmers
              .filter((s) => s.no !== 2)
              .map((s) =>
                s.no === 1 ? { ...s, name: "  佐藤 一郎  ", style: "Fly", times: [61.234, ...s.times.slice(1)] } : s,
              ),
          })
        }
      >
        edit
      </button>
      <button
        type="button"
        data-testid="stub-same-value"
        onClick={() =>
          // 値を変えずに編集を終えた (名前のセルを開いて閉じただけ、同じタイムを入れ直した) ときと同じく、
          // 中身が同じ新しいオブジェクトで onDataChange が呼ばれる
          onDataChange({
            menu: { ...data.menu },
            swimmers: data.swimmers.map((s) => ({ ...s, times: [...s.times] })),
          })
        }
      >
        same value
      </button>
      <button
        type="button"
        data-testid="stub-remove-all"
        onClick={() => onDataChange({ ...data, swimmers: [] })}
      >
        remove all
      </button>
    </div>
  ),
}));
vi.mock("../ExportButtons", () => ({
  ExportButtons: () => <div data-testid="export-buttons-stub">export</div>,
}));

type InsertResult = { data: null; error: { code: string; message: string } | null };
const { mockInsert, mockFrom } = vi.hoisted(() => {
  const insert = vi.fn<(row: Record<string, unknown>) => Promise<InsertResult>>();
  const from = vi.fn((_table: string) => ({ insert }));
  return { mockInsert: insert, mockFrom: from };
});
vi.mock("@/lib/supabase/client", () => ({
  getSupabaseBrowserClient: () => ({ from: mockFrom }),
  supabase: { from: mockFrom },
}));

import { ScannerFlow } from "../ScannerFlow";

// ---------------------------------------------------------------------------
// フィクスチャ・ヘルパー
// ---------------------------------------------------------------------------

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = "taro@example.com";
const STORAGE_KEY = "scannerHandoffPending";
const importUrl = (locale: string, id: string) => `https://swim-hub.app/${locale}/scanner-import/${id}`;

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

function loggedIn(subscription: SubscriptionInfo | null = FREE): MockAuth {
  return { user: { id: "user-1", email: EMAIL }, loading: false, isAuthenticated: true, subscription };
}
/** ログインしていない (結果画面にいる間にログインが切れた、ログイン画面から戻ったがログインしていない) */
function signedOut(): MockAuth {
  return { user: null, loading: false, isAuthenticated: false, subscription: null };
}

function times(n: number, start = 65): (number | null)[] {
  return Array.from({ length: n }, (_, i) => (i % 7 === 2 ? null : start + i / 10));
}

function sampleResult(menu: Partial<ScanTimesheetResponse["menu"]> = {}): ScanTimesheetResponse {
  const m = { distance: 100, repCount: 6, setCount: 3, circle: 90, description: "100m x 6 x 3", ...menu };
  const len = m.repCount * m.setCount;
  return {
    menu: m,
    swimmers: [
      { no: 1, name: "田中太郎", style: "Fr", times: times(len) },
      { no: 2, name: "鈴木花子", style: "Br", times: times(Math.min(len, 10), 70) },
    ],
  };
}

let scanResponse: ScanTimesheetResponse;
let statusPlan: "free" | "premium";

function installFetch() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/user/status")) {
        return new Response(
          JSON.stringify({
            plan: statusPlan,
            premiumExpiresAt: null,
            todayScanCount: 0,
            dailyLimit: statusPlan === "premium" ? null : 1,
            maxSwimmers: null,
            canScan: true,
            remainingScans: statusPlan === "premium" ? null : 1,
            subscriptionStatus: statusPlan === "premium" ? "active" : null,
            tokensUsedToday: 0,
            tokensRemaining: null,
          }),
          { status: 200 },
        );
      }
      if (url.includes("/api/scan-timesheet")) {
        return new Response(JSON.stringify(scanResponse), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    }),
  );
}

/** 画像を選んで解析し、結果画面まで進める */
async function reachResult(result: ScanTimesheetResponse = sampleResult()) {
  scanResponse = result;
  const view = render(<ScannerFlow />);
  fireEvent.click(screen.getByTestId("stub-pick-image"));
  const scanButton = await screen.findByRole("button", { name: "scanner.scan" });
  await waitFor(() => expect(scanButton).not.toBeDisabled());
  fireEvent.click(scanButton);
  await screen.findByTestId("result-table-stub");
  return view;
}

function sendButton() {
  return screen.getByText("scannerHandoff.send");
}

type FakeWindow = {
  location: { href: string };
  close: ReturnType<typeof vi.fn>;
  closed: boolean;
  opener: unknown;
  document: Document;
};
function fakeWindow(): FakeWindow {
  return {
    location: { href: "about:blank" },
    close: vi.fn(),
    closed: false,
    // 開いたタブは元の画面 (window) を opener に持つ。送信の後には切れていること
    opener: window,
    document: document.implementation.createHTMLDocument(""),
  };
}

let openSpy: ReturnType<typeof vi.fn>;
let win: FakeWindow;

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

const OK: InsertResult = { data: null, error: null };

function insertedRows() {
  return mockInsert.mock.calls.map((c) => c[0]);
}

/** insert が失敗したとき: 開いたタブは閉じて遷移させず、「SwimHub で開く」リンクも出さない (§7.1-4) */
function expectFailedTabClosedWithoutLink() {
  expect(win.close).toHaveBeenCalled();
  expect(win.location.href).not.toMatch(/scanner-import/);
  expect(screen.queryByText(/scannerHandoff\.openInSwimHub/)).toBeNull();
}

/** 画面内のテキストか window.alert / confirm のどちらかで key の文言が出たか */
function messageShown(key: string): boolean {
  const inText = screen.queryAllByText(new RegExp(key.replace(/\./g, "\\."))).length > 0;
  const dialogs = [...alertSpy.mock.calls, ...confirmSpy.mock.calls].flat().map(String);
  return inText || dialogs.some((m) => m.includes(key));
}

let alertSpy: ReturnType<typeof vi.fn>;
let confirmSpy: ReturnType<typeof vi.fn>;

beforeEach(() => {
  mockLocale = "ja";
  mockAuth = loggedIn();
  statusPlan = "free";
  scanResponse = sampleResult();
  sessionStorage.clear();
  installFetch();
  mockInsert.mockResolvedValue(OK);
  win = fakeWindow();
  openSpy = vi.fn(() => win);
  vi.stubGlobal("open", openSpy);
  window.open = openSpy as unknown as typeof window.open;
  // jsdom は alert / confirm を実装していない。confirm は「続ける」を返す
  alertSpy = vi.fn();
  confirmSpy = vi.fn(() => true);
  vi.stubGlobal("alert", alertSpy);
  vi.stubGlobal("confirm", confirmSpy);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

// ---------------------------------------------------------------------------
// SW1: ボタンと補足
// ---------------------------------------------------------------------------

describe("結果画面の「SwimHub に送る」 (SW1 / §4 33)", () => {
  it("結果表のすぐ下・書き出しの上に出る", async () => {
    await reachResult();
    const table = screen.getByTestId("result-table-stub");
    const button = sendButton();
    const exportButtons = screen.getByTestId("export-buttons-stub");
    expect(table.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(button.compareDocumentPosition(exportButtons) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("Web 用の補足 (チームの練習記録に取り込む・自分の記録はアプリから) が出る", async () => {
    await reachResult();
    expect(screen.getByText("scannerHandoff.sendHintWeb")).toBeInTheDocument();
  });

  it("送り元のアカウント (メール) が出る", async () => {
    await reachResult();
    expect(screen.getByText(/scannerHandoff\.sendingAccount/)).toHaveTextContent(EMAIL);
  });

  it("選手が 0 人の解析結果では出ない", async () => {
    await reachResult({ ...sampleResult(), swimmers: [] });
    expect(screen.queryByText("scannerHandoff.send")).toBeNull();
  });

  it("結果画面で全員を削除して 0 人になったら消える", async () => {
    await reachResult();
    expect(sendButton()).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("stub-remove-all"));
    expect(screen.queryByText("scannerHandoff.send")).toBeNull();
  });

  const planCases: Array<{
    label: string;
    plan: "free" | "premium";
    subscription: SubscriptionInfo;
    menu: { repCount: number; setCount: number };
    shown: boolean;
  }> = [
    { label: "非 Premium・6×3 = 18 件", plan: "free", subscription: FREE, menu: { repCount: 6, setCount: 3 }, shown: false },
    { label: "非 Premium・19×1 = 19 件", plan: "free", subscription: FREE, menu: { repCount: 19, setCount: 1 }, shown: true },
    { label: "非 Premium・50×20 = 1000 件", plan: "free", subscription: FREE, menu: { repCount: 50, setCount: 20 }, shown: true },
    { label: "Premium・19×1 = 19 件", plan: "premium", subscription: PREMIUM, menu: { repCount: 19, setCount: 1 }, shown: false },
    { label: "Premium・50×20 = 1000 件", plan: "premium", subscription: PREMIUM, menu: { repCount: 50, setCount: 20 }, shown: false },
  ];
  it.each(planCases)("$label → 無料プランの補足を出す: $shown", async ({ plan, subscription, menu, shown }) => {
    statusPlan = plan;
    mockAuth = loggedIn(subscription);
    await reachResult(sampleResult(menu));
    // 補足は送信ボタンと一緒に出す。ボタンが無い (未実装) まま「出ない」で素通りしないよう先に確かめる
    expect(sendButton()).toBeInTheDocument();
    // plan の取得 (/api/user/status) が終わってから判定する
    await waitFor(() => expect(screen.queryByText("scannerHandoff.freePlanLimitNote") !== null).toBe(shown));
    await act(async () => {});
    expect(screen.queryByText("scannerHandoff.freePlanLimitNote") !== null).toBe(shown);
  });
});

// ---------------------------------------------------------------------------
// SW3: 送信と新しいタブ
// ---------------------------------------------------------------------------

describe("ログイン済みの送信 (SW3 / §4 34・36)", () => {
  it("クリック直後に同期で about:blank の新しいタブを開く (insert より前・await より前)", async () => {
    const pending = deferred<InsertResult>();
    const order: string[] = [];
    openSpy.mockImplementation(() => {
      order.push("open");
      return win;
    });
    mockInsert.mockImplementationOnce(() => {
      order.push("insert");
      return pending.promise;
    });
    await reachResult();
    fireEvent.click(sendButton());
    // ここまで await を挟んでいない = クリックのハンドラの中で同期に開いている
    expect(openSpy).toHaveBeenCalledTimes(1);
    expect(openSpy.mock.calls[0]?.[0]).toBe("about:blank");
    expect(openSpy.mock.calls[0]?.[1]).toBe("_blank");
    // noopener を付けると戻り値が null になり、後から遷移できない
    expect(String(openSpy.mock.calls[0]?.[2] ?? "")).not.toMatch(/noopener/);
    await waitFor(() => expect(mockInsert).toHaveBeenCalledTimes(1));
    expect(order).toEqual(["open", "insert"]);
    await act(async () => pending.resolve(OK));
  });

  it("scanner_handoffs に { id, menu, swimmers } だけを insert し、id は UUID", async () => {
    await reachResult();
    fireEvent.click(sendButton());
    await waitFor(() => expect(mockInsert).toHaveBeenCalledTimes(1));
    expect(mockFrom).toHaveBeenCalledWith("scanner_handoffs");
    expect(mockFrom.mock.calls.every(([t]) => t === "scanner_handoffs")).toBe(true);
    const row = insertedRows()[0]!;
    expect(Object.keys(row).sort()).toEqual(["id", "menu", "swimmers"]);
    expect(row.id).toMatch(UUID_RE);
  });

  it("開いたタブの opener を切る (遷移先から元の画面を操作させない)", async () => {
    await reachResult();
    expect(win.opener).toBe(window);
    fireEvent.click(sendButton());
    await waitFor(() => expect(win.location.href).toMatch(/scanner-import/));
    expect(win.opener).toBeNull();
  });

  it("insert 成功後に新しいタブを https://swim-hub.app/{locale}/scanner-import/{id} へ遷移させる", async () => {
    const pending = deferred<InsertResult>();
    mockInsert.mockReturnValueOnce(pending.promise);
    await reachResult();
    fireEvent.click(sendButton());
    await waitFor(() => expect(mockInsert).toHaveBeenCalledTimes(1));
    // insert が終わるまでは遷移しない
    expect(win.location.href).not.toMatch(/scanner-import/);
    await act(async () => pending.resolve(OK));
    const id = insertedRows()[0]!.id as string;
    await waitFor(() => expect(win.location.href).toBe(importUrl("ja", id)));
    expect(win.close).not.toHaveBeenCalled();
  });

  it("locale は useParams の値を使う (en)", async () => {
    mockLocale = "en";
    await reachResult();
    fireEvent.click(sendButton());
    await waitFor(() => expect(mockInsert).toHaveBeenCalledTimes(1));
    const id = insertedRows()[0]!.id as string;
    await waitFor(() => expect(win.location.href).toBe(importUrl("en", id)));
  });

  it("payload は組み立て (S1) を通る: times が rep×set に揃い、小数第 2 位に丸まる", async () => {
    const result = sampleResult();
    result.swimmers[0]!.times[0] = 65.456;
    await reachResult(result);
    fireEvent.click(sendButton());
    await waitFor(() => expect(mockInsert).toHaveBeenCalledTimes(1));
    const swimmers = insertedRows()[0]!.swimmers as Array<{ times: (number | null)[] }>;
    expect(swimmers.map((s) => s.times.length)).toEqual([18, 18]);
    expect(swimmers[0]!.times[0]).toBe(65.46);
    expect(swimmers[1]!.times.slice(10)).toEqual(Array(8).fill(null));
  });

  it("結果画面で直した名前・種目・タイム・選手の削除が payload に反映される", async () => {
    await reachResult();
    fireEvent.click(screen.getByTestId("stub-edit"));
    fireEvent.click(sendButton());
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

  it("主キー重複 (23505) は成功扱いで遷移する", async () => {
    mockInsert.mockResolvedValueOnce({ data: null, error: { code: "23505", message: "duplicate key value" } });
    await reachResult();
    fireEvent.click(sendButton());
    await waitFor(() => expect(mockInsert).toHaveBeenCalledTimes(1));
    const id = insertedRows()[0]!.id as string;
    await waitFor(() => expect(win.location.href).toBe(importUrl("ja", id)));
    expect(screen.queryByText("scannerHandoff.sendFailed")).toBeNull();
  });

  it("通信エラーは開いたタブを閉じ、元の画面に「送信できませんでした…」を出す。リンクは出さない (§7.1-4)", async () => {
    mockInsert.mockResolvedValueOnce({ data: null, error: { code: "", message: "TypeError: Failed to fetch" } });
    await reachResult();
    fireEvent.click(sendButton());
    expect(await screen.findByText(/scannerHandoff\.sendFailed/)).toBeInTheDocument();
    expectFailedTabClosedWithoutLink();
  });

  it("insert が reject しても落ちずに「送信できませんでした…」", async () => {
    mockInsert.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await reachResult();
    fireEvent.click(sendButton());
    expect(await screen.findByText(/scannerHandoff\.sendFailed/)).toBeInTheDocument();
    expectFailedTabClosedWithoutLink();
  });

  it("権限エラー (42501) は「このアカウントでは送れません」", async () => {
    mockInsert.mockResolvedValueOnce({
      data: null,
      error: { code: "42501", message: "new row violates row-level security policy" },
    });
    await reachResult();
    fireEvent.click(sendButton());
    expect(await screen.findByText(/scannerHandoff\.permissionDenied/)).toBeInTheDocument();
    expectFailedTabClosedWithoutLink();
  });

  it("ポップアップがブロックされた (window.open が null) ときも insert し、「SwimHub で開く」リンクを出す", async () => {
    openSpy.mockImplementation(() => null);
    await reachResult();
    fireEvent.click(sendButton());
    await waitFor(() => expect(mockInsert).toHaveBeenCalledTimes(1));
    const id = insertedRows()[0]!.id as string;
    const link = (await screen.findByText(/scannerHandoff\.openInSwimHub/)).closest("a");
    expect(link).not.toBeNull();
    expect(link).toHaveAttribute("href", importUrl("ja", id));
    expect(link).toHaveAttribute("target", "_blank");
  });

  it("ポップアップがブロックされ、insert も失敗したときはエラーだけ出し、リンクは出さない (§7.1-4)", async () => {
    openSpy.mockImplementation(() => null);
    mockInsert.mockResolvedValueOnce({ data: null, error: { code: "", message: "Failed to fetch" } });
    await reachResult();
    fireEvent.click(sendButton());
    expect(await screen.findByText(/scannerHandoff\.sendFailed/)).toBeInTheDocument();
    expect(screen.queryByText(/scannerHandoff\.openInSwimHub/)).toBeNull();
  });

  it("送信中の二重クリックは insert 1 回・タブ 1 つだけ", async () => {
    const pending = deferred<InsertResult>();
    mockInsert.mockReturnValueOnce(pending.promise);
    await reachResult();
    fireEvent.click(sendButton());
    fireEvent.click(sendButton());
    fireEvent.click(sendButton());
    await waitFor(() => expect(mockInsert).toHaveBeenCalled());
    expect(mockInsert).toHaveBeenCalledTimes(1);
    expect(openSpy).toHaveBeenCalledTimes(1);
    await act(async () => pending.resolve(OK));
    expect(mockInsert).toHaveBeenCalledTimes(1);
  });

  it("失敗の後はもう一度押せる", async () => {
    mockInsert.mockResolvedValueOnce({ data: null, error: { code: "", message: "Failed to fetch" } });
    await reachResult();
    fireEvent.click(sendButton());
    await screen.findByText(/scannerHandoff\.sendFailed/);
    fireEvent.click(sendButton());
    await waitFor(() => expect(mockInsert).toHaveBeenCalledTimes(2));
  });

  it("rep×set を超えたタイムは捨てて送り、捨てた値があれば「表の本数を超えるタイムは送られません」を出す (§7.1-1)", async () => {
    const result = sampleResult();
    result.swimmers[0]!.times = [...times(18), 70.5];
    await reachResult(result);
    fireEvent.click(sendButton());
    await waitFor(() => expect(mockInsert).toHaveBeenCalledTimes(1));
    const swimmers = insertedRows()[0]!.swimmers as Array<{ times: (number | null)[] }>;
    expect(swimmers[0]!.times).toHaveLength(18);
    expect(swimmers[0]!.times).not.toContain(70.5);
    await waitFor(() => expect(messageShown("scannerHandoff.extraTimesDropped")).toBe(true));
    const id = insertedRows()[0]!.id as string;
    await waitFor(() => expect(win.location.href).toBe(importUrl("ja", id)));
  });

  it("超えた分が全部 null なら案内を出さずにそのまま送る", async () => {
    const result = sampleResult();
    result.swimmers[0]!.times = [...times(18), null, null];
    await reachResult(result);
    fireEvent.click(sendButton());
    await waitFor(() => expect(mockInsert).toHaveBeenCalledTimes(1));
    await act(async () => {});
    expect(messageShown("scannerHandoff.extraTimesDropped")).toBe(false);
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
  ])("組み立てで弾かれる結果 (%s) は insert せず「この解析結果は SwimHub に送れる形になっていません」 (§7.1-2)", async (_label, make) => {
    await reachResult(make());
    fireEvent.click(sendButton());
    expect(await screen.findByText(/scannerHandoff\.invalidPayload/)).toBeInTheDocument();
    expect(mockInsert).not.toHaveBeenCalled();
    // タブを開いていたら閉じる (開かないのが望ましい)
    if (openSpy.mock.calls.length > 0) expect(win.close).toHaveBeenCalled();
    expect(win.location.href).not.toMatch(/scanner-import/);
    expect(screen.queryByText(/scannerHandoff\.openInSwimHub/)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// §4 53: 同じ handoffId での再送と編集後の新しい ID
// ---------------------------------------------------------------------------

describe("再送 (§4 53)", () => {
  it("編集が無い間の再送は同じ handoffId (2 回目の 23505 は成功扱い)", async () => {
    await reachResult();
    fireEvent.click(sendButton());
    await waitFor(() => expect(mockInsert).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(win.location.href).toMatch(/scanner-import/));

    const win2 = fakeWindow();
    openSpy.mockImplementation(() => win2);
    mockInsert.mockResolvedValueOnce({ data: null, error: { code: "23505", message: "duplicate" } });
    fireEvent.click(sendButton());
    await waitFor(() => expect(mockInsert).toHaveBeenCalledTimes(2));
    const [a, b] = insertedRows();
    expect(b!.id).toBe(a!.id);
    await waitFor(() => expect(win2.location.href).toBe(importUrl("ja", a!.id as string)));
  });

  it("値を変えずに編集を終えただけなら、再送は同じ handoffId (§7.1 R1)", async () => {
    await reachResult();
    fireEvent.click(sendButton());
    await waitFor(() => expect(mockInsert).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(win.location.href).toMatch(/scanner-import/));

    fireEvent.click(screen.getByTestId("stub-same-value"));
    fireEvent.click(screen.getByTestId("stub-same-value"));

    const win2 = fakeWindow();
    openSpy.mockImplementation(() => win2);
    mockInsert.mockResolvedValueOnce({ data: null, error: { code: "23505", message: "duplicate" } });
    fireEvent.click(sendButton());
    await waitFor(() => expect(mockInsert).toHaveBeenCalledTimes(2));
    const [a, b] = insertedRows();
    expect(b!.id).toBe(a!.id);
    await waitFor(() => expect(win2.location.href).toBe(importUrl("ja", a!.id as string)));
  });

  it("結果画面で編集した後の送信は新しい handoffId", async () => {
    await reachResult();
    fireEvent.click(sendButton());
    await waitFor(() => expect(mockInsert).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(win.location.href).toMatch(/scanner-import/));
    fireEvent.click(screen.getByTestId("stub-edit"));
    fireEvent.click(sendButton());
    await waitFor(() => expect(mockInsert).toHaveBeenCalledTimes(2));
    const [a, b] = insertedRows();
    expect(b!.id).toMatch(UUID_RE);
    expect(b!.id).not.toBe(a!.id);
  });

  it("読み取りをやり直した (新しく読み取る) 結果は新しい handoffId", async () => {
    await reachResult();
    fireEvent.click(sendButton());
    await waitFor(() => expect(mockInsert).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByText("scanner.newScan"));
    fireEvent.click(screen.getByTestId("stub-pick-image"));
    const scanButton = await screen.findByRole("button", { name: "scanner.scan" });
    await waitFor(() => expect(scanButton).not.toBeDisabled());
    fireEvent.click(scanButton);
    await screen.findByTestId("result-table-stub");
    fireEvent.click(sendButton());
    await waitFor(() => expect(mockInsert).toHaveBeenCalledTimes(2));
    const [a, b] = insertedRows();
    expect(b!.id).not.toBe(a!.id);
  });
});

// ---------------------------------------------------------------------------
// SW2 / §4 55: ログインが切れたときの退避とログイン後の復元
// ---------------------------------------------------------------------------

/**
 * リンクをクリックする。jsdom は画面遷移を実装していないので、React のハンドラが動いた後に
 * 既定動作 (遷移) だけを止める (止めないと "Not implemented: navigation" が出る)
 */
function clickWithoutNavigation(el: HTMLElement) {
  const block = (e: Event) => e.preventDefault();
  window.addEventListener("click", block);
  try {
    fireEvent.click(el);
  } finally {
    window.removeEventListener("click", block);
  }
}

/** ログインへの導線の行き先 (a の href か router.push / replace の引数) */
function navigationTargetOf(el: HTMLElement): string | null {
  const anchor = el.closest("a");
  if (anchor?.getAttribute("href")) return anchor.getAttribute("href");
  const calls = [...mockRouter.push.mock.calls, ...mockRouter.replace.mock.calls];
  const last = calls[calls.length - 1];
  return last ? String(last[0]) : null;
}

describe("結果画面にいる間にログインが切れた (SW2 / §4 33・55)", () => {
  /** ログインして結果画面まで進めた後、ログインが切れた状態にする */
  async function reachResultThenSignOut(result: ScanTimesheetResponse = sampleResult()) {
    const { rerender } = await reachResult(result);
    mockAuth = signedOut();
    rerender(<ScannerFlow />);
    await screen.findByTestId("result-table-stub");
  }

  it("押すとログインを促し、送信もタブを開くこともしない", async () => {
    await reachResultThenSignOut();
    fireEvent.click(sendButton());
    expect(await screen.findByText("scannerHandoff.loginRequired")).toBeInTheDocument();
    expect(mockInsert).not.toHaveBeenCalled();
    expect(openSpy).not.toHaveBeenCalled();
  });

  it("ログインへ行く前に { menu, swimmers, handoffId } を sessionStorage に退避する", async () => {
    const result = sampleResult();
    await reachResultThenSignOut(result);
    fireEvent.click(screen.getByTestId("stub-edit"));
    fireEvent.click(sendButton());
    const login = await screen.findByText("scannerHandoff.goToLogin");
    clickWithoutNavigation(login);
    const raw = sessionStorage.getItem(STORAGE_KEY);
    expect(raw).not.toBeNull();
    const saved = JSON.parse(raw!) as { menu: unknown; swimmers: Array<{ name: string }>; handoffId: string };
    expect(saved.menu).toEqual(result.menu);
    // 結果画面で直した後の値を退避する
    expect(saved.swimmers.map((s) => s.name.trim())).toEqual(["佐藤 一郎"]);
    expect(saved.handoffId).toMatch(UUID_RE);
  });

  it("新規登録もログインと同じ行き先 (/{locale}/login?redirect_to=/{locale}) で、行く前に退避する (§7.1-6)", async () => {
    await reachResultThenSignOut();
    fireEvent.click(sendButton());
    const signUp = await screen.findByText("scannerHandoff.goToSignUp");
    clickWithoutNavigation(signUp);
    const target = navigationTargetOf(signUp);
    expect(target).not.toBeNull();
    const url = new URL(target!, "https://scanner.example");
    expect(url.origin).toBe("https://scanner.example");
    expect(url.pathname).toBe("/ja/login");
    expect(url.searchParams.get("redirect_to")).toBe("/ja");
    expect(sessionStorage.getItem(STORAGE_KEY)).not.toBeNull();
  });

  it("ログインの行き先は /{locale}/login?redirect_to=/{locale} (結果画面に戻る)", async () => {
    await reachResultThenSignOut();
    fireEvent.click(sendButton());
    const login = await screen.findByText("scannerHandoff.goToLogin");
    clickWithoutNavigation(login);
    const target = navigationTargetOf(login);
    expect(target).not.toBeNull();
    const url = new URL(target!, "https://scanner.example");
    expect(url.origin).toBe("https://scanner.example");
    expect(url.pathname).toBe("/ja/login");
    expect(url.searchParams.get("redirect_to")).toBe("/ja");
  });
});

describe("ログイン後の復元と「送信を続ける」 (SW2 / §4 33・55)", () => {
  function saveForLater(result: ScanTimesheetResponse, handoffId: string) {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ ...result, handoffId }));
  }
  const SAVED_ID = "11111111-2222-4333-8444-555555555555";

  it("sessionStorage に退避があれば結果画面に戻り「送信を続ける」が出る。自動では送らない", async () => {
    saveForLater(sampleResult(), SAVED_ID);
    render(<ScannerFlow />);
    expect(await screen.findByTestId("result-table-stub")).toBeInTheDocument();
    expect(await screen.findByText("scannerHandoff.continueSend")).toBeInTheDocument();
    await act(async () => {});
    expect(mockInsert).not.toHaveBeenCalled();
    expect(openSpy).not.toHaveBeenCalled();
  });

  it("復元したら退避はすぐ消す (送る前でも。1 回限り。§7.1-5)", async () => {
    saveForLater(sampleResult(), SAVED_ID);
    render(<ScannerFlow />);
    await screen.findByText("scannerHandoff.continueSend");
    expect(sessionStorage.getItem(STORAGE_KEY)).toBeNull();
    expect(mockInsert).not.toHaveBeenCalled();
  });

  it.each([
    ["範囲外の距離 (99999m)", () => sampleResult({ distance: 99999 })],
    [
      "不正な種目",
      () => {
        const r = sampleResult();
        r.swimmers[0]!.style = "XX" as ScanTimesheetResponse["swimmers"][number]["style"];
        return r;
      },
    ],
    // 以下は validateScanResult は通すが組み立て (§1.2 の境界) では弾くもの。
    // 復元の検証に buildScannerHandoffPayload を使っていることを確かめる
    [
      "no が範囲外 (1001)",
      () => {
        const r = sampleResult();
        r.swimmers[1]!.no = 1001;
        return r;
      },
    ],
    [
      "no の重複",
      () => {
        const r = sampleResult();
        r.swimmers[1]!.no = 1;
        return r;
      },
    ],
    [
      "タイム 0",
      () => {
        const r = sampleResult();
        r.swimmers[0]!.times[0] = 0;
        return r;
      },
    ],
  ])("組み立てを通らない退避データ (%s) は捨てて、通常の画面を出す (§7.1-5)", async (_label, make) => {
    saveForLater(make(), SAVED_ID);
    render(<ScannerFlow />);
    expect(await screen.findByText("scanner.step1Title")).toBeInTheDocument();
    expect(screen.queryByTestId("result-table-stub")).toBeNull();
    expect(screen.queryByText("scannerHandoff.continueSend")).toBeNull();
    expect(sessionStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it("「送信を続ける」を押すと、同期でタブを開き、退避した handoffId で insert して遷移する", async () => {
    const result = sampleResult();
    saveForLater(result, SAVED_ID);
    render(<ScannerFlow />);
    fireEvent.click(await screen.findByText("scannerHandoff.continueSend"));
    expect(openSpy).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(mockInsert).toHaveBeenCalledTimes(1));
    const row = insertedRows()[0]!;
    expect(row.id).toBe(SAVED_ID);
    expect((row.menu as { distance: number }).distance).toBe(result.menu.distance);
    await waitFor(() => expect(win.location.href).toBe(importUrl("ja", SAVED_ID)));
  });

  it("壊れた退避データ (JSON でない) は無視して、落ちずに通常の画面を出す", async () => {
    sessionStorage.setItem(STORAGE_KEY, "{not json");
    render(<ScannerFlow />);
    expect(await screen.findByText("scanner.step1Title")).toBeInTheDocument();
    expect(screen.queryByTestId("result-table-stub")).toBeNull();
    expect(sessionStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it("ログインしていない (user が null) 状態で復元して「送信を続ける」を押すと、insert せずログインを促し、ログインへ行く前に退避し直す (Phase B 指摘 #1)", async () => {
    // 再現: ログインが切れて退避 → ログイン画面からログインせずに /ja を読み直す
    mockAuth = signedOut();
    const result = sampleResult();
    saveForLater(result, SAVED_ID);
    render(<ScannerFlow />);
    fireEvent.click(await screen.findByText("scannerHandoff.continueSend"));

    // ログインを促し、送らない (anon で insert すると 42501 で「このアカウントでは送れません」になっていた)
    expect(await screen.findByText("scannerHandoff.loginRequired")).toBeInTheDocument();
    await act(async () => {});
    expect(mockInsert).not.toHaveBeenCalled();
    expect(openSpy).not.toHaveBeenCalled();
    expect(screen.queryByText(/scannerHandoff\.permissionDenied/)).toBeNull();
    expect(screen.queryByText(/scannerHandoff\.sendFailed/)).toBeNull();

    // ログインへ行く前に退避し直す (復元時に消えているので、ここで入れ直さないと結果が失われる)
    const login = await screen.findByText("scannerHandoff.goToLogin");
    clickWithoutNavigation(login);
    const target = navigationTargetOf(login);
    expect(target).not.toBeNull();
    const url = new URL(target!, "https://scanner.example");
    expect(url.pathname).toBe("/ja/login");
    expect(url.searchParams.get("redirect_to")).toBe("/ja");
    const raw = sessionStorage.getItem(STORAGE_KEY);
    expect(raw).not.toBeNull();
    const saved = JSON.parse(raw!) as { menu: unknown; swimmers: unknown[]; handoffId: string };
    expect(saved.menu).toEqual(result.menu);
    expect(saved.swimmers).toHaveLength(result.swimmers.length);
    // 編集していないので同じ handoffId のまま
    expect(saved.handoffId).toBe(SAVED_ID);
  });

  it("退避が無ければ従来どおりアップロードから始まる", async () => {
    render(<ScannerFlow />);
    expect(await screen.findByText("scanner.step1Title")).toBeInTheDocument();
    expect(screen.queryByText("scannerHandoff.continueSend")).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Web はゲスト利用なし
// ---------------------------------------------------------------------------

describe("未ログイン (Web はゲスト利用なし)", () => {
  it("アップロード欄と読み取りボタンを出さず、ログインへ案内する。読み取りの API は呼ばない", async () => {
    mockAuth = signedOut();
    render(<ScannerFlow />);
    const login = await screen.findByText("common.login");
    expect(screen.getByText("scanner.loginToScan")).toBeInTheDocument();
    expect(login.closest("a")?.getAttribute("href")).toBe("/ja/login");
    expect(screen.queryByTestId("stub-pick-image")).toBeNull();
    expect(screen.queryByRole("button", { name: "scanner.scan" })).toBeNull();
    const calls = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.map((c) => String(c[0]));
    expect(calls.some((u) => u.includes("/api/scan-timesheet"))).toBe(false);
  });
});
