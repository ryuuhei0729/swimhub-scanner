/**
 * scanner web のメール画面 `/[locale]/login/email` (EmailAuthForm)。Sprint Contract swim-hub/docs/specs/auth-entry.md
 * 2-2 と 5 の 4〜9・14。旧 LoginForm.redirectTo のメールの観点はここへ移した。
 *
 * 本物の AuthProvider と本物の ja の文言で描画し、Supabase クライアントだけを差し替える (authHarness)。
 * 空欄・形式違いは今のログインと同じくブラウザの検証 (required / type=email) で止まる前提で、
 * 「Supabase を呼ばない」ことを確かめる (jsdom も required の送信を止める)。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import {
  authApi,
  cleanupLocation,
  destinationOf,
  ja,
  openAt,
  ORIGIN,
  resetAuthApi,
  router,
  UNSAFE_REDIRECTS,
} from "./authHarness";
import { EmailAuthForm } from "../EmailAuthForm";

const TITLE = "メールアドレスで続ける";
const TAB = { login: "ログイン", signup: "新規登録" } as const;
const SUBMIT = { login: "ログイン", signup: "アカウントを作成" } as const;
const ALREADY_REGISTERED = /このメールアドレスは既に登録されています/;
const EMAIL = "taro@example.com";
const STRONG = "Passw0rd!";

let consoleError: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  resetAuthApi();
  consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  consoleError.mockRestore();
  cleanupLocation();
});

const open = (path = "/ja/login/email") => openAt(path, <EmailAuthForm />);

const tab = (name: keyof typeof TAB) => screen.getByRole("tab", { name: TAB[name] });
const emailInput = () => screen.getByLabelText(ja.auth.emailLabel) as HTMLInputElement;
const passwordInput = () => screen.getByLabelText(ja.auth.passwordLabel) as HTMLInputElement;
const nameInput = () => screen.getByLabelText(ja.auth.nameLabel) as HTMLInputElement;
const submit = () => screen.getByTestId("email-submit-button") as HTMLButtonElement;

function type(el: HTMLInputElement, value: string) {
  fireEvent.change(el, { target: { value } });
}

async function login(email = EMAIL, password = STRONG) {
  type(emailInput(), email);
  type(passwordInput(), password);
  fireEvent.click(submit());
}

async function signup(name = "山田太郎", email = EMAIL, password = STRONG) {
  fireEvent.click(tab("signup"));
  type(nameInput(), name);
  type(emailInput(), email);
  type(passwordInput(), password);
  fireEvent.click(submit());
}

describe("画面の作り (成功条件 4)", () => {
  it("タイトルは「メールアドレスで続ける」", async () => {
    await open();
    expect(screen.getByRole("heading", { name: TITLE })).toBeInTheDocument();
  });

  it("上部に「ログイン | 新規登録」のタブがあり、最初はログインが選ばれている", async () => {
    await open();
    const list = screen.getByRole("tablist");
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((t) => t.textContent)).toEqual([TAB.login, TAB.signup]);
    for (const t of tabs) expect(list).toContainElement(t);
    expect(tab("login")).toHaveAttribute("aria-selected", "true");
    expect(tab("signup")).toHaveAttribute("aria-selected", "false");
    expect(submit()).toHaveTextContent(SUBMIT.login);
    expect(screen.queryByLabelText(ja.auth.nameLabel)).toBeNull();
  });

  it("新規登録を押すと選択が移り、名前の欄と送信「アカウントを作成」が出る", async () => {
    await open();
    fireEvent.click(tab("signup"));
    expect(tab("signup")).toHaveAttribute("aria-selected", "true");
    expect(tab("login")).toHaveAttribute("aria-selected", "false");
    expect(nameInput()).toBeInTheDocument();
    expect(submit()).toHaveTextContent(SUBMIT.signup);
  });

  it("入口へ戻るリンク (またはボタン) があり、/ja/login へ戻る", async () => {
    await open();
    const back = screen.getByTestId("email-auth-back-button");
    const dest = new URL(destinationOf(back, (el) => fireEvent.click(el)), ORIGIN);
    expect(dest.pathname).toBe("/ja/login");
  });

  it("Apple・Google のボタンと「直近で利用」はメール画面には無い (入口に置く)", async () => {
    document.cookie = "swimhub_last_login_method=email; Path=/";
    await open();
    expect(screen.queryByTestId("google-signin-button")).toBeNull();
    expect(screen.queryByTestId("apple-signin-button")).toBeNull();
    expect(screen.queryByText(ja.auth.loginMethod.lastUsed)).toBeNull();
  });
});

describe("切り替え (成功条件 5)", () => {
  it("ログイン側で入れたメールアドレスは新規登録側に残り、パスワードは消える", async () => {
    await open();
    type(emailInput(), EMAIL);
    type(passwordInput(), STRONG);
    fireEvent.click(tab("signup"));
    expect(emailInput().value).toBe(EMAIL);
    expect(passwordInput().value).toBe("");
  });

  it("新規登録側で入れたメールアドレスはログイン側に残り、パスワードは消える", async () => {
    await open();
    fireEvent.click(tab("signup"));
    type(emailInput(), "hanako@example.com");
    type(passwordInput(), STRONG);
    fireEvent.click(tab("login"));
    expect(emailInput().value).toBe("hanako@example.com");
    expect(passwordInput().value).toBe("");
  });

  it("エラー表示は切り替えると消える", async () => {
    authApi.signInWithPassword.mockResolvedValue({ data: {}, error: new Error("Invalid login credentials") });
    await open();
    await login();
    expect(await screen.findByText(ja.auth.invalidCredentials)).toBeInTheDocument();
    fireEvent.click(tab("signup"));
    expect(screen.queryByText(ja.auth.invalidCredentials)).toBeNull();
    fireEvent.click(tab("login"));
    expect(screen.queryByText(ja.auth.invalidCredentials)).toBeNull();
    expect(emailInput().value).toBe(EMAIL);
  });

  it("切り替えても Supabase は呼ばない", async () => {
    await open();
    type(emailInput(), EMAIL);
    fireEvent.click(tab("signup"));
    fireEvent.click(tab("login"));
    expect(authApi.signInWithPassword).not.toHaveBeenCalled();
    expect(authApi.signUp).not.toHaveBeenCalled();
  });
});

describe("ログイン側 (成功条件 6・14)", () => {
  it("正しい組でログインすると signInWithPassword を入力どおりに呼び、/ja へ進む", async () => {
    await open();
    await login();
    await waitFor(() => expect(authApi.signInWithPassword).toHaveBeenCalledTimes(1));
    expect(authApi.signInWithPassword).toHaveBeenCalledWith({ email: EMAIL, password: STRONG });
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/ja"));
  });

  it("ログインに成功したら「直近で利用」に email を記録する", async () => {
    await open();
    await login();
    await waitFor(() => expect(router.push).toHaveBeenCalled());
    expect(document.cookie).toContain("swimhub_last_login_method=email");
  });

  it.each([["/ja"], ["/en"], ["/ja?tab=result"]])("redirect_to=%s を持って来たら、ログイン後にそこへ戻る", async (path) => {
    await open(`/ja/login/email?redirect_to=${encodeURIComponent(path)}`);
    await login();
    await waitFor(() => expect(router.push).toHaveBeenCalledTimes(1));
    expect(router.push).toHaveBeenCalledWith(path);
  });

  it.each(UNSAFE_REDIRECTS)("%s は使わず /ja", async (_label, value) => {
    await open(`/ja/login/email?redirect_to=${encodeURIComponent(value)}`);
    await login();
    await waitFor(() => expect(router.push).toHaveBeenCalledTimes(1));
    expect(router.push).toHaveBeenCalledWith("/ja");
  });

  it("新規登録側へ切り替えて戻っても redirect_to は残る", async () => {
    await open(`/ja/login/email?redirect_to=${encodeURIComponent("/ja?tab=result")}`);
    fireEvent.click(tab("signup"));
    fireEvent.click(tab("login"));
    await login();
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/ja?tab=result"));
  });

  it("空のまま押しても Supabase を呼ばない", async () => {
    await open();
    fireEvent.click(submit());
    await new Promise((r) => setTimeout(r, 0));
    expect(authApi.signInWithPassword).not.toHaveBeenCalled();
  });

  it("パスワードが空なら Supabase を呼ばない", async () => {
    await open();
    type(emailInput(), EMAIL);
    fireEvent.click(submit());
    await new Promise((r) => setTimeout(r, 0));
    expect(authApi.signInWithPassword).not.toHaveBeenCalled();
  });

  it("メールアドレスの形式が違えば Supabase を呼ばない", async () => {
    await open();
    await login("taro", STRONG);
    await new Promise((r) => setTimeout(r, 0));
    expect(authApi.signInWithPassword).not.toHaveBeenCalled();
  });

  it("誤った組なら「メールアドレスまたはパスワードが正しくありません。」を出し、遷移せず、もう一度押せる", async () => {
    authApi.signInWithPassword.mockResolvedValue({ data: {}, error: new Error("Invalid login credentials") });
    await open();
    await login();
    expect(await screen.findByText(ja.auth.invalidCredentials)).toBeInTheDocument();
    expect(router.push).not.toHaveBeenCalled();
    expect(submit()).not.toBeDisabled();
    fireEvent.click(submit());
    await waitFor(() => expect(authApi.signInWithPassword).toHaveBeenCalledTimes(2));
  });

  it("通信エラーなら「メールログインに失敗しました」を出し、もう一度押せる", async () => {
    authApi.signInWithPassword.mockRejectedValue(new TypeError("Failed to fetch"));
    await open();
    await login();
    expect(await screen.findByText(ja.auth.emailLoginFailed)).toBeInTheDocument();
    expect(router.push).not.toHaveBeenCalled();
    expect(submit()).not.toBeDisabled();
  });

  it("処理中は送信ボタンを押せない", async () => {
    authApi.signInWithPassword.mockReturnValue(new Promise(() => {}));
    await open();
    await login();
    await waitFor(() => expect(submit()).toBeDisabled());
    fireEvent.click(submit());
    expect(authApi.signInWithPassword).toHaveBeenCalledTimes(1);
  });
});

describe("パスワードをお忘れですか？ (Contract 2-3)", () => {
  it("ログイン側にあり、入力済みのメールアドレスを ?email= で引き継いで /ja/reset-password へ進む", async () => {
    await open();
    type(emailInput(), EMAIL);
    const link = screen.getByTestId("forgot-password-link");
    const dest = new URL(destinationOf(link, (el) => fireEvent.click(el)), ORIGIN);
    expect(dest.pathname).toBe("/ja/reset-password");
    expect(dest.searchParams.get("email")).toBe(EMAIL);
  });

  it("メールアドレスが空なら email を付けずに進む", async () => {
    await open();
    const link = screen.getByTestId("forgot-password-link");
    const dest = new URL(destinationOf(link, (el) => fireEvent.click(el)), ORIGIN);
    expect(dest.pathname).toBe("/ja/reset-password");
    expect(dest.searchParams.get("email") ?? "").toBe("");
  });

  it("新規登録側には無い", async () => {
    await open();
    fireEvent.click(tab("signup"));
    expect(screen.queryByTestId("forgot-password-link")).toBeNull();
  });
});

describe("新規登録側 (成功条件 7・8・9)", () => {
  it("項目は名前・メールアドレス・パスワードで、パスワードの条件を6文字以上から一覧で出す (8文字ではない)", async () => {
    await open();
    fireEvent.click(tab("signup"));
    expect(nameInput()).toBeInTheDocument();
    expect(emailInput()).toBeInTheDocument();
    expect(passwordInput()).toBeInTheDocument();
    for (const key of ["minLength", "lowercase", "uppercase", "digit", "symbol"] as const) {
      expect(screen.getByText(ja.auth.passwordRequirements[key])).toBeInTheDocument();
    }
    expect(ja.auth.passwordRequirements.minLength).toBe("6文字以上");
    expect(screen.queryByText(/8文字/)).toBeNull();
  });

  it("規約とプライバシーポリシーへの同意文がある", async () => {
    await open();
    fireEvent.click(tab("signup"));
    expect(screen.getByRole("link", { name: ja.auth.terms })).toHaveAttribute("href", "/ja/terms");
    expect(screen.getByRole("link", { name: ja.auth.privacy })).toHaveAttribute("href", "/ja/privacy");
  });

  it("送信すると signUp を入力どおりに呼ぶ (名前は前後の空白を落とし、確認メールは callback へ)", async () => {
    await open();
    await signup("  山田太郎 ");
    await waitFor(() => expect(authApi.signUp).toHaveBeenCalledTimes(1));
    const arg = authApi.signUp.mock.calls[0]?.[0] as {
      email: string;
      password: string;
      options?: { data?: { name?: string }; emailRedirectTo?: string };
    };
    expect(arg.email).toBe(EMAIL);
    expect(arg.password).toBe(STRONG);
    expect(arg.options?.data?.name).toBe("山田太郎");
    expect(arg.options?.emailRedirectTo).toBe(`${ORIGIN}/api/auth/callback`);
  });

  it("6文字ちょうどの条件を満たすパスワードは通る (境界)", async () => {
    await open();
    await signup("山田太郎", EMAIL, "Ab1!xy");
    await waitFor(() => expect(authApi.signUp).toHaveBeenCalledTimes(1));
  });

  it("5文字のパスワードでは signUp を呼ばない (境界)", async () => {
    await open();
    await signup("山田太郎", EMAIL, "Ab1!x");
    await new Promise((r) => setTimeout(r, 0));
    expect(authApi.signUp).not.toHaveBeenCalled();
  });

  it.each([
    ["小文字が無い", "ABCDE1!", ja.auth.passwordMissingLowercase],
    ["大文字が無い", "abcde1!", ja.auth.passwordMissingUppercase],
    ["数字が無い", "Abcdef!", ja.auth.passwordMissingDigit],
    ["記号が無い", "Abcdef1", ja.auth.passwordMissingSymbol],
  ])("%s パスワード (%s) はその旨のエラーを出し、signUp を呼ばない", async (_label, password, message) => {
    await open();
    await signup("山田太郎", EMAIL, password);
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(authApi.signUp).not.toHaveBeenCalled();
  });

  it("名前が空白だけなら signUp を呼ばない", async () => {
    await open();
    await signup("   ");
    await new Promise((r) => setTimeout(r, 0));
    expect(authApi.signUp).not.toHaveBeenCalled();
  });

  it("送信に成功したら確認メールの案内を出す", async () => {
    await open();
    await signup();
    const sent = await screen.findByTestId("signup-confirm-sent");
    expect(sent).toHaveTextContent(ja.auth.confirmEmailSent);
    expect(sent).toHaveTextContent(ja.auth.confirmEmailDesc);
  });

  it("「ログインに戻る」を押すと、ログイン側がメールアドレス入力済み・パスワード空で開く", async () => {
    await open();
    await signup();
    await screen.findByTestId("signup-confirm-sent");
    const back = screen.getByRole("button", { name: "ログインに戻る" });
    fireEvent.click(back);
    expect(screen.queryByTestId("signup-confirm-sent")).toBeNull();
    expect(tab("login")).toHaveAttribute("aria-selected", "true");
    expect(emailInput().value).toBe(EMAIL);
    expect(passwordInput().value).toBe("");
    expect(submit()).toHaveTextContent(SUBMIT.login);
  });

  it("登録済みのメール (identities が空) なら「このメールアドレスは既に登録されています」を出し、確認メールの案内は出さない", async () => {
    authApi.signUp.mockResolvedValue({
      data: { user: { id: "existing", identities: [] }, session: null },
      error: null,
    });
    await open();
    await signup();
    expect(await screen.findByText(ALREADY_REGISTERED)).toBeInTheDocument();
    expect(screen.queryByTestId("signup-confirm-sent")).toBeNull();
  });

  it("identities が無い (undefined) 応答も登録済みとして扱う", async () => {
    authApi.signUp.mockResolvedValue({ data: { user: { id: "existing" }, session: null }, error: null });
    await open();
    await signup();
    expect(await screen.findByText(ALREADY_REGISTERED)).toBeInTheDocument();
    expect(screen.queryByTestId("signup-confirm-sent")).toBeNull();
  });

  it("Supabase が User already registered を返したときも「既に登録されています」", async () => {
    authApi.signUp.mockResolvedValue({ data: { user: null, session: null }, error: new Error("User already registered") });
    await open();
    await signup();
    expect(await screen.findByText(ALREADY_REGISTERED)).toBeInTheDocument();
  });

  it("通信エラーなら「アカウント作成に失敗しました」を出し、もう一度押せる", async () => {
    authApi.signUp.mockRejectedValue(new TypeError("Failed to fetch"));
    await open();
    await signup();
    expect(await screen.findByText(ja.auth.signUpFailed)).toBeInTheDocument();
    expect(screen.queryByTestId("signup-confirm-sent")).toBeNull();
    expect(submit()).not.toBeDisabled();
    fireEvent.click(submit());
    await waitFor(() => expect(authApi.signUp).toHaveBeenCalledTimes(2));
  });

  it("新規登録では遷移しない (確認メールを待つ)", async () => {
    await open(`/ja/login/email?redirect_to=${encodeURIComponent("/ja?tab=result")}`);
    await signup();
    await screen.findByTestId("signup-confirm-sent");
    expect(router.push).not.toHaveBeenCalled();
    expect(router.replace).not.toHaveBeenCalled();
  });
});
