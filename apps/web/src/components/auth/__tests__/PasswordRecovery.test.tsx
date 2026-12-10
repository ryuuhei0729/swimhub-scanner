/**
 * scanner web のパスワード再設定 (新設)。Sprint Contract swim-hub/docs/specs/auth-entry.md 2-3 と 5 の 16。
 * - /[locale]/reset-password (ResetPasswordForm): メールを送る。登録の有無にかかわらず同じ「メールを送りました」
 * - /[locale]/update-password (UpdatePasswordForm): recovery のセッションで新しいパスワードを設定してホームへ。
 *   セッションが無ければ入口へ
 * callback の type=recovery の行き先は app/api/auth/callback/route.test.ts、middleware は lib/supabase/__tests__/middleware.test.ts、
 * noindex は src/__tests__/authPages.test.tsx で見る。メールのリンクから実際に設定してログインし直す通しは実機で確かめる。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import {
  authApi,
  authState,
  cleanupLocation,
  destinationOf,
  ja,
  openAt,
  ORIGIN,
  resetAuthApi,
  router,
} from "./authHarness";
import { ResetPasswordForm } from "../ResetPasswordForm";
import { UpdatePasswordForm } from "../UpdatePasswordForm";

const STRONG = "NewPassw0rd!";

let consoleError: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  resetAuthApi();
  consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  consoleError.mockRestore();
  cleanupLocation();
});

const emailInput = () => screen.getByLabelText(ja.auth.emailLabel) as HTMLInputElement;
const passwordInputs = () =>
  Array.from(document.querySelectorAll<HTMLInputElement>('input[type="password"]'));
const submitButton = () => document.querySelector<HTMLButtonElement>('button[type="submit"]')!;

function fillPasswords(value: string) {
  const inputs = passwordInputs();
  expect(inputs.length).toBeGreaterThanOrEqual(1);
  for (const input of inputs) fireEvent.change(input, { target: { value } });
}

/** router.push か replace のどちらかで path へ進んだか */
function navigatedTo(path: string): boolean {
  return [...router.push.mock.calls, ...router.replace.mock.calls].some((c) => c[0] === path);
}

// ---------------------------------------------------------------------------
// reset-password
// ---------------------------------------------------------------------------

describe("/reset-password: 再設定メールを送る", () => {
  it("?email= で来たらメールアドレスが入力済み", async () => {
    await openAt(`/ja/reset-password?email=${encodeURIComponent("taro@example.com")}`, <ResetPasswordForm />);
    expect(emailInput().value).toBe("taro@example.com");
  });

  it("?email= が無ければ空", async () => {
    await openAt("/ja/reset-password", <ResetPasswordForm />);
    expect(emailInput().value).toBe("");
  });

  it("送ると resetPasswordForEmail を入力のメールアドレスで呼ぶ。戻り先はクエリの無い /api/auth/callback", async () => {
    // メールテンプレートが {{ .RedirectTo }}?token_hash=...&type=recovery を組み立てるので、
    // クエリ付きの URL を渡すと ? が重複してリンクが壊れる (swim-hub の AuthProvider と同じ)
    await openAt(`/ja/reset-password?email=${encodeURIComponent("taro@example.com")}`, <ResetPasswordForm />);
    fireEvent.click(submitButton());
    await waitFor(() => expect(authApi.resetPasswordForEmail).toHaveBeenCalledTimes(1));
    expect(authApi.resetPasswordForEmail).toHaveBeenCalledWith("taro@example.com", {
      redirectTo: `${ORIGIN}/api/auth/callback`,
    });
  });

  it("送れたら「メールを送りました」を出し、入力欄と送信ボタンを隠す", async () => {
    await openAt("/ja/reset-password", <ResetPasswordForm />);
    fireEvent.change(emailInput(), { target: { value: "taro@example.com" } });
    fireEvent.click(submitButton());
    expect(await screen.findByTestId("reset-password-sent")).toBeInTheDocument();
    expect(screen.queryByLabelText(ja.auth.emailLabel)).toBeNull();
  });

  it("登録の無いメールアドレスでも同じ表示 (Supabase は成功で返す)", async () => {
    await openAt("/ja/reset-password", <ResetPasswordForm />);
    fireEvent.change(emailInput(), { target: { value: "registered@example.com" } });
    fireEvent.click(submitButton());
    const first = (await screen.findByTestId("reset-password-sent")).textContent;
    cleanup();

    await openAt("/ja/reset-password", <ResetPasswordForm />);
    fireEvent.change(emailInput(), { target: { value: "nobody@example.com" } });
    fireEvent.click(submitButton());
    const second = (await screen.findByTestId("reset-password-sent")).textContent;
    expect(second).toBe(first);
    expect(second).not.toContain("nobody@example.com");
  });

  it("空のまま・形式違いでは送らない", async () => {
    await openAt("/ja/reset-password", <ResetPasswordForm />);
    fireEvent.click(submitButton());
    fireEvent.change(emailInput(), { target: { value: "taro" } });
    fireEvent.click(submitButton());
    await new Promise((r) => setTimeout(r, 0));
    expect(authApi.resetPasswordForEmail).not.toHaveBeenCalled();
    expect(screen.queryByTestId("reset-password-sent")).toBeNull();
  });

  it("送信に失敗 (レート制限・通信エラー) したら送ったことにせず、もう一度押せる", async () => {
    authApi.resetPasswordForEmail.mockResolvedValueOnce({ data: null, error: new Error("rate limit exceeded") });
    await openAt("/ja/reset-password", <ResetPasswordForm />);
    fireEvent.change(emailInput(), { target: { value: "taro@example.com" } });
    fireEvent.click(submitButton());
    await waitFor(() => expect(authApi.resetPasswordForEmail).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(submitButton()).not.toBeDisabled());
    expect(screen.queryByTestId("reset-password-sent")).toBeNull();
    expect(screen.getByRole("alert")).toBeInTheDocument();
    fireEvent.click(submitButton());
    await waitFor(() => expect(authApi.resetPasswordForEmail).toHaveBeenCalledTimes(2));
  });

  it("メール画面 (ログイン側) へ戻れる", async () => {
    await openAt("/ja/reset-password", <ResetPasswordForm />);
    const back = screen.getByTestId("reset-password-back-link");
    const dest = new URL(destinationOf(back, (el) => fireEvent.click(el)), ORIGIN);
    expect(dest.pathname).toBe("/ja/login/email");
  });
});

// ---------------------------------------------------------------------------
// update-password
// ---------------------------------------------------------------------------

const RECOVERY_USER = { id: "user-1", email: "taro@example.com" };

describe("/update-password: 新しいパスワードを設定する", () => {
  it("recovery のセッションが無い (未ログイン) なら入口 /ja/login へ送り、フォームを出さない", async () => {
    authState.user = null;
    await openAt("/ja/update-password", <UpdatePasswordForm />);
    await waitFor(() => expect(navigatedTo("/ja/login")).toBe(true));
    expect(passwordInputs()).toHaveLength(0);
    expect(authApi.updateUser).not.toHaveBeenCalled();
  });

  it("en なら /en/login へ送る", async () => {
    authState.user = null;
    await openAt("/en/update-password", <UpdatePasswordForm />, "en");
    await waitFor(() => expect(navigatedTo("/en/login")).toBe(true));
  });

  it("セッションの読み込み中は入口へ送らない", async () => {
    authState.user = null;
    authState.loading = true;
    await openAt("/ja/update-password", <UpdatePasswordForm />);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(navigatedTo("/ja/login")).toBe(false);
  });

  it("セッションがあればフォームと、今の条件 (6文字以上・大文字・小文字・数字・記号) の一覧を出す", async () => {
    authState.user = RECOVERY_USER;
    await openAt("/ja/update-password", <UpdatePasswordForm />);
    await waitFor(() => expect(passwordInputs().length).toBeGreaterThanOrEqual(1));
    for (const key of ["minLength", "lowercase", "uppercase", "digit", "symbol"] as const) {
      expect(screen.getByText(ja.auth.passwordRequirements[key])).toBeInTheDocument();
    }
    expect(navigatedTo("/ja/login")).toBe(false);
  });

  it("条件を満たすパスワードで updateUser({ password }) を呼び、ホーム /ja へ進む", async () => {
    authState.user = RECOVERY_USER;
    await openAt("/ja/update-password", <UpdatePasswordForm />);
    await waitFor(() => expect(passwordInputs().length).toBeGreaterThanOrEqual(1));
    fillPasswords(STRONG);
    fireEvent.click(submitButton());
    await waitFor(() => expect(authApi.updateUser).toHaveBeenCalledTimes(1));
    expect(authApi.updateUser).toHaveBeenCalledWith({ password: STRONG });
    await waitFor(() => expect(navigatedTo("/ja")).toBe(true));
  });

  it("6文字ちょうどで条件を満たせば通る (境界)", async () => {
    authState.user = RECOVERY_USER;
    await openAt("/ja/update-password", <UpdatePasswordForm />);
    await waitFor(() => expect(passwordInputs().length).toBeGreaterThanOrEqual(1));
    fillPasswords("Ab1!xy");
    fireEvent.click(submitButton());
    await waitFor(() => expect(authApi.updateUser).toHaveBeenCalledWith({ password: "Ab1!xy" }));
  });

  it.each([
    ["5文字", "Ab1!x"],
    ["小文字が無い", "ABCDE1!"],
    ["大文字が無い", "abcde1!"],
    ["数字が無い", "Abcdef!"],
    ["記号が無い", "Abcdef1"],
    ["空", ""],
  ])("%s のパスワードでは updateUser を呼ばない", async (_label, password) => {
    authState.user = RECOVERY_USER;
    await openAt("/ja/update-password", <UpdatePasswordForm />);
    await waitFor(() => expect(passwordInputs().length).toBeGreaterThanOrEqual(1));
    fillPasswords(password);
    fireEvent.click(submitButton());
    await new Promise((r) => setTimeout(r, 0));
    expect(authApi.updateUser).not.toHaveBeenCalled();
    expect(navigatedTo("/ja")).toBe(false);
  });

  it("updateUser が失敗したらエラーを出して留まり、もう一度押せる", async () => {
    authState.user = RECOVERY_USER;
    authApi.updateUser.mockResolvedValueOnce({ data: { user: null }, error: new Error("network") });
    await openAt("/ja/update-password", <UpdatePasswordForm />);
    await waitFor(() => expect(passwordInputs().length).toBeGreaterThanOrEqual(1));
    fillPasswords(STRONG);
    fireEvent.click(submitButton());
    await waitFor(() => expect(authApi.updateUser).toHaveBeenCalledTimes(1));
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(navigatedTo("/ja")).toBe(false);
    await waitFor(() => expect(submitButton()).not.toBeDisabled());
    fireEvent.click(submitButton());
    await waitFor(() => expect(authApi.updateUser).toHaveBeenCalledTimes(2));
  });
});
