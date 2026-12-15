// QA: /api/scan-timesheet の検証。
//
// 対象:
//   - F3 (2026-12 セキュリティ修正, SPRINT-CONTRACT.md F3・裁定 D2): ゲスト経路 (未認証で
//     X-Guest-Mode: true を付けると IP の上限だけで Gemini を呼べる経路) を撤去する。
//       F3-1 未認証は X-Guest-Mode の有無・大小文字に関わらず 401。Gemini もゲスト用 RPC
//            (reserve_guest_scan / release_guest_scan) も呼ばない。ヘッダー (値 "true") 付きの
//            ときだけ { code: "IMAGE_ERROR", error: "ゲスト利用は終了しました。…" } を返す
//            (旧版 mobile は IMAGE_ERROR のときだけ message を表示するため)
//       F3-2 認証済みなら X-Guest-Mode: true が付いていてもアカウントの日次枠で処理する
//   - C-2 (既存): 「ゲストか否か」をヘッダーではなく「認証が実際に成立したか」で決める
//   - C-4 (既存): 無料枠の原子的予約 (reserveUserScan) → Gemini → 失敗時解放 (releaseUserScan)
//
// ゲスト用 RPC は撤去前の lib/rate-limit.ts が createAdminClient().rpc("reserve_guest_scan") で
// 呼んでいた。lib/rate-limit.ts をモックせず、admin クライアントの rpc を記録して
// 「どの経路からも呼ばれない」ことを見る (モジュールが消えても、残っていても同じ観点で判定できる)。
//
// トートロジー回避: route.ts のロジックを再実装せず実ハンドラ (POST) を import し、
// 依存 (verifyAuth / usage.ts / gemini client / admin クライアント) のみを vi.mock で差し替える。
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

vi.mock("server-only", () => ({}));

const verifyAuth = vi.fn();
const ensureUserDocument = vi.fn();
vi.mock("@/lib/api-helpers", () => ({
  verifyAuth: (...args: unknown[]) => verifyAuth(...args),
  ensureUserDocument: (...args: unknown[]) => ensureUserDocument(...args),
}));

const reserveUserScan = vi.fn();
const releaseUserScan = vi.fn();
const logTokenConsumption = vi.fn();
vi.mock("@/lib/supabase/usage", () => ({
  reserveUserScan: (...args: unknown[]) => reserveUserScan(...args),
  releaseUserScan: (...args: unknown[]) => releaseUserScan(...args),
  logTokenConsumption: (...args: unknown[]) => logTokenConsumption(...args),
}));

const scanTimesheetWithGemini = vi.fn();
vi.mock("@/lib/gemini/client", () => ({
  scanTimesheetWithGemini: (...args: unknown[]) => scanTimesheetWithGemini(...args),
}));

// admin クライアントの rpc を記録する。ゲスト用 RPC の呼び出しはここに残る
const adminRpc = vi.fn();
vi.mock("@/lib/supabase/server", () => ({
  createAdminClient: vi.fn(() => ({
    rpc: (...args: unknown[]) => {
      adminRpc(...args);
      const result = { data: { allowed: true, remaining: 0 }, error: null };
      return { single: () => Promise.resolve(result), then: (r: (v: unknown) => unknown) => r(result) };
    },
  })),
}));

import { POST } from "@/app/api/scan-timesheet/route";

const ORIGIN = "http://localhost:3000";

const VALID_SCAN_RESULT = {
  menu: { distance: 50, repCount: 1, setCount: 1 },
  swimmers: [{ no: 1, name: "", style: "Fr", times: [30.0] }],
};

const GUEST_ENDED_MESSAGE = "ゲスト利用は終了しました。アプリを更新してログインしてください";

function makeRequest(headers: Record<string, string>): NextRequest {
  return new NextRequest(`${ORIGIN}/api/scan-timesheet`, {
    method: "POST",
    headers,
    body: JSON.stringify({ image: "aGVsbG8=", mimeType: "image/jpeg" }),
  });
}

const AUTH_UID = "authed-user-001";

const UNAUTHENTICATED_RESULT = () => ({
  error: new Response(JSON.stringify({ error: "認証が必要です", code: "UNAUTHORIZED" }), {
    status: 401,
  }),
});

function mockAuthenticatedSession(): void {
  const fakeSupabase = {
    from: vi.fn().mockReturnValue({
      insert: vi.fn().mockResolvedValue({ data: null, error: null }),
    }),
  };
  verifyAuth.mockResolvedValue({
    result: {
      auth: { uid: AUTH_UID, email: "authed@example.test" },
      supabase: fakeSupabase,
      setCookiesOnResponse: () => {},
    },
  });
}

/** ゲスト用 RPC (reserve_guest_scan / release_guest_scan) の呼び出し */
function guestRpcCalls(): unknown[][] {
  return adminRpc.mock.calls.filter(([name]) => /guest/i.test(String(name)));
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://test.supabase.co";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "test-anon-key";

  // デフォルトは「認証が実際に成立している (Cookie/Bearer いずれか有効)」状態。
  // 未認証を表すテストだけ、明示的に UNAUTHENTICATED_RESULT で上書きする。
  mockAuthenticatedSession();
  ensureUserDocument.mockResolvedValue({
    plan: "free",
    premiumExpiresAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  reserveUserScan.mockResolvedValue({ allowed: true, isPremium: false, tokensUsed: 1 });
  releaseUserScan.mockResolvedValue(undefined);
  logTokenConsumption.mockResolvedValue(undefined);
  scanTimesheetWithGemini.mockResolvedValue(JSON.stringify(VALID_SCAN_RESULT));
});

describe("POST /api/scan-timesheet — F3-1: 未認証は X-Guest-Mode に関わらず 401 (ゲスト経路の撤去)", () => {
  it.each([
    ["X-Guest-Mode", "true"],
    ["x-guest-mode", "true"],
    ["X-GUEST-MODE", "true"],
  ])("未認証 + %s: %s → 401 { code: IMAGE_ERROR, error: ゲスト利用は終了… }。Gemini もゲスト用 RPC も呼ばない", async (name, value) => {
    verifyAuth.mockResolvedValue(UNAUTHENTICATED_RESULT());

    const res = await POST(makeRequest({ "Content-Type": "application/json", [name]: value }));

    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ code: "IMAGE_ERROR", error: GUEST_ENDED_MESSAGE });
    expect(scanTimesheetWithGemini).not.toHaveBeenCalled();
    expect(guestRpcCalls()).toEqual([]);
    expect(reserveUserScan).not.toHaveBeenCalled();
  });

  it("未認証 + 無効な Bearer + X-Guest-Mode: true (旧版 mobile のトークン切れ) も 401 IMAGE_ERROR で、Gemini を呼ばない", async () => {
    verifyAuth.mockResolvedValue(UNAUTHENTICATED_RESULT());

    const res = await POST(
      makeRequest({
        "Content-Type": "application/json",
        Authorization: "Bearer expired-or-tampered-token",
        "X-Guest-Mode": "true",
      }),
    );

    expect(res.status).toBe(401);
    expect((await res.json()).code).toBe("IMAGE_ERROR");
    expect(scanTimesheetWithGemini).not.toHaveBeenCalled();
    expect(guestRpcCalls()).toEqual([]);
  });

  it("未認証 + ヘッダー無し → 401 UNAUTHORIZED (従来どおり)。Gemini もゲスト用 RPC も呼ばない", async () => {
    verifyAuth.mockResolvedValue(UNAUTHENTICATED_RESULT());

    const res = await POST(makeRequest({ "Content-Type": "application/json" }));

    expect(res.status).toBe(401);
    expect((await res.json()).code).toBe("UNAUTHORIZED");
    expect(scanTimesheetWithGemini).not.toHaveBeenCalled();
    expect(guestRpcCalls()).toEqual([]);
    expect(reserveUserScan).not.toHaveBeenCalled();
  });

  it("未認証 + X-Guest-Mode: false → 401 UNAUTHORIZED (IMAGE_ERROR は値が true のときだけ)", async () => {
    verifyAuth.mockResolvedValue(UNAUTHENTICATED_RESULT());

    const res = await POST(makeRequest({ "Content-Type": "application/json", "X-Guest-Mode": "false" }));

    expect(res.status).toBe(401);
    expect((await res.json()).code).toBe("UNAUTHORIZED");
    expect(scanTimesheetWithGemini).not.toHaveBeenCalled();
    expect(guestRpcCalls()).toEqual([]);
  });

  it.each(["TRUE", "True", "1", ""])(
    "未認証 + X-Guest-Mode: %j も 401 で、Gemini もゲスト用 RPC も呼ばない (code は契約で未確定のため見ない)",
    async (value) => {
      verifyAuth.mockResolvedValue(UNAUTHENTICATED_RESULT());

      const res = await POST(makeRequest({ "Content-Type": "application/json", "X-Guest-Mode": value }));

      expect(res.status).toBe(401);
      expect(scanTimesheetWithGemini).not.toHaveBeenCalled();
      expect(guestRpcCalls()).toEqual([]);
    },
  );

  it("未認証 + X-Guest-Mode: true で本文が壊れていても 401 (本文の検証より先に止める)", async () => {
    verifyAuth.mockResolvedValue(UNAUTHENTICATED_RESULT());

    const res = await POST(
      new NextRequest(`${ORIGIN}/api/scan-timesheet`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Guest-Mode": "true" },
        body: "{not json",
      }),
    );

    expect(res.status).toBe(401);
    expect(guestRpcCalls()).toEqual([]);
  });

  // 保護者 (F7) は「未認証」ではない。verifyAuth が返した 403 / 503 は X-Guest-Mode があってもそのまま返す
  it.each([
    [403, "GUARDIAN_NOT_ALLOWED"],
    [503, "API_ERROR"],
  ])("verifyAuth が %i (%s) を返したときは、X-Guest-Mode: true でもそのレスポンスを返す (401 IMAGE_ERROR にすり替えない)", async (status, code) => {
    verifyAuth.mockResolvedValue({
      error: new Response(JSON.stringify({ error: "x", code }), { status }),
    });

    const res = await POST(makeRequest({ "Content-Type": "application/json", "X-Guest-Mode": "true" }));

    expect(res.status).toBe(status);
    expect((await res.json()).code).toBe(code);
    expect(scanTimesheetWithGemini).not.toHaveBeenCalled();
    expect(guestRpcCalls()).toEqual([]);
  });
});

describe("POST /api/scan-timesheet — F3-2 / C-2: 認証済みは X-Guest-Mode があってもアカウントの日次枠で処理する", () => {
  it("C-2 中核: 有効なセッション Cookie を持つユーザー (Authorization ヘッダーは無い) が X-Guest-Mode: true を送っても、reserveUserScan(uid) を通り 200。ゲスト用 RPC は呼ばない", async () => {
    const res = await POST(
      makeRequest({
        "Content-Type": "application/json",
        "X-Guest-Mode": "true",
      }),
    );

    expect(res.status).toBe(200);
    expect(reserveUserScan).toHaveBeenCalledTimes(1);
    expect(reserveUserScan).toHaveBeenCalledWith(AUTH_UID);
    expect(guestRpcCalls()).toEqual([]);
  });

  it("有効な Bearer で認証が成立したユーザーが X-Guest-Mode: true を送っても、アカウントの日次枠を使う", async () => {
    const res = await POST(
      makeRequest({
        "Content-Type": "application/json",
        Authorization: "Bearer valid-jwt-for-authed-user",
        "X-Guest-Mode": "true",
      }),
    );

    expect(res.status).toBe(200);
    expect(reserveUserScan).toHaveBeenCalledWith(AUTH_UID);
    expect(guestRpcCalls()).toEqual([]);
  });

  it("認証済み + X-Guest-Mode: true で日次枠を使い切っていたら 429 (ゲスト扱いで抜けられない)", async () => {
    reserveUserScan.mockResolvedValue({ allowed: false, isPremium: false, tokensUsed: 1 });

    const res = await POST(makeRequest({ "Content-Type": "application/json", "X-Guest-Mode": "true" }));

    expect(res.status).toBe(429);
    expect(scanTimesheetWithGemini).not.toHaveBeenCalled();
    expect(guestRpcCalls()).toEqual([]);
  });

  it("回帰: X-Guest-Mode ヘッダーが無く、Cookie 認証が成立している通常リクエストは、これまで通り認証済み経路を通る", async () => {
    const res = await POST(makeRequest({ "Content-Type": "application/json" }));

    expect(res.status).toBe(200);
    expect(reserveUserScan).toHaveBeenCalledWith(AUTH_UID);
  });
});

describe("POST /api/scan-timesheet — C-4: 認証済みユーザーの原子的予約→解放", () => {
  it("予約が拒否された場合 (無料枠使い切り) は 429 を返し、Gemini を一切呼ばない", async () => {
    reserveUserScan.mockResolvedValue({ allowed: false, isPremium: false, tokensUsed: 1 });

    const res = await POST(makeRequest({ "Content-Type": "application/json" }));

    expect(res.status).toBe(429);
    expect(scanTimesheetWithGemini).not.toHaveBeenCalled();
    expect(releaseUserScan).not.toHaveBeenCalled();
  });

  it("予約成功後に Gemini がエラーを返す (2回とも失敗) 場合、releaseUserScan がちょうど1回呼ばれる", async () => {
    scanTimesheetWithGemini.mockRejectedValue(new Error("gemini down"));

    const res = await POST(makeRequest({ "Content-Type": "application/json" }));

    expect(res.status).toBe(500);
    expect(releaseUserScan).toHaveBeenCalledTimes(1);
    expect(releaseUserScan).toHaveBeenCalledWith(AUTH_UID);
  });

  it("予約成功後にスキャンが成功した場合、releaseUserScan は呼ばれない", async () => {
    const res = await POST(makeRequest({ "Content-Type": "application/json" }));

    expect(res.status).toBe(200);
    expect(releaseUserScan).not.toHaveBeenCalled();
  });

  it("Premium ユーザー (isPremium=true) はスキャン成功時に監査ログ (logTokenConsumption) を記録しない", async () => {
    reserveUserScan.mockResolvedValue({ allowed: true, isPremium: true, tokensUsed: 5 });

    const res = await POST(makeRequest({ "Content-Type": "application/json" }));

    expect(res.status).toBe(200);
    expect(logTokenConsumption).not.toHaveBeenCalled();
  });

  it("Free ユーザーはスキャン成功時に監査ログ (logTokenConsumption) を記録する", async () => {
    const res = await POST(makeRequest({ "Content-Type": "application/json" }));

    expect(res.status).toBe(200);
    expect(logTokenConsumption).toHaveBeenCalledWith(expect.anything(), AUTH_UID, "scanner_scan");
  });

  it("監査ログ (logTokenConsumption) の insert が失敗しても、ユーザーには 200 が返る (Gemini 費用を払った結果を握りつぶさない)", async () => {
    logTokenConsumption.mockRejectedValue(new Error("insert failed"));

    const res = await POST(makeRequest({ "Content-Type": "application/json" }));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body).toEqual(VALID_SCAN_RESULT);
    // 予約自体は成功しているため、失敗した監査ログのために解放してはならない
    expect(releaseUserScan).not.toHaveBeenCalled();
  });
});

