/**
 * verifyAuth (src/lib/api-helpers.ts) — 2026-12 セキュリティ修正 F7-1 (SPRINT-CONTRACT.md の「F7 の API 判定」裁定)
 *
 * - Bearer (mobile)・cookie (web) のどちらで認証が成立した後も、ユーザー権限のクライアント
 *   (getUser を呼んだのと同じクライアント。service_role の admin ではない) で RPC `is_guardian_account` を呼ぶ
 * - 保護者 (true) → 403 `{ code: "GUARDIAN_NOT_ALLOWED" }`。判定エラー → 503。保護者でない (false) → 従来どおり result
 * - 認証が成立しなければ従来どおり 401 で、判定の RPC は呼ばない
 *
 * 各ルートが verifyAuth を通ることは src/__tests__/apiSecurity.static.test.ts で見る。
 *
 * モックは Supabase のクライアント生成 (@supabase/supabase-js の createClient と @/lib/supabase/server) だけ。
 * rpc は呼び出し元のクライアントごとに別の vi.fn にし、どのクライアントで呼んだかを確かめる。
 */
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

type RpcResult = { data: unknown; error: unknown };

function makeUserClient(label: string) {
  return {
    label,
    auth: { getUser: vi.fn() },
    rpc: vi.fn<(fn: string, args?: unknown) => Promise<RpcResult>>(),
    from: vi.fn(),
  };
}

const h = vi.hoisted(() => ({
  bearerClient: null as null | ReturnType<typeof makeUserClient>,
  cookieClient: null as null | ReturnType<typeof makeUserClient>,
  adminClient: { rpc: vi.fn(), from: vi.fn(), auth: { admin: {} } },
  createClient: vi.fn(),
  createAdminClient: vi.fn(),
  setCookiesOnResponse: vi.fn(),
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: (...args: unknown[]) => h.createClient(...args),
}));

vi.mock("@/lib/supabase/server", () => ({
  createRouteHandlerClient: () => ({ client: h.cookieClient, setCookiesOnResponse: h.setCookiesOnResponse }),
  createAdminClient: (...args: unknown[]) => h.createAdminClient(...args),
  createServerComponentClient: vi.fn(),
}));

import { verifyAuth } from "@/lib/api-helpers";

const UID = "550e8400-e29b-41d4-a716-446655440000";
const USER = { id: UID, email: "taro@example.com" };

function bearerRequest(token = "access-token-1"): NextRequest {
  return new NextRequest("http://localhost/api/user/status", {
    headers: { Authorization: `Bearer ${token}` },
  });
}

function cookieRequest(): NextRequest {
  return new NextRequest("http://localhost/api/user/status", {
    headers: { cookie: "sb-test-auth-token=xyz" },
  });
}

type Mode = "bearer" | "cookie";
const MODES: Mode[] = ["bearer", "cookie"];

function requestFor(mode: Mode) {
  return mode === "bearer" ? bearerRequest() : cookieRequest();
}
function clientFor(mode: Mode) {
  return mode === "bearer" ? h.bearerClient! : h.cookieClient!;
}
function otherClientFor(mode: Mode) {
  return mode === "bearer" ? h.cookieClient! : h.bearerClient!;
}

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://test.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "test-anon-key");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-role-key");
  vi.stubEnv("SUPABASE_MOCK_MODE", "");

  h.bearerClient = makeUserClient("bearer");
  h.cookieClient = makeUserClient("cookie");
  for (const c of [h.bearerClient, h.cookieClient]) {
    c.auth.getUser.mockResolvedValue({ data: { user: USER }, error: null });
    c.rpc.mockResolvedValue({ data: false, error: null });
  }
  h.adminClient.rpc.mockReset().mockResolvedValue({ data: false, error: null });
  h.createClient.mockReset().mockImplementation(() => h.bearerClient);
  h.createAdminClient.mockReset().mockReturnValue(h.adminClient);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks(); // console.error のスパイを戻す
});

describe.each(MODES)("verifyAuth (%s) — F7-1 保護者の判定", (mode) => {
  it("保護者でない (is_guardian_account = false) なら従来どおり result を返す", async () => {
    const res = await verifyAuth(requestFor(mode));

    expect("result" in res).toBe(true);
    if (!("result" in res)) return;
    expect(res.result.auth).toEqual({ uid: UID, email: USER.email });
    expect(res.result.supabase).toBe(clientFor(mode));
  });

  it("判定は getUser を呼んだユーザー権限のクライアントで RPC is_guardian_account を1回呼ぶ (admin では呼ばない)", async () => {
    await verifyAuth(requestFor(mode));

    expect(clientFor(mode).rpc).toHaveBeenCalledTimes(1);
    expect(clientFor(mode).rpc.mock.calls[0]?.[0]).toBe("is_guardian_account");
    expect(otherClientFor(mode).rpc).not.toHaveBeenCalled();
    expect(h.adminClient.rpc).not.toHaveBeenCalled();
    expect(h.createAdminClient).not.toHaveBeenCalled();
  });

  it("保護者 (true) なら 403 { code: GUARDIAN_NOT_ALLOWED } を返す", async () => {
    clientFor(mode).rpc.mockResolvedValue({ data: true, error: null });

    const res = await verifyAuth(requestFor(mode));

    expect("error" in res).toBe(true);
    if (!("error" in res)) return;
    expect(res.error.status).toBe(403);
    expect((await res.error.json()).code).toBe("GUARDIAN_NOT_ALLOWED");
  });

  it("判定の RPC がエラーを返したら 503 { code: GUARDIAN_CHECK_FAILED } (保護者でないとみなして通さない)", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    clientFor(mode).rpc.mockResolvedValue({ data: null, error: { message: "db down", code: "XX000" } });

    const res = await verifyAuth(requestFor(mode));

    expect("error" in res).toBe(true);
    if (!("error" in res)) return;
    expect(res.error.status).toBe(503);
    expect((await res.error.json()).code).toBe("GUARDIAN_CHECK_FAILED");
  });

  it("v2 裁定: RPC がエラー無しで null を返したら「保護者でない」として通す", async () => {
    clientFor(mode).rpc.mockResolvedValue({ data: null, error: null });

    const res = await verifyAuth(requestFor(mode));

    expect("result" in res).toBe(true);
  });

  it("判定の RPC が通信エラーで例外を投げても 503 (例外をそのまま投げない)", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    clientFor(mode).rpc.mockRejectedValue(new TypeError("fetch failed"));

    const res = await verifyAuth(requestFor(mode));

    expect("error" in res).toBe(true);
    if (!("error" in res)) return;
    expect(res.error.status).toBe(503);
    expect((await res.error.json()).code).toBe("GUARDIAN_CHECK_FAILED");
  });

  it("認証が成立しなければ従来どおり 401 UNAUTHORIZED で、判定の RPC は呼ばない", async () => {
    clientFor(mode).auth.getUser.mockResolvedValue({ data: { user: null }, error: { message: "invalid" } });

    const res = await verifyAuth(requestFor(mode));

    expect("error" in res).toBe(true);
    if (!("error" in res)) return;
    expect(res.error.status).toBe(401);
    expect((await res.error.json()).code).toBe("UNAUTHORIZED");
    expect(clientFor(mode).rpc).not.toHaveBeenCalled();
  });
});

describe("verifyAuth (bearer) — ユーザー権限のクライアント", () => {
  it("判定に使うクライアントは anon キー + 本人の Bearer で作られている (service_role キーではない)", async () => {
    await verifyAuth(bearerRequest("token-abc"));

    expect(h.createClient).toHaveBeenCalledTimes(1);
    const [, key, options] = h.createClient.mock.calls[0] as [string, string, { global?: { headers?: Record<string, string> } }];
    expect(key).toBe("test-anon-key");
    expect(options.global?.headers?.Authorization).toBe("Bearer token-abc");
    expect(h.bearerClient!.rpc).toHaveBeenCalledTimes(1);
  });
});
