/**
 * updateSession (src/lib/supabase/middleware.ts) の「ログイン済みなら入口からホームへ」。
 * Sprint Contract swim-hub/docs/specs/auth-entry.md 2-3・5 の 13:
 * - ログイン済みで入口 /{locale}/login・メール画面 /{locale}/login/email に来たらホーム /{locale} へ
 * - /{locale}/update-password は対象に入れない (recovery のセッションはログイン済みに見えるため、入れると再設定できない)
 * - 未ログインならどこも素通し
 *
 * src/__tests__/middleware.test.ts は updateSession をモックしてセキュリティヘッダーだけを見ているので、
 * こちらは @supabase/ssr の getUser だけを差し替えて updateSession 本体を通す。
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { getUser } = vi.hoisted(() => ({ getUser: vi.fn() }));
vi.mock("@supabase/ssr", () => ({
  createServerClient: vi.fn(() => ({ auth: { getUser } })),
}));

import { updateSession } from "../middleware";

const ORIGIN = "http://localhost:3000";
const USER = { id: "user-1", email: "taro@example.com" };

function request(path: string) {
  return new NextRequest(`${ORIGIN}${path}`, { method: "GET" });
}

function redirectedTo(res: Response): string | null {
  return res.headers.get("location");
}

beforeEach(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://test.supabase.co";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "test-anon-key";
});

describe("ログイン済み", () => {
  beforeEach(() => {
    getUser.mockResolvedValue({ data: { user: USER }, error: null });
  });

  it.each([
    ["/ja/login", "/ja"],
    ["/en/login", "/en"],
    ["/ja/login/email", "/ja"],
    ["/de/login/email", "/de"],
    ["/ja/login/email?redirect_to=%2Fja", "/ja"],
  ])("%s はホーム %s へ送る", async (path, home) => {
    const res = await updateSession(request(path));
    expect(res.status).toBeGreaterThanOrEqual(300);
    expect(res.status).toBeLessThan(400);
    expect(new URL(redirectedTo(res)!).pathname).toBe(home);
  });

  it.each(["/ja/update-password", "/en/update-password"])("%s は送らない (recovery のセッションで開く)", async (path) => {
    const res = await updateSession(request(path));
    expect(redirectedTo(res)).toBeNull();
  });

  it.each(["/ja", "/ja/settings", "/ja/login-help", "/ja/loginx"])("%s は送らない (入口・メール画面ではない)", async (path) => {
    const res = await updateSession(request(path));
    expect(redirectedTo(res)).toBeNull();
  });
});

describe("未ログイン", () => {
  beforeEach(() => {
    getUser.mockResolvedValue({ data: { user: null }, error: null });
  });

  it.each(["/ja/login", "/ja/login/email", "/ja/reset-password", "/ja/update-password", "/ja"])(
    "%s は素通し",
    async (path) => {
      const res = await updateSession(request(path));
      expect(redirectedTo(res)).toBeNull();
    },
  );
});
