/**
 * Sprint Contract V19 (M-9) — swimhub-scanner
 *
 * 検証観点:
 *   - stripe_customer_id が DB 未キャッシュのとき、uid の UUID 形式を検証する
 *   - 不正形式 ID は 400 "不正なユーザーIDです" を返し、
 *     stripe.customers.search が一度も呼ばれないこと
 *   - 正常 UUID は search に到達する (400 にならない)
 */

import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeTable } from "@/__tests__/helpers/fakeSupabaseTable";

vi.mock("@/lib/stripe", () => ({
  getStripe: vi.fn(),
}));

vi.mock("@/lib/api-helpers", () => ({
  verifyAuth: vi.fn(),
}));

// admin クライアント (service_role) は F2-1 の describe が差し替える。
// vi.resetAllMocks で消えないよう、factory は vi.fn ではなく素の関数で holder を読む
const adminHolder = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@/lib/supabase/server", () => ({
  createServerComponentClient: vi.fn(),
  createAdminClient: () => adminHolder.client,
}));
vi.mock("server-only", () => ({}));

function makeRequest(): NextRequest {
  return new NextRequest("http://localhost/api/stripe/portal", {
    method: "POST",
    headers: { "Content-Type": "application/json", referer: "http://localhost/ja/settings" },
  });
}

function makeSupabaseWithNoCachedCustomer() {
  return {
    from: vi.fn().mockReturnValue({
      select: vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({
          single: vi.fn().mockResolvedValue({ data: { stripe_customer_id: null }, error: null }),
        }),
      }),
      update: vi.fn().mockReturnValue({
        eq: vi.fn().mockResolvedValue({ error: null }),
      }),
    }),
  };
}

describe("POST /api/stripe/portal (scanner) — UUID 検証 (V19)", () => {
  let mockGetStripe: ReturnType<typeof vi.fn>;
  let mockVerifyAuth: ReturnType<typeof vi.fn>;
  let mockCreateServerComponentClient: ReturnType<typeof vi.fn>;
  let customersSearchMock: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    vi.resetAllMocks();

    const stripeModule = await import("@/lib/stripe");
    mockGetStripe = vi.mocked(stripeModule.getStripe);
    customersSearchMock = vi.fn().mockResolvedValue({ data: [{ id: "cus_test123" }] });
    mockGetStripe.mockReturnValue({
      customers: { search: customersSearchMock },
      billingPortal: {
        sessions: { create: vi.fn().mockResolvedValue({ url: "https://billing.stripe.com/x" }) },
      },
    });

    const apiHelpersModule = await import("@/lib/api-helpers");
    mockVerifyAuth = vi.mocked(apiHelpersModule.verifyAuth);

    const supabaseModule = await import("@/lib/supabase/server");
    mockCreateServerComponentClient = vi.mocked(supabaseModule.createServerComponentClient);
    mockCreateServerComponentClient.mockResolvedValue(makeSupabaseWithNoCachedCustomer());
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  function setupAuthWithUid(uid: string) {
    mockVerifyAuth.mockResolvedValue({
      result: {
        auth: { uid, email: "test@example.com" },
        supabase: makeSupabaseWithNoCachedCustomer(),
        setCookiesOnResponse: vi.fn(),
      },
    });
  }

  describe("不正 uid は 400 を返し stripe.customers.search を呼ばない", () => {
    const invalidIds = [
      { label: '"invalid" 文字列', id: "invalid" },
      { label: "空文字", id: "" },
      { label: "SQL インジェクション断片", id: "' OR '1'='1" },
      { label: "ハイフンなし 32 桁 hex", id: "550e8400e29b41d4a716446655440000" },
    ];

    for (const { label, id } of invalidIds) {
      it(`${label} → 400 "不正なユーザーIDです"`, async () => {
        setupAuthWithUid(id);
        const { POST } = await import("./route");
        const res = await POST(makeRequest());
        expect(res.status).toBe(400);
        const json = await res.json();
        expect(json.error).toBe("不正なユーザーIDです");
        expect(customersSearchMock).not.toHaveBeenCalled();
      });
    }
  });

  it("有効 UUID は UUID 検証を通過し stripe.customers.search に到達する", async () => {
    setupAuthWithUid("550e8400-e29b-41d4-a716-446655440000");
    const { POST } = await import("./route");
    const res = await POST(makeRequest());
    expect(customersSearchMock).toHaveBeenCalledTimes(1);
    expect(res.status).not.toBe(400);
  });
});

// ---------------------------------------------------------------------------
// F2-1 (2026-12 セキュリティ修正): Search で見つけた stripe_customer_id は admin クライアントで保存する。
// 保存がエラーか0行なら、ポータルのセッションを作らずにエラーを返す。
// 本人のクライアント (verifyAuth の supabase・createServerComponentClient) では書かない。
// ---------------------------------------------------------------------------
describe("POST /api/stripe/portal (scanner) — F2-1 stripe_customer_id を admin で保存する", () => {
  const UID = "550e8400-e29b-41d4-a716-446655440000";

  let userDb: ReturnType<typeof createFakeTable>;
  let adminDb: ReturnType<typeof createFakeTable>;
  let portalCreate: ReturnType<typeof vi.fn>;
  let search: ReturnType<typeof vi.fn>;

  async function setup({
    cachedCustomerId = null as string | null,
    updateRows = 1,
    updateError = null as unknown,
  } = {}) {
    const row = { stripe_customer_id: cachedCustomerId };
    userDb = createFakeTable({ selectRow: row });
    adminDb = createFakeTable({ selectRow: row, updateRows, updateError });
    const only = (db: ReturnType<typeof createFakeTable>) => ({
      from: (table: string) => {
        if (table !== "user_subscriptions") throw new Error(`unexpected table: ${table}`);
        return db.table;
      },
    });
    adminHolder.client = only(adminDb);

    search = vi.fn().mockResolvedValue({ data: [{ id: "cus_found" }] });
    portalCreate = vi.fn().mockResolvedValue({ url: "https://billing.stripe.com/p/session" });
    const stripeModule = await import("@/lib/stripe");
    vi.mocked(stripeModule.getStripe).mockReturnValue({
      customers: { search },
      billingPortal: { sessions: { create: portalCreate } },
    } as never);

    const supabaseModule = await import("@/lib/supabase/server");
    vi.mocked(supabaseModule.createServerComponentClient).mockResolvedValue(only(userDb) as never);

    const apiHelpers = await import("@/lib/api-helpers");
    vi.mocked(apiHelpers.verifyAuth).mockResolvedValue({
      result: { auth: { uid: UID, email: "test@example.com" }, supabase: only(userDb), setCookiesOnResponse: vi.fn() },
    } as never);
  }

  beforeEach(() => {
    vi.resetAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const updates = (db: ReturnType<typeof createFakeTable>) => db.writes.filter((w) => w.op === "update");

  it("Search で見つけた顧客 ID を admin クライアントで本人の行 (id = uid) に保存し、本人のクライアントでは書かない", async () => {
    await setup();
    const { POST } = await import("./route");
    const res = await POST(makeRequest());

    expect(res.status).toBe(200);
    expect(updates(adminDb)).toHaveLength(1);
    expect(updates(adminDb)[0]!.values).toMatchObject({ stripe_customer_id: "cus_found" });
    expect(updates(adminDb)[0]!.filters).toContainEqual(["id", UID]);
    expect(updates(userDb)).toEqual([]);
    expect(portalCreate).toHaveBeenCalledWith(expect.objectContaining({ customer: "cus_found" }));
  });

  it("保存が0行ならポータルのセッションを作らず、エラーを返す (url を返さない)", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await setup({ updateRows: 0 });
    const { POST } = await import("./route");
    const res = await POST(makeRequest());

    expect(res.status).toBeGreaterThanOrEqual(400);
    expect((await res.json()).url).toBeUndefined();
    expect(portalCreate).not.toHaveBeenCalled();
  });

  it("保存がエラーならポータルのセッションを作らず、エラーを返す (url を返さない)", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await setup({ updateError: { message: "permission denied", code: "42501" } });
    const { POST } = await import("./route");
    const res = await POST(makeRequest());

    expect(res.status).toBeGreaterThanOrEqual(400);
    expect((await res.json()).url).toBeUndefined();
    expect(portalCreate).not.toHaveBeenCalled();
  });

  it("回帰: 顧客 ID が保存済みなら Search も保存もせず、その顧客でポータルを作る", async () => {
    await setup({ cachedCustomerId: "cus_cached" });
    const { POST } = await import("./route");
    const res = await POST(makeRequest());

    expect(res.status).toBe(200);
    expect(search).not.toHaveBeenCalled();
    expect(updates(adminDb)).toEqual([]);
    expect(updates(userDb)).toEqual([]);
    expect(portalCreate).toHaveBeenCalledWith(expect.objectContaining({ customer: "cus_cached" }));
  });
});
