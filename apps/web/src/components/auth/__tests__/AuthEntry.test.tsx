/**
 * scanner web の入口 `/[locale]/login` (AuthEntry)。Sprint Contract swim-hub/docs/specs/auth-entry.md
 * 2-1 と 5 の 1・2・3・9・10・14。旧 LoginForm.lastUsed / LoginForm.redirectTo の観点はここへ移した。
 *
 * 本物の AuthProvider と本物の ja の文言で描画し、Supabase クライアントだけを差し替える (authHarness)。
 * ブラウザの戻る・見た目は実機で確かめる。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import {
  authApi,
  cleanupLocation,
  destinationOf,
  isInert,
  ja,
  openAt,
  ORIGIN,
  resetAuthApi,
  router,
  UNSAFE_REDIRECTS,
} from "./authHarness";
import { AuthEntry } from "../AuthEntry";

const TITLE = "SwimHub Scanner"; // 入口のタイトルはアプリ名だけ (2026-12-11 に「へようこそ」を外した)
const CROSS_APP = "1つのアカウントで、SwimHub・Scanner・Timer すべてのアプリをご利用いただけます";
const LABEL = { apple: "Appleで続ける", google: "Googleで続ける", email: "メールアドレスで続ける" } as const;
const LAST_USED = "直近で利用";

beforeEach(() => {
  resetAuthApi();
});
afterEach(() => {
  cleanupLocation();
});

function setLastUsedCookie(method: string) {
  document.cookie = `swimhub_last_login_method=${method}; Path=/`;
}

const appleButton = () => screen.getByTestId("apple-signin-button");
const googleButton = () => screen.getByTestId("google-signin-button");
const emailButton = () => screen.getByTestId("email-continue-button");

describe("入口の表示 (成功条件 1・2・9)", () => {
  it("タイトルはアプリ名「SwimHub Scanner」(common.appName と同じ正式名) だけで、「へようこそ」は付けない", async () => {
    await openAt("/ja/login", <AuthEntry />);
    expect(screen.getByRole("heading", { name: TITLE })).toBeInTheDocument();
    expect(TITLE).toBe(ja.common.appName);
    expect(screen.queryByText(/へようこそ/)).toBeNull();
  });

  it("「アカウント作成」「ログイン」の題・サブタイトル・行き来のリンクが無い", async () => {
    await openAt("/ja/login", <AuthEntry />);
    expect(screen.getAllByRole("heading").map((h) => h.textContent)).toEqual([TITLE]);
    expect(screen.queryByText("アカウント作成")).toBeNull();
    expect(screen.queryByText("ログイン")).toBeNull();
    // 旧 LoginForm のサブタイトル・行き来の文言 (キーは消すので文字列で持つ)
    expect(screen.queryByText("手書きタイム記録表をAIで自動デジタル化")).toBeNull();
    expect(screen.queryByText("新しいアカウントを作成")).toBeNull();
    expect(screen.queryByText(/アカウントをお持ち/)).toBeNull();
  });

  it("3アプリ共通アカウントの案内を出す", async () => {
    await openAt("/ja/login", <AuthEntry />);
    expect(screen.getByText(CROSS_APP)).toBeInTheDocument();
  });

  it("メール・パスワードの入力欄は入口に無い (メール画面へ分ける)", async () => {
    const { container } = await openAt("/ja/login", <AuthEntry />);
    expect(container.querySelector('input[type="password"]')).toBeNull();
    expect(container.querySelector('input[type="email"]')).toBeNull();
  });

  it("ボタンは Apple → Google → メールの順で、文言は「〜で続ける」。Apple は web では常に出す", async () => {
    await openAt("/ja/login", <AuthEntry />);
    expect(appleButton()).toHaveTextContent(LABEL.apple);
    expect(googleButton()).toHaveTextContent(LABEL.google);
    expect(emailButton()).toHaveTextContent(LABEL.email);
    const order = [appleButton(), googleButton(), emailButton()];
    for (let i = 0; i < order.length - 1; i++) {
      // 前の要素の後ろに次の要素がある
      expect(order[i]!.compareDocumentPosition(order[i + 1]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });

  it("規約とプライバシーポリシーへの同意文があり、ロケール付きのページへリンクする", async () => {
    await openAt("/ja/login", <AuthEntry />);
    expect(screen.getByRole("link", { name: ja.auth.terms })).toHaveAttribute("href", "/ja/terms");
    expect(screen.getByRole("link", { name: ja.auth.privacy })).toHaveAttribute("href", "/ja/privacy");
  });

  it("en で開くと英語の文言になる (ja の文字列が漏れない)", async () => {
    await openAt("/en/login", <AuthEntry />, "en");
    // タイトルはアプリ名 (ブランド名) なので en でも同じ
    expect(screen.getByRole("heading")).toHaveTextContent(TITLE);
    expect(screen.queryByText(CROSS_APP)).toBeNull();
    expect(screen.queryByText(LABEL.email)).toBeNull();
    // キー名がそのまま出ていない
    expect(document.body.textContent).not.toMatch(/auth\.entry\./);
  });
});

describe("Apple・Google (成功条件 3・14)", () => {
  it.each([
    ["apple", appleButton],
    ["google", googleButton],
  ] as const)("%s を押すと signInWithOAuth を1回呼び、callback に login_method を載せる", async (provider, button) => {
    await openAt("/ja/login", <AuthEntry />);
    fireEvent.click(button());
    await waitFor(() => expect(authApi.signInWithOAuth).toHaveBeenCalledTimes(1));
    const arg = authApi.signInWithOAuth.mock.calls[0]?.[0] as { provider: string; options?: { redirectTo?: string } };
    expect(arg.provider).toBe(provider);
    const url = new URL(String(arg.options?.redirectTo));
    expect(url.origin).toBe(ORIGIN);
    expect(url.pathname).toBe("/api/auth/callback");
    expect(url.searchParams.get("login_method")).toBe(provider);
    expect(url.searchParams.get("redirect_to")).toBeNull();
  });

  it.each([
    ["apple", appleButton],
    ["google", googleButton],
  ] as const)("redirect_to 付きで来たら、%s の callback に redirect_to を載せる", async (_p, button) => {
    await openAt(`/ja/login?redirect_to=${encodeURIComponent("/ja?tab=result")}`, <AuthEntry />);
    fireEvent.click(button());
    await waitFor(() => expect(authApi.signInWithOAuth).toHaveBeenCalledTimes(1));
    const arg = authApi.signInWithOAuth.mock.calls[0]?.[0] as { options?: { redirectTo?: string } };
    expect(new URL(String(arg.options?.redirectTo)).searchParams.get("redirect_to")).toBe("/ja?tab=result");
  });

  it.each(UNSAFE_REDIRECTS)("%s は callback に載せない (載せるなら既定の /ja)", async (_label, value) => {
    await openAt(`/ja/login?redirect_to=${encodeURIComponent(value)}`, <AuthEntry />);
    fireEvent.click(googleButton());
    await waitFor(() => expect(authApi.signInWithOAuth).toHaveBeenCalledTimes(1));
    const arg = authApi.signInWithOAuth.mock.calls[0]?.[0] as { options?: { redirectTo?: string } };
    const url = new URL(String(arg.options?.redirectTo));
    expect(url.origin).toBe(ORIGIN);
    const carried = url.searchParams.get("redirect_to");
    expect(carried === null || carried === "/ja").toBe(true);
  });

  it("Google の処理中は Apple とメールを押せない (1つの処理中は他を押せない)", async () => {
    authApi.signInWithOAuth.mockReturnValue(new Promise(() => {}));
    await openAt("/ja/login", <AuthEntry />);
    fireEvent.click(googleButton());
    await waitFor(() => expect(isInert(appleButton())).toBe(true));
    expect(isInert(emailButton())).toBe(true);
    fireEvent.click(appleButton());
    expect(authApi.signInWithOAuth).toHaveBeenCalledTimes(1);
  });

  it("Google が失敗したら「Googleログインに失敗しました」を出し、もう一度押せる", async () => {
    authApi.signInWithOAuth.mockResolvedValueOnce({ data: {}, error: new Error("provider down") });
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    await openAt("/ja/login", <AuthEntry />);
    fireEvent.click(googleButton());
    expect(await screen.findByText(ja.auth.googleLoginFailed)).toBeInTheDocument();
    expect(isInert(googleButton())).toBe(false);
    expect(isInert(emailButton())).toBe(false);
    fireEvent.click(googleButton());
    await waitFor(() => expect(authApi.signInWithOAuth).toHaveBeenCalledTimes(2));
    consoleError.mockRestore();
  });

  it("Apple が失敗したら「Appleログインに失敗しました」を出す", async () => {
    authApi.signInWithOAuth.mockResolvedValueOnce({ data: {}, error: new Error("provider down") });
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    await openAt("/ja/login", <AuthEntry />);
    fireEvent.click(appleButton());
    expect(await screen.findByText(ja.auth.appleLoginFailed)).toBeInTheDocument();
    consoleError.mockRestore();
  });
});

describe("メールアドレスで続ける (成功条件 4・14)", () => {
  it("/ja/login/email へ進む (push またはリンク。replace ではない)", async () => {
    await openAt("/ja/login", <AuthEntry />);
    const dest = new URL(destinationOf(emailButton(), (el) => fireEvent.click(el)), ORIGIN);
    expect(dest.pathname).toBe("/ja/login/email");
    expect(dest.searchParams.get("redirect_to")).toBeNull();
  });

  it("en の入口からは /en/login/email へ進む", async () => {
    await openAt("/en/login", <AuthEntry />, "en");
    const dest = new URL(destinationOf(emailButton(), (el) => fireEvent.click(el)), ORIGIN);
    expect(dest.pathname).toBe("/en/login/email");
  });

  it("redirect_to 付きで来たら、メール画面へ redirect_to を引き継ぐ", async () => {
    await openAt(`/ja/login?redirect_to=${encodeURIComponent("/ja?tab=result")}`, <AuthEntry />);
    const dest = new URL(destinationOf(emailButton(), (el) => fireEvent.click(el)), ORIGIN);
    expect(dest.pathname).toBe("/ja/login/email");
    expect(dest.searchParams.get("redirect_to")).toBe("/ja?tab=result");
  });

  it("メールで進んでも Supabase の認証は呼ばない", async () => {
    await openAt("/ja/login", <AuthEntry />);
    destinationOf(emailButton(), (el) => fireEvent.click(el));
    expect(authApi.signInWithOAuth).not.toHaveBeenCalled();
    expect(authApi.signInWithPassword).not.toHaveBeenCalled();
    expect(authApi.signUp).not.toHaveBeenCalled();
  });
});

describe("直近で利用 (成功条件 10)", () => {
  it("記録が無ければラベルを出さない", async () => {
    await openAt("/ja/login", <AuthEntry />);
    expect(screen.queryByText(LAST_USED)).toBeNull();
  });

  it.each([
    ["apple", "apple-signin-button"],
    ["google", "google-signin-button"],
    ["email", "email-continue-button"],
  ])("%s が記録されていればそのボタンにだけ付き、aria-describedby で読み上げに含まれる", async (method, testId) => {
    setLastUsedCookie(method);
    await openAt("/ja/login", <AuthEntry />);
    const badges = await screen.findAllByText(LAST_USED);
    expect(badges).toHaveLength(1);
    const badge = badges[0]!;
    expect(badge).toHaveAttribute("aria-hidden", "true");
    const target = screen.getByTestId(testId);
    expect(target).toHaveAttribute("aria-describedby", badge.id);
    for (const other of ["apple-signin-button", "google-signin-button", "email-continue-button"].filter((id) => id !== testId)) {
      expect(screen.getByTestId(other)).not.toHaveAttribute("aria-describedby");
    }
  });

  it("不正な値が記録されていても何も付けない", async () => {
    setLastUsedCookie("github");
    await openAt("/ja/login", <AuthEntry />);
    expect(screen.queryByText(LAST_USED)).toBeNull();
  });
});

describe("callback からのエラー表示 (今の出し方のまま)", () => {
  it.each([
    ["otp_expired", ja.auth.expiredOtp],
    ["otp_disabled", ja.auth.invalidOtp],
    ["auth_failed", ja.auth.loginFailed],
    ["session_creation_failed", ja.auth.loginFailed],
  ])("?error=%s で「%s」を出す", async (code, message) => {
    await openAt(`/ja/login?error=${code}`, <AuthEntry />);
    expect(screen.getByText(message)).toBeInTheDocument();
  });

  // F7-2 (2026-12 セキュリティ修正): 保護者アカウントを締め出したときの理由
  it("?error=guardian_not_allowed で保護者アカウントは使えない理由 (auth.guardianNotAllowed.description) を出し、汎用の「ログインに失敗」は出さない", async () => {
    const guardian = (ja.auth as Record<string, unknown>).guardianNotAllowed as
      | { title?: string; description?: string }
      | undefined;
    expect(guardian?.description, "ja.auth.guardianNotAllowed.description が未定義").toEqual(expect.any(String));
    await openAt("/ja/login?error=guardian_not_allowed", <AuthEntry />);
    expect(screen.getByRole("alert").textContent).toContain(guardian!.description!);
    expect(screen.queryByText(ja.auth.loginFailed)).toBeNull();
  });

  it("?error=guardian_not_allowed でも3つのボタンは押せる (別のアカウントでログインし直せる)", async () => {
    await openAt("/ja/login?error=guardian_not_allowed", <AuthEntry />);
    expect(isInert(appleButton())).toBe(false);
    expect(isInert(googleButton())).toBe(false);
    expect(isInert(emailButton())).toBe(false);
  });

  it("エラーが無ければ何も出さない", async () => {
    await openAt("/ja/login", <AuthEntry />);
    expect(screen.queryByText(ja.auth.loginFailed)).toBeNull();
  });

  it("エラーが出ていても3つのボタンは押せる", async () => {
    await openAt("/ja/login?error=auth_failed", <AuthEntry />);
    expect(screen.getByText(ja.auth.loginFailed)).toBeInTheDocument();
    expect(isInert(appleButton())).toBe(false);
    expect(isInert(googleButton())).toBe(false);
    expect(isInert(emailButton())).toBe(false);
    expect(router.replace).not.toHaveBeenCalled();
  });
});
