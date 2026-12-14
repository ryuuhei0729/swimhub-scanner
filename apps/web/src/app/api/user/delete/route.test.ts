// QA (Sprint Contract V-03): DELETE /api/user/delete のストレージ削除失敗時の
// フェイルクローズ動作を検証する。
//
// 観点:
//   1. delete-user-storage Edge Function 呼び出しがリトライしても失敗し続けた場合、
//      auth.admin.deleteUser() が一切呼ばれないこと。
//   2. 呼び出し元は 500 を返すこと。
//   3. リトライは最大3回まで試行されること。
//   4. 認証が無効な場合、ストレージ削除にもdeleteUserにも到達しないこと。
//
// トートロジー回避: 実ルートハンドラ (DELETE) を import し、依存
// (@/lib/api-helpers の verifyAuth, @/lib/supabase/server の createAdminClient)
// のみを vi.mock で差し替える。
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";
import Stripe from "stripe";

const verifyAuthMock = vi.fn();
vi.mock("@/lib/api-helpers", () => ({
  verifyAuth: (...args: unknown[]) => verifyAuthMock(...args),
}));

const usageDeleteMock = vi.fn();
const subscriptionDeleteMock = vi.fn();
const functionsInvokeMock = vi.fn();
const deleteUserMock = vi.fn();

// user_subscriptions の読み取り (stripe_customer_id) は F2-3 の describe が行を差し替える。既定は「行が無い」
const subs = vi.hoisted(() => ({ db: null as null | ReturnType<typeof createFakeTable> }));

vi.mock("@/lib/supabase/server", () => ({
  createAdminClient: vi.fn(() => ({
    from: (table: string) => {
      if (table === "app_daily_usage") {
        return { delete: () => ({ eq: () => usageDeleteMock() }) };
      }
      if (table === "user_subscriptions") {
        return {
          select: (...args: unknown[]) => subs.db!.table.select(...(args as [unknown])),
          delete: () => ({ eq: () => subscriptionDeleteMock() }),
        };
      }
      throw new Error(`unexpected table: ${table}`);
    },
    functions: { invoke: (...args: unknown[]) => functionsInvokeMock(...args) },
    auth: { admin: { deleteUser: (...args: unknown[]) => deleteUserMock(...args) } },
  })),
}));

// Stripe (F2-3)。既定は「顧客が見つからない・削除は成功」
const stripeMock = vi.hoisted(() => ({
  customers: { search: vi.fn(), del: vi.fn(), list: vi.fn() },
  subscriptions: { list: vi.fn(), cancel: vi.fn() },
}));
vi.mock("@/lib/stripe", () => ({
  getStripe: () => stripeMock,
}));

import { DELETE } from "@/app/api/user/delete/route";
import { createFakeTable } from "@/__tests__/helpers/fakeSupabaseTable";

// Supabase の uid は UUID (F2-3 で uid を Stripe の Search に渡す前に UUID 形式を検証するため、実在する形にする)
const VALID_UID = "6f1c2b3a-4d5e-4f60-8a7b-9c0d1e2f3a4b";

function resetStripeAndSubs(row: Record<string, unknown> | null = null): void {
  subs.db = createFakeTable({ selectRow: row });
  stripeMock.customers.search.mockReset().mockResolvedValue({ data: [] });
  stripeMock.customers.del.mockReset().mockResolvedValue({ id: "cus_x", deleted: true });
  stripeMock.customers.list.mockReset().mockResolvedValue({ data: [] });
  stripeMock.subscriptions.list.mockReset().mockResolvedValue({ data: [] });
  stripeMock.subscriptions.cancel.mockReset().mockResolvedValue({});
}

function makeAuthedRequest(): NextRequest {
  return new NextRequest("http://localhost/api/user/delete", {
    method: "DELETE",
    headers: { Authorization: "Bearer valid-access-token" },
  });
}

describe("DELETE /api/user/delete (scanner) - ストレージ削除失敗時のフェイルクローズ", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetStripeAndSubs();
    verifyAuthMock.mockReset();
    usageDeleteMock.mockReset().mockResolvedValue({ error: null });
    subscriptionDeleteMock.mockReset().mockResolvedValue({ error: null });
    functionsInvokeMock.mockReset();
    deleteUserMock.mockReset().mockResolvedValue({ error: null });
    verifyAuthMock.mockResolvedValue({
      result: { auth: { uid: VALID_UID, email: "a@example.com" } },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("ストレージ削除が3回とも失敗したら deleteUser を一切呼ばず500を返す", async () => {
    functionsInvokeMock.mockResolvedValue({
      data: null,
      error: { message: "edge function down" },
    });

    const promise = DELETE(makeAuthedRequest());
    await vi.runAllTimersAsync();
    const response = await promise;

    expect(response.status).toBe(500);
    expect(functionsInvokeMock).toHaveBeenCalledTimes(3);
    expect(deleteUserMock).not.toHaveBeenCalled();
  });

  it("3回目のリトライで成功したら deleteUser が呼ばれ200が返る", async () => {
    functionsInvokeMock
      .mockResolvedValueOnce({ data: null, error: { message: "cold start" } })
      .mockResolvedValueOnce({ data: null, error: { message: "cold start" } })
      .mockResolvedValueOnce({ data: { success: true }, error: null });

    const promise = DELETE(makeAuthedRequest());
    await vi.runAllTimersAsync();
    const response = await promise;
    const body = await response.json();

    expect(functionsInvokeMock).toHaveBeenCalledTimes(3);
    expect(deleteUserMock).toHaveBeenCalledTimes(1);
    expect(deleteUserMock).toHaveBeenCalledWith(VALID_UID);
    expect(response.status).toBe(200);
    expect(body.success).toBe(true);
  });

  it("認証が無効な場合、ストレージ削除にもdeleteUserにも到達しない", async () => {
    const { NextResponse } = await import("next/server");
    verifyAuthMock.mockResolvedValue({
      error: NextResponse.json({ error: "認証が必要です", code: "UNAUTHORIZED" }, { status: 401 }),
    });

    const response = await DELETE(makeAuthedRequest());

    expect(response.status).toBe(401);
    expect(functionsInvokeMock).not.toHaveBeenCalled();
    expect(deleteUserMock).not.toHaveBeenCalled();
    expect(usageDeleteMock).not.toHaveBeenCalled();
  });
});

// QA追記 (PM依頼): isUserAlreadyDeletedError による deleteUser 冪等性の固定。
// ローカル GoTrue で実測した実物の AuthApiError の形
// ({ __isAuthError: true, name: "AuthApiError", status: 404, code: "user_not_found" })
// に基づく。判定が広すぎないことも併せて固定する (swim-hub と同一の観点)。
describe("DELETE /api/user/delete (scanner) - deleteUser 冪等性 (already-deleted は成功扱い)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetStripeAndSubs();
    verifyAuthMock.mockReset();
    usageDeleteMock.mockReset().mockResolvedValue({ error: null });
    subscriptionDeleteMock.mockReset().mockResolvedValue({ error: null });
    functionsInvokeMock.mockReset().mockResolvedValue({ data: { success: true }, error: null });
    deleteUserMock.mockReset();
    verifyAuthMock.mockResolvedValue({
      result: { auth: { uid: VALID_UID, email: "a@example.com" } },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("実測したGoTrueの形 (status:404, code:user_not_found) では200になり退会成功扱いになる", async () => {
    deleteUserMock.mockResolvedValue({
      error: {
        __isAuthError: true,
        name: "AuthApiError",
        status: 404,
        code: "user_not_found",
        message: "User not found",
      },
    });

    const promise = DELETE(makeAuthedRequest());
    await vi.runAllTimersAsync();
    const response = await promise;
    const body = (await response.json()) as { success: boolean };

    expect(response.status).toBe(200);
    expect(body.success).toBe(true);
  });

  it("status:500 (無関係なエラー) では従来通り500になる", async () => {
    deleteUserMock.mockResolvedValue({
      error: { status: 500, code: "unexpected_failure", message: "boom" },
    });

    const response = await DELETE(makeAuthedRequest());

    expect(response.status).toBe(500);
  });

  it("status:404だがcodeがuser_not_found以外なら500になる (codeも見ていることの証明)", async () => {
    deleteUserMock.mockResolvedValue({
      error: { status: 404, code: "some_other_not_found", message: "not found but different" },
    });

    const response = await DELETE(makeAuthedRequest());

    expect(response.status).toBe(500);
  });

  it("code:user_not_foundだがstatusが404以外なら500になる (statusも見ていることの証明)", async () => {
    deleteUserMock.mockResolvedValue({
      error: { status: 400, code: "user_not_found", message: "malformed" },
    });

    const response = await DELETE(makeAuthedRequest());

    expect(response.status).toBe(500);
  });

  it("status/codeを持たない汎用エラーでは500になる (すべてのエラーを成功扱いにしていないことの証明)", async () => {
    deleteUserMock.mockResolvedValue({ error: { message: "generic network error" } });

    const response = await DELETE(makeAuthedRequest());

    expect(response.status).toBe(500);
  });
});

// ---------------------------------------------------------------------------
// F2-3 (2026-12 セキュリティ修正, planner の追加発見): scanner の退会は Stripe を一切触っていなかった。
// Stripe の顧客 (保存値、無ければ metadata.supabase_user_id で Search) を削除してから auth ユーザーを消す。
// Stripe の失敗時は退会を中断する (timer と同じ。「削除されたのに課金が続く」を防ぐ)。
// uid は UUID 形式を検証してから Search に渡す (Search クエリへの注入を防ぐ)。
// ---------------------------------------------------------------------------
describe("DELETE /api/user/delete (scanner) - F2-3 Stripe の顧客を削除してから退会する", () => {
  const searchQuery = (uid: string) => `metadata["supabase_user_id"]:"${uid}"`;

  beforeEach(() => {
    vi.useFakeTimers();
    resetStripeAndSubs();
    verifyAuthMock.mockReset().mockResolvedValue({
      result: { auth: { uid: VALID_UID, email: "a@example.com" } },
    });
    usageDeleteMock.mockReset().mockResolvedValue({ error: null });
    subscriptionDeleteMock.mockReset().mockResolvedValue({ error: null });
    functionsInvokeMock.mockReset().mockResolvedValue({ data: { success: true }, error: null });
    deleteUserMock.mockReset().mockResolvedValue({ error: null });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  async function run(): Promise<Response> {
    const promise = DELETE(makeAuthedRequest());
    await vi.runAllTimersAsync();
    return promise;
  }

  function expectDeletedBeforeAuthUser(customerId: string) {
    const delCalls = stripeMock.customers.del.mock.calls.map((c) => c[0]);
    expect(delCalls).toContain(customerId);
    expect(deleteUserMock).toHaveBeenCalledTimes(1);
    const lastDel = Math.max(...stripeMock.customers.del.mock.invocationCallOrder);
    expect(lastDel).toBeLessThan(deleteUserMock.mock.invocationCallOrder[0]!);
  }

  it("保存済みの stripe_customer_id があれば、その顧客を削除してから auth ユーザーを消す (Search はしない)", async () => {
    resetStripeAndSubs({ stripe_customer_id: "cus_saved" });

    const res = await run();

    expect(res.status).toBe(200);
    expect(stripeMock.customers.del.mock.calls.map((c) => c[0])).toEqual(["cus_saved"]);
    expectDeletedBeforeAuthUser("cus_saved");
    expect(stripeMock.customers.search).not.toHaveBeenCalled();
    // 保存値は本人の行から読む
    expect(subs.db!.selects.some((q) => q.filters.some(([col, val]) => col === "id" && val === VALID_UID))).toBe(true);
  });

  it("stripe_customer_id が null なら metadata.supabase_user_id で Search し、見つかった顧客を削除してから auth ユーザーを消す", async () => {
    resetStripeAndSubs({ stripe_customer_id: null });
    stripeMock.customers.search.mockResolvedValue({ data: [{ id: "cus_found" }] });

    const res = await run();

    expect(res.status).toBe(200);
    expect(stripeMock.customers.search).toHaveBeenCalledTimes(1);
    expect(stripeMock.customers.search.mock.calls[0]![0]).toMatchObject({ query: searchQuery(VALID_UID) });
    expect(stripeMock.customers.del.mock.calls.map((c) => c[0])).toEqual(["cus_found"]);
    expectDeletedBeforeAuthUser("cus_found");
  });

  it("user_subscriptions の行が無くても Search し、見つかった顧客を削除する", async () => {
    resetStripeAndSubs(null);
    stripeMock.customers.search.mockResolvedValue({ data: [{ id: "cus_found" }] });

    const res = await run();

    expect(res.status).toBe(200);
    expect(stripeMock.customers.search.mock.calls[0]![0]).toMatchObject({ query: searchQuery(VALID_UID) });
    expectDeletedBeforeAuthUser("cus_found");
  });

  it("Search で複数の顧客が見つかったら、すべて削除してから auth ユーザーを消す (どれかに購読が残ると請求が続く)", async () => {
    resetStripeAndSubs({ stripe_customer_id: null });
    stripeMock.customers.search.mockResolvedValue({ data: [{ id: "cus_a" }, { id: "cus_b" }] });

    const res = await run();

    expect(res.status).toBe(200);
    expect([...stripeMock.customers.del.mock.calls.map((c) => c[0])].sort()).toEqual(["cus_a", "cus_b"]);
    expectDeletedBeforeAuthUser("cus_b");
  });

  it("Search で顧客が見つからなければ Stripe は削除せず、従来どおり退会する (web で課金していない人)", async () => {
    resetStripeAndSubs({ stripe_customer_id: null });

    const res = await run();

    expect(res.status).toBe(200);
    expect(stripeMock.customers.search).toHaveBeenCalledTimes(1);
    expect(stripeMock.customers.del).not.toHaveBeenCalled();
    expect(deleteUserMock).toHaveBeenCalledWith(VALID_UID);
  });

  it("顧客の削除が失敗したら退会を中断する (auth ユーザーを消さず 500)", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    resetStripeAndSubs({ stripe_customer_id: "cus_saved" });
    stripeMock.customers.del.mockRejectedValue(new Error("stripe down"));

    const res = await run();

    expect(res.status).toBe(500);
    expect(deleteUserMock).not.toHaveBeenCalled();
  });

  it("Search が失敗したら退会を中断する (auth ユーザーを消さず 500)", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    resetStripeAndSubs({ stripe_customer_id: null });
    stripeMock.customers.search.mockRejectedValue(new Error("stripe down"));

    const res = await run();

    expect(res.status).toBe(500);
    expect(deleteUserMock).not.toHaveBeenCalled();
  });

  it.each([
    ["UUID でない文字列", "scanner-user-under-test"],
    ["Search 構文の注入", '" OR metadata["supabase_user_id"]:"*'],
    ["空文字", ""],
  ])("uid が %s なら Search に渡さず、退会を中断してエラー (v2 裁定)", async (_label, uid) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    resetStripeAndSubs({ stripe_customer_id: null });
    verifyAuthMock.mockResolvedValue({ result: { auth: { uid, email: "a@example.com" } } });

    const res = await run();

    expect(stripeMock.customers.search).not.toHaveBeenCalled();
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(deleteUserMock).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// R3 (SPRINT-CONTRACT.md「Phase 5 の差し戻し (v3)」): Stripe の顧客が既に無い (resource_missing / 404) ときは
// 削除できたものとして退会を続ける (保存値が Stripe 側で消えた顧客を指していると、退会が毎回中断されていた)。
// それ以外の Stripe のエラーは従来どおり中断する。エラーは stripe パッケージの本物のクラスで作る。
// 「code が resource_missing でない 404」をどちらに倒すかは Contract で未確定のため、ここでは確かめない。
// ---------------------------------------------------------------------------
describe("DELETE /api/user/delete (scanner) - R3 既に無い Stripe の顧客は削除済みとして続ける", () => {
  function stripeError(params: { message: string; code?: string; statusCode: number }) {
    return new Stripe.errors.StripeInvalidRequestError({ type: "invalid_request_error", ...params });
  }
  const resourceMissing = (id: string) =>
    stripeError({ message: `No such customer: '${id}'`, code: "resource_missing", statusCode: 404 });

  beforeEach(() => {
    vi.useFakeTimers();
    resetStripeAndSubs();
    verifyAuthMock.mockReset().mockResolvedValue({
      result: { auth: { uid: VALID_UID, email: "a@example.com" } },
    });
    usageDeleteMock.mockReset().mockResolvedValue({ error: null });
    subscriptionDeleteMock.mockReset().mockResolvedValue({ error: null });
    functionsInvokeMock.mockReset().mockResolvedValue({ data: { success: true }, error: null });
    deleteUserMock.mockReset().mockResolvedValue({ error: null });
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  async function run(): Promise<Response> {
    const promise = DELETE(makeAuthedRequest());
    await vi.runAllTimersAsync();
    return promise;
  }

  it("保存値の顧客の削除が resource_missing (404) で失敗しても退会を続け、auth ユーザーを消して 200", async () => {
    resetStripeAndSubs({ stripe_customer_id: "cus_gone" });
    stripeMock.customers.del.mockRejectedValue(resourceMissing("cus_gone"));

    const res = await run();

    expect(stripeMock.customers.del).toHaveBeenCalledWith("cus_gone");
    expect(res.status).toBe(200);
    expect(deleteUserMock).toHaveBeenCalledTimes(1);
    expect(deleteUserMock).toHaveBeenCalledWith(VALID_UID);
  });

  it("Search で見つかった複数の顧客のうち1件が resource_missing でも、残りを削除して退会を続ける", async () => {
    resetStripeAndSubs({ stripe_customer_id: null });
    stripeMock.customers.search.mockResolvedValue({ data: [{ id: "cus_gone" }, { id: "cus_live" }] });
    stripeMock.customers.del.mockImplementation(async (id: string) => {
      if (id === "cus_gone") throw resourceMissing(id);
      return { id, deleted: true };
    });

    const res = await run();

    expect(res.status).toBe(200);
    expect([...stripeMock.customers.del.mock.calls.map((c) => c[0])].sort()).toEqual(["cus_gone", "cus_live"]);
    expect(deleteUserMock).toHaveBeenCalledWith(VALID_UID);
  });

  it.each([
    ["別の invalid_request_error (400)", () => stripeError({ message: "Invalid request", code: "parameter_invalid_empty", statusCode: 400 })],
    ["API の障害 (500)", () => new Stripe.errors.StripeAPIError({ message: "Stripe is down", statusCode: 500, type: "api_error" })],
    ["通信エラー", () => new Stripe.errors.StripeConnectionError({ message: "connect ECONNREFUSED", type: "api_error" })],
    ["Stripe 以外の例外", () => new Error("boom")],
  ])("%s で顧客の削除が失敗したら、従来どおり退会を中断する (auth ユーザーを消さず 500)", async (_label, makeError) => {
    resetStripeAndSubs({ stripe_customer_id: "cus_saved" });
    stripeMock.customers.del.mockRejectedValue(makeError());

    const res = await run();

    expect(res.status).toBe(500);
    expect(deleteUserMock).not.toHaveBeenCalled();
  });
});
