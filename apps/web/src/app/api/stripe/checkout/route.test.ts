/**
 * Issue #2: UUID 検証テスト — swimhub-scanner
 *
 * Sprint Contract 検証観点:
 *   - getStripe() 呼び出し直前に UUID_REGEX 検証が挿入されていること
 *   - 不正 user.id の場合は 400 を返し、Stripe API を一切呼ばないこと
 *   - 正常 UUID の場合は 400 を返さないこと (Stripe 処理に進む)
 *
 * テスト対象: src/app/api/stripe/checkout/route.ts の POST ハンドラー
 */

import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeTable } from "@/__tests__/helpers/fakeSupabaseTable";

// ---------------------------------------------------------------------------
// モジュールモック (実装前はスケルトン状態のまま)
// ---------------------------------------------------------------------------

// stripe モジュールを丸ごとモック
vi.mock("@/lib/stripe", () => ({
  getStripe: vi.fn(),
}));

// verifyAuth をモック — 各テストで uid を差し替える
vi.mock("@/lib/api-helpers", () => ({
  verifyAuth: vi.fn(),
}));

// admin クライアント (service_role)。F2-1 の describe が中身を差し替える。
// vi.resetAllMocks で消えないよう、factory は vi.fn ではなく素の関数で holder を読む
const adminHolder = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@/lib/supabase/server", () => ({
  createAdminClient: () => adminHolder.client,
  createServerComponentClient: async () => adminHolder.client,
  createRouteHandlerClient: () => ({ client: adminHolder.client, setCookiesOnResponse: () => {} }),
}));
vi.mock("server-only", () => ({}));

// ---------------------------------------------------------------------------
// ヘルパー: テスト用 NextRequest を生成
// ---------------------------------------------------------------------------
function makeRequest(body: Record<string, unknown> = {}): NextRequest {
  return new NextRequest("http://localhost/api/stripe/checkout", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

// ---------------------------------------------------------------------------
// テスト本体
// ---------------------------------------------------------------------------
describe("POST /api/stripe/checkout (scanner) — UUID 検証", () => {
  let mockGetStripe: ReturnType<typeof vi.fn>;
  let mockVerifyAuth: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    vi.resetAllMocks();

    // 環境変数: priceId ホワイトリストに最低 1 件必要
    vi.stubEnv("NEXT_PUBLIC_STRIPE_MONTHLY_PRICE_ID", "price_test_monthly");
    vi.stubEnv("NEXT_PUBLIC_STRIPE_YEARLY_PRICE_ID", "price_test_yearly");
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_dummy");

    const stripeModule = await import("@/lib/stripe");
    mockGetStripe = vi.mocked(stripeModule.getStripe);

    const apiHelpersModule = await import("@/lib/api-helpers");
    mockVerifyAuth = vi.mocked(apiHelpersModule.verifyAuth);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  // -------------------------------------------------------------------------
  // 共通セットアップ: verifyAuth が正常 uid を返す状態
  // -------------------------------------------------------------------------
  function setupAuthWithUid(uid: string) {
    mockVerifyAuth.mockResolvedValue({
      result: {
        auth: { uid, email: "test@example.com" },
        supabase: {
          from: vi.fn().mockReturnValue({
            select: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValue({ data: null, error: null }),
              }),
            }),
            update: vi.fn().mockReturnValue({
              eq: vi.fn().mockResolvedValue({ error: null }),
            }),
          }),
        },
        setCookiesOnResponse: vi.fn(),
      },
    });
  }

  // -------------------------------------------------------------------------
  // 異常系: 不正 UUID
  // -------------------------------------------------------------------------
  describe("不正 user.id は 400 を返す", () => {
    const invalidIds = [
      { label: '"invalid" 文字列', id: "invalid" },
      { label: "空文字", id: "" },
      { label: "スペース混入", id: "  " },
      { label: "SQL インジェクション断片", id: "' OR '1'='1" },
      { label: "ハイフンなし 32 桁 hex", id: "550e8400e29b41d4a716446655440000" },
      { label: "5 セクション UUID (不正形式)", id: "550e8400-e29b-41d4-a716-446655440000-extra" },
    ];

    for (const { label, id } of invalidIds) {
      it(`${label} → 400 "不正なユーザーIDです"`, async () => {
        setupAuthWithUid(id);
        const { POST } = await import("./route");
        const req = makeRequest({ priceId: "price_test_monthly" });
        const res = await POST(req);
        expect(res.status).toBe(400);
        const json = await res.json();
        expect(json.error).toBe("不正なユーザーIDです");
        // Stripe API が呼ばれていないことを確認
        expect(mockGetStripe).not.toHaveBeenCalled();
      });
    }
  });

  // -------------------------------------------------------------------------
  // 正常系: 有効 UUID では UUID バリデーションを通過する
  // -------------------------------------------------------------------------
  describe("有効 UUID は UUID 検証を通過する", () => {
    const validUuids = [
      "550e8400-e29b-41d4-a716-446655440000",
      "00000000-0000-0000-0000-000000000000",
      "FFFFFFFF-FFFF-FFFF-FFFF-FFFFFFFFFFFF", // 大文字 (i フラグ確認)
    ];

    for (const uid of validUuids) {
      it(`UUID "${uid}" は 400 "不正なユーザーIDです" を返さない`, async () => {
        setupAuthWithUid(uid);

        // Stripe は失敗させてよい — UUID 検証通過後のエラーであることを確認するだけ
        mockGetStripe.mockImplementation(() => {
          throw new Error("stripe-mock-error");
        });

        const { POST } = await import("./route");
        const req = makeRequest({ priceId: "price_test_monthly" });
        const res = await POST(req);

        // UUID バリデーションでの 400 ではないこと
        if (res.status === 400) {
          const json = await res.json();
          expect(json.error).not.toBe("不正なユーザーIDです");
        }
        // 500 (Stripe モックエラー) または 200 台 は許容
      });
    }
  });

  // -------------------------------------------------------------------------
  // 未認証: verifyAuth がエラーを返すケース
  // -------------------------------------------------------------------------
  it("未認証リクエストは 401 を返す", async () => {
    const { NextResponse } = await import("next/server");
    mockVerifyAuth.mockResolvedValue({
      error: NextResponse.json({ error: "認証が必要です" }, { status: 401 }),
    });
    const { POST } = await import("./route");
    const req = makeRequest({ priceId: "price_test_monthly" });
    const res = await POST(req);
    expect(res.status).toBe(401);
  });

  // -------------------------------------------------------------------------
  // priceId バリデーション
  // -------------------------------------------------------------------------
  it("priceId が空の場合は 400 を返す", async () => {
    setupAuthWithUid("550e8400-e29b-41d4-a716-446655440000");
    const { POST } = await import("./route");
    const req = makeRequest({ priceId: "" });
    const res = await POST(req);
    expect(res.status).toBe(400);
  });

  it("許可されていない priceId は 400 を返す", async () => {
    setupAuthWithUid("550e8400-e29b-41d4-a716-446655440000");
    const { POST } = await import("./route");
    const req = makeRequest({ priceId: "price_evil_injection" });
    const res = await POST(req);
    expect(res.status).toBe(400);
  });
});

// ---------------------------------------------------------------------------
// F2-1 (2026-12 セキュリティ修正): stripe_customer_id は admin クライアントで保存する
//
// 本人セッションのクライアントには user_subscriptions の UPDATE ポリシーが無く、0行・エラー無しで
// 黙って保存されていなかった (退会時に Stripe の解約が飛ばされる原因)。保存がエラーか0行なら、
// Checkout セッションを作らずにエラーを返す。
// ---------------------------------------------------------------------------
describe("POST /api/stripe/checkout (scanner) — F2-1 stripe_customer_id を admin で保存する", () => {
  const UID = "550e8400-e29b-41d4-a716-446655440000";
  const FREE_ROW = { plan: "free", status: null, trial_start: null, stripe_customer_id: null };

  let userDb: ReturnType<typeof createFakeTable>;
  let adminDb: ReturnType<typeof createFakeTable>;
  let stripe: {
    customers: { search: ReturnType<typeof vi.fn>; create: ReturnType<typeof vi.fn> };
    checkout: { sessions: { create: ReturnType<typeof vi.fn> } };
  };

  function setup({
    row = FREE_ROW as Record<string, unknown>,
    updateRows = 1,
    updateError = null as unknown,
    existingCustomerIds = [] as string[],
  } = {}) {
    userDb = createFakeTable({ selectRow: row, updateRows: 1 });
    adminDb = createFakeTable({ selectRow: row, updateRows, updateError });
    adminHolder.client = {
      from: (table: string) => {
        if (table !== "user_subscriptions") throw new Error(`unexpected table: ${table}`);
        return adminDb.table;
      },
    };
    stripe = {
      customers: {
        search: vi.fn().mockResolvedValue({ data: existingCustomerIds.map((id) => ({ id })) }),
        create: vi.fn().mockResolvedValue({ id: "cus_new" }),
      },
      checkout: { sessions: { create: vi.fn().mockResolvedValue({ url: "https://checkout.stripe.com/c/session" }) } },
    };
    vi.mocked(getStripeFn()).mockReturnValue(stripe as never);
    vi.mocked(verifyAuthFn()).mockResolvedValue({
      result: {
        auth: { uid: UID, email: "test@example.com" },
        supabase: {
          from: (table: string) => {
            if (table !== "user_subscriptions") throw new Error(`unexpected table: ${table}`);
            return userDb.table;
          },
        },
        setCookiesOnResponse: vi.fn(),
      },
    } as never);
  }

  let getStripeFn: () => (typeof import("@/lib/stripe"))["getStripe"];
  let verifyAuthFn: () => (typeof import("@/lib/api-helpers"))["verifyAuth"];

  beforeEach(async () => {
    vi.resetAllMocks();
    vi.stubEnv("NEXT_PUBLIC_STRIPE_MONTHLY_PRICE_ID", "price_test_monthly");
    vi.stubEnv("NEXT_PUBLIC_STRIPE_YEARLY_PRICE_ID", "price_test_yearly");
    const stripeModule = await import("@/lib/stripe");
    const apiHelpers = await import("@/lib/api-helpers");
    getStripeFn = () => stripeModule.getStripe;
    verifyAuthFn = () => apiHelpers.verifyAuth;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  const updates = (db: ReturnType<typeof createFakeTable>) => db.writes.filter((w) => w.op === "update");

  it("新しく作った顧客 ID を admin クライアントで本人の行 (id = uid) に保存し、本人セッションのクライアントでは書かない", async () => {
    setup();
    const { POST } = await import("./route");
    const res = await POST(makeRequest({ priceId: "price_test_monthly" }));

    expect(res.status).toBe(200);
    expect((await res.json()).url).toBe("https://checkout.stripe.com/c/session");
    expect(updates(adminDb)).toHaveLength(1);
    expect(updates(adminDb)[0]!.values).toMatchObject({ stripe_customer_id: "cus_new" });
    expect(updates(adminDb)[0]!.filters).toContainEqual(["id", UID]);
    expect(updates(userDb)).toEqual([]);
  });

  it("Stripe の Search で見つかった既存の顧客 ID も admin で保存し、その顧客で Checkout を作る", async () => {
    setup({ existingCustomerIds: ["cus_existing"] });
    const { POST } = await import("./route");
    const res = await POST(makeRequest({ priceId: "price_test_monthly" }));

    expect(res.status).toBe(200);
    expect(stripe.customers.create).not.toHaveBeenCalled();
    expect(updates(adminDb)).toHaveLength(1);
    expect(updates(adminDb)[0]!.values).toMatchObject({ stripe_customer_id: "cus_existing" });
    expect(stripe.checkout.sessions.create).toHaveBeenCalledWith(
      expect.objectContaining({ customer: "cus_existing" }),
    );
    expect(updates(userDb)).toEqual([]);
  });

  it("保存が0行なら Checkout セッションを作らず、エラーを返す (url を返さない)", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    setup({ updateRows: 0 });
    const { POST } = await import("./route");
    const res = await POST(makeRequest({ priceId: "price_test_monthly" }));

    expect(res.status).toBeGreaterThanOrEqual(400);
    expect((await res.json()).url).toBeUndefined();
    expect(stripe.checkout.sessions.create).not.toHaveBeenCalled();
  });

  it("保存がエラーなら Checkout セッションを作らず、エラーを返す (url を返さない)", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    setup({ updateError: { message: "permission denied", code: "42501" } });
    const { POST } = await import("./route");
    const res = await POST(makeRequest({ priceId: "price_test_monthly" }));

    expect(res.status).toBeGreaterThanOrEqual(400);
    expect((await res.json()).url).toBeUndefined();
    expect(stripe.checkout.sessions.create).not.toHaveBeenCalled();
  });

  it("回帰: 顧客 ID が保存済みなら Search も保存もせず、その顧客で Checkout を作る", async () => {
    setup({ row: { ...FREE_ROW, stripe_customer_id: "cus_cached" } });
    const { POST } = await import("./route");
    const res = await POST(makeRequest({ priceId: "price_test_monthly" }));

    expect(res.status).toBe(200);
    expect(stripe.customers.search).not.toHaveBeenCalled();
    expect(updates(adminDb)).toEqual([]);
    expect(updates(userDb)).toEqual([]);
    expect(stripe.checkout.sessions.create).toHaveBeenCalledWith(
      expect.objectContaining({ customer: "cus_cached" }),
    );
  });
});
