/**
 * scanner web の AuthProvider — 2026-12 セキュリティ修正 F7-2 (SPRINT-CONTRACT.md「F7 web の締め出し場所」裁定)
 *
 * - user が決まったら (初期セッション・ログイン・ユーザーの切り替えのどれでも) RPC is_guardian_account で判定する
 * - 保護者なら signOut({ scope: "local" }) → `/{locale}/login?error=guardian_not_allowed` へ送る (signOut が先)
 * - 保護者でなければ何もしない。未ログインなら判定しない
 * - サインアウトは常に local (保護者アカウントは共有なので global にすると他の保護者も締め出す)
 *
 * ログイン画面での理由の表示は AuthEntry.test.tsx の「callback からのエラー表示」。
 *
 * 遷移先は next/navigation の router (replace / push) で見る (authHarness がモックしている)。
 * 本物の AuthProvider と本物の文言で描画し、Supabase クライアントだけを差し替える (authHarness)。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, waitFor } from "@testing-library/react";
import { authApi, authState, cleanupLocation, openAt, resetAuthApi, router, rpc } from "./authHarness";

const GUARDIAN = { id: "guardian-user-1", email: "parents@example.com" };
const SWIMMER = { id: "swimmer-user-1", email: "taro@example.com" };

function Child() {
  return <p>child</p>;
}

/** router.replace / push に渡った行き先 */
function navigations(): URL[] {
  return [...router.replace.mock.calls, ...router.push.mock.calls].map((c) => new URL(String(c[0]), "http://localhost"));
}

function isGuardianRedirect(url: URL, locale: string): boolean {
  return url.pathname === `/${locale}/login` && url.searchParams.get("error") === "guardian_not_allowed";
}

/** 判定が保護者のときの RPC の応答 */
function rpcAnswers(byUser: Record<string, boolean>) {
  rpc.mockImplementation(async (fn: string) => {
    if (fn !== "is_guardian_account") return { data: null, error: { message: `unexpected rpc ${fn}` } };
    return { data: byUser[authState.user?.id ?? ""] ?? false, error: null };
  });
}

/** 非同期の判定が終わるのを待つ */
async function flush() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

beforeEach(() => {
  resetAuthApi();
});
afterEach(() => {
  cleanupLocation();
});

describe("F7-2: 保護者アカウントは web から締め出す", () => {
  it("保護者の既存セッションのまま開くと、is_guardian_account で判定し、signOut(local) してから /ja/login?error=guardian_not_allowed へ送る", async () => {
    authState.user = GUARDIAN;
    rpcAnswers({ [GUARDIAN.id]: true });

    await openAt("/ja", <Child />);

    await waitFor(() => expect(navigations().some((u) => isGuardianRedirect(u, "ja"))).toBe(true));
    expect(rpc.mock.calls.map((c) => c[0])).toContain("is_guardian_account");
    expect(authApi.signOut).toHaveBeenCalledTimes(1);
    expect(authApi.signOut).toHaveBeenCalledWith({ scope: "local" });
    // signOut が先、遷移が後
    const navOrder = [...router.replace.mock.invocationCallOrder, ...router.push.mock.invocationCallOrder];
    expect(authApi.signOut.mock.invocationCallOrder[0]!).toBeLessThan(Math.min(...navOrder));
  });

  it("en で開いていれば /en/login?error=guardian_not_allowed へ送る", async () => {
    authState.user = GUARDIAN;
    rpcAnswers({ [GUARDIAN.id]: true });

    await openAt("/en/settings", <Child />, "en");

    await waitFor(() => expect(navigations().some((u) => isGuardianRedirect(u, "en"))).toBe(true));
    expect(navigations().some((u) => isGuardianRedirect(u, "ja"))).toBe(false);
  });

  it("未ログインで開いた後に保護者がログインしたら (user の変化)、締め出す", async () => {
    rpcAnswers({ [GUARDIAN.id]: true });
    const view = await openAt("/ja/login/email", <Child />);
    await flush();
    expect(authApi.signOut).not.toHaveBeenCalled();

    authState.user = GUARDIAN;
    view.rerenderSame();

    await waitFor(() => expect(navigations().some((u) => isGuardianRedirect(u, "ja"))).toBe(true));
    expect(authApi.signOut).toHaveBeenCalledWith({ scope: "local" });
  });

  it("保護者でないユーザーから保護者へ切り替わったら、切り替わった時点で締め出す", async () => {
    authState.user = SWIMMER;
    rpcAnswers({ [GUARDIAN.id]: true });
    const view = await openAt("/ja", <Child />);
    await flush();
    expect(authApi.signOut).not.toHaveBeenCalled();

    authState.user = GUARDIAN;
    view.rerenderSame();

    await waitFor(() => expect(authApi.signOut).toHaveBeenCalledWith({ scope: "local" }));
    await waitFor(() => expect(navigations().some((u) => isGuardianRedirect(u, "ja"))).toBe(true));
  });

  it("サインアウトは local だけで、global (引数なし・scope: global) を呼ばない", async () => {
    authState.user = GUARDIAN;
    rpcAnswers({ [GUARDIAN.id]: true });

    await openAt("/ja", <Child />);
    await waitFor(() => expect(authApi.signOut).toHaveBeenCalled());

    for (const call of authApi.signOut.mock.calls) {
      expect(call[0]).toEqual({ scope: "local" });
    }
  });
});

describe("F7-2: 保護者でなければ何もしない", () => {
  it("保護者でない (false) ユーザーは判定だけして、signOut も遷移もしない", async () => {
    authState.user = SWIMMER;
    rpcAnswers({});

    await openAt("/ja", <Child />);
    await waitFor(() => expect(rpc.mock.calls.map((c) => c[0])).toContain("is_guardian_account"));
    await flush();

    expect(authApi.signOut).not.toHaveBeenCalled();
    expect(navigations().some((u) => u.searchParams.get("error") === "guardian_not_allowed")).toBe(false);
  });

  it("v2 裁定: 判定の RPC がエラーなら締め出さない (API が 403 / 503 で止める)", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    authState.user = GUARDIAN;
    rpc.mockResolvedValue({ data: null, error: { message: "network" } });

    await openAt("/ja", <Child />);
    await waitFor(() => expect(rpc).toHaveBeenCalled());
    await flush();

    expect(authApi.signOut).not.toHaveBeenCalled();
    expect(navigations().some((u) => u.searchParams.get("error") === "guardian_not_allowed")).toBe(false);
    consoleError.mockRestore();
  });

  it("未ログインなら判定の RPC を呼ばない", async () => {
    rpcAnswers({});

    await openAt("/ja/login", <Child />);
    await flush();

    expect(rpc.mock.calls.map((c) => c[0])).not.toContain("is_guardian_account");
    expect(authApi.signOut).not.toHaveBeenCalled();
  });
});
