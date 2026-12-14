/**
 * scanner mobile の入口 (app/(auth)/get-started.tsx) とメール画面 (app/(auth)/email.tsx)。
 * Sprint Contract swim-hub/docs/specs/auth-entry.md 2-1・2-2 と 5 の 1〜10・12。
 * 旧 getStartedBackButton.test.tsx (戻るボタン・ゲストのボタンが無い) と loginMethodLastUsed.test.tsx (直近で利用) の観点はここへ移した。
 *
 * - 文言は react-i18next をモックせず、本物の ja (@swimhub-scanner/i18n) を通す。期待値は Contract の文字列か ja から引く
 * - 本物の AuthProvider を通し、Supabase クライアント (lib/supabase) と RevenueCat だけを差し替える。
 *   登録済みのメール (identities が空) → 「既に登録されています」は AuthProvider の判定から画面の表示まで通しで見る
 * - Apple・Google はフック (useAppleAuth / useGoogleAuth) を差し替え、「今と同じ関数を呼ぶ」ことと処理中の無効化を見る
 * - 見た目 (並び・バッジの位置)・キーボード・iOS の実機の動きは iOS シミュレータで確かめる
 */
import React from "react";
import { Alert, Linking, Platform } from "react-native";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import i18next from "i18next";
import { I18nextProvider } from "react-i18next";
import { getI18nOptions, i18nResources } from "@swimhub-scanner/i18n";

// ---------------------------------------------------------------------------
// モック
// ---------------------------------------------------------------------------

const mockRouter = {
  push: jest.fn(),
  replace: jest.fn(),
  back: jest.fn(),
  canGoBack: jest.fn(() => false),
  navigate: jest.fn(),
  dismissTo: jest.fn(),
};
jest.mock("expo-router", () => ({
  useRouter: () => mockRouter,
  useSegments: () => ["(auth)"],
  useLocalSearchParams: () => ({}),
}));

type OAuthHookState = {
  loading: boolean;
  error: string | null;
  clearError: jest.Mock;
  isAvailable?: boolean;
};
const mockGoogle: OAuthHookState & { signInWithGoogle: jest.Mock } = {
  signInWithGoogle: jest.fn(),
  loading: false,
  error: null,
  clearError: jest.fn(),
};
const mockApple: OAuthHookState & { signInWithApple: jest.Mock } = {
  signInWithApple: jest.fn(),
  loading: false,
  error: null,
  clearError: jest.fn(),
  isAvailable: true,
};
jest.mock("@/hooks/useGoogleAuth", () => ({ useGoogleAuth: () => mockGoogle }));
jest.mock("@/hooks/useAppleAuth", () => ({ useAppleAuth: () => mockApple }));

const mockAuthApi = {
  onAuthStateChange: jest.fn(() => ({ data: { subscription: { unsubscribe: jest.fn() } } })),
  getSession: jest.fn(() => Promise.resolve({ data: { session: null } })),
  signInWithPassword: jest.fn(),
  signUp: jest.fn(),
  signOut: jest.fn(() => Promise.resolve({ error: null })),
  resetPasswordForEmail: jest.fn(),
  updateUser: jest.fn(),
};
jest.mock("@/lib/supabase", () => ({
  get supabase() {
    return {
      auth: mockAuthApi,
      // F7 (2026-12): ログイン後に AuthProvider が保護者かを判定する。このファイルでは「保護者でない」
      rpc: () => Promise.resolve({ data: false, error: null }),
      from: () => ({
        select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: null, error: null }) }) }),
      }),
    };
  },
  clearMmkvCaches: jest.fn(),
}));

jest.mock("@/lib/revenucat", () => ({
  initRevenueCat: jest.fn(() => Promise.resolve()),
  loginRevenueCat: jest.fn(() => Promise.resolve()),
  logoutRevenueCat: jest.fn(() => Promise.resolve()),
  addCustomerInfoListener: jest.fn(() => () => {}),
  PREMIUM_ENTITLEMENT_ID: "premium",
}));

import { AuthProvider } from "../contexts/AuthProvider";
import GetStartedScreen from "../app/(auth)/get-started";
import EmailAuthScreen from "../app/(auth)/email";

// ---------------------------------------------------------------------------
// 文言と描画
// ---------------------------------------------------------------------------

const ja = i18nResources.ja.translation;
const i18n = i18next.createInstance();
void i18n.init({ ...getI18nOptions("ja"), initAsync: false });

const ENTRY_TITLE = "SwimHub Scanner"; // 入口のタイトルはアプリ名だけ (2026-12-11 に「へようこそ」を外した)
const CROSS_APP = "1つのアカウントで、SwimHub・Scanner・Timer すべてのアプリをご利用いただけます";
const LABEL = { apple: "Appleで続ける", google: "Googleで続ける", email: "メールアドレスで続ける" } as const;
const LAST_USED = "直近で利用";
const EMAIL_TITLE = "メールアドレスで続ける";
const TAB = { login: "ログイン", signup: "新規登録" } as const;
const ALREADY_REGISTERED = /このメールアドレスは既に登録されています/;
const BACK_TO_LOGIN = "ログインに戻る";

const EMAIL = "taro@example.com";
const STRONG = "Passw0rd!";

async function renderScreen(ui: React.ReactElement) {
  await render(
    <I18nextProvider i18n={i18n}>
      <AuthProvider>{ui}</AuthProvider>
    </I18nextProvider>,
  );
  // AuthProvider の初回 getSession を流し切る
  await act(async () => {});
}

const originalOS = Platform.OS;
function setOS(os: "ios" | "android") {
  Object.defineProperty(Platform, "OS", { get: () => os, configurable: true });
}

let alertSpy: jest.SpyInstance;
let openURLSpy: jest.SpyInstance;
let consoleErrorSpy: jest.SpyInstance;

beforeEach(async () => {
  jest.clearAllMocks();
  setOS("ios");
  mockRouter.canGoBack.mockReturnValue(false);
  Object.assign(mockGoogle, { loading: false, error: null });
  Object.assign(mockApple, { loading: false, error: null, isAvailable: true });
  mockAuthApi.signInWithPassword.mockResolvedValue({ data: {}, error: null });
  mockAuthApi.signUp.mockResolvedValue({
    data: { user: { id: "new-user", identities: [{ id: "identity-1" }] }, session: null },
    error: null,
  });
  mockAuthApi.resetPasswordForEmail.mockResolvedValue({ data: {}, error: null });
  await AsyncStorage.clear();
  alertSpy = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  openURLSpy = jest.spyOn(Linking, "openURL").mockResolvedValue(true);
  consoleErrorSpy = jest.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  alertSpy.mockRestore();
  openURLSpy.mockRestore();
  consoleErrorSpy.mockRestore();
});

afterAll(() => {
  setOS(originalOS as "ios" | "android");
});

// ===========================================================================
// 入口 (get-started)
// ===========================================================================

/** 「〜で続ける」のボタンを画面の並び順で返す (読み上げラベルの「直近で利用」は外す) */
function continueButtonLabels(): string[] {
  return screen
    .getAllByRole("button")
    .map((b) => String(b.props.accessibilityLabel ?? ""))
    .map((l) => l.replace(/,\s*直近で利用$/, ""))
    .filter((l) => (Object.values(LABEL) as string[]).includes(l));
}

describe("入口: 表示 (成功条件 1・2・9)", () => {
  it("タイトルはアプリ名「SwimHub Scanner」(common.appName と同じ正式名) だけで、「へようこそ」は付けない", async () => {
    await renderScreen(<GetStartedScreen />);
    expect(screen.getByText(ENTRY_TITLE)).toBeTruthy();
    expect(ENTRY_TITLE).toBe(ja.common.appName);
    expect(screen.queryByText(/へようこそ/)).toBeNull();
  });

  it("「アカウント作成」「ログイン」の題・サブタイトル・行き来のリンクが無い", async () => {
    await renderScreen(<GetStartedScreen />);
    expect(screen.queryByText("アカウント作成")).toBeNull();
    expect(screen.queryByText("ログイン")).toBeNull();
    expect(screen.queryByText(/始めましょう/)).toBeNull();
    expect(screen.queryByText(/アカウントをお持ち/)).toBeNull();
    expect(screen.queryByTestId("get-started-login-link")).toBeNull();
    expect(screen.queryByTestId("get-started-guest-button")).toBeNull();
  });

  it("3アプリ共通アカウントの案内を出す", async () => {
    await renderScreen(<GetStartedScreen />);
    expect(screen.getByText(CROSS_APP)).toBeTruthy();
  });

  it("iOS: ボタンは Apple → Google → メールの順で、文言は「〜で続ける」", async () => {
    await renderScreen(<GetStartedScreen />);
    expect(continueButtonLabels()).toEqual([LABEL.apple, LABEL.google, LABEL.email]);
    expect(screen.getByText(LABEL.apple)).toBeTruthy();
    expect(screen.getByText(LABEL.google)).toBeTruthy();
    expect(screen.getByText(LABEL.email)).toBeTruthy();
  });

  it("Android: Apple は出さず、Google → メールの順 (出す条件は今のまま)", async () => {
    setOS("android");
    mockApple.isAvailable = false;
    await renderScreen(<GetStartedScreen />);
    expect(continueButtonLabels()).toEqual([LABEL.google, LABEL.email]);
    expect(screen.queryByText(LABEL.apple)).toBeNull();
  });

  it("規約とプライバシーポリシーへの同意文があり、押すとそれぞれのページを開く", async () => {
    await renderScreen(<GetStartedScreen />);
    await fireEvent.press(screen.getByText(ja.auth.terms));
    await fireEvent.press(screen.getByText(ja.auth.privacy));
    expect(openURLSpy.mock.calls.map((c) => c[0])).toEqual([
      "https://scanner.swim-hub.app/terms",
      "https://scanner.swim-hub.app/privacy",
    ]);
  });

  it("フックのエラーを入口に出す (今の出し方のまま)", async () => {
    mockGoogle.error = "Googleのエラー";
    await renderScreen(<GetStartedScreen />);
    expect(screen.getByText("Googleのエラー")).toBeTruthy();
  });
});

describe("入口: Apple・Google (成功条件 3)", () => {
  it("Apple を押すと signInWithApple を1回呼ぶ (Google は呼ばない)", async () => {
    await renderScreen(<GetStartedScreen />);
    await fireEvent.press(screen.getByLabelText(new RegExp(`^${LABEL.apple}`)));
    await waitFor(() => expect(mockApple.signInWithApple).toHaveBeenCalledTimes(1));
    expect(mockGoogle.signInWithGoogle).not.toHaveBeenCalled();
    expect(mockRouter.push).not.toHaveBeenCalled();
  });

  it("Google を押すと signInWithGoogle を1回呼ぶ (Apple は呼ばない)", async () => {
    await renderScreen(<GetStartedScreen />);
    await fireEvent.press(screen.getByLabelText(new RegExp(`^${LABEL.google}`)));
    await waitFor(() => expect(mockGoogle.signInWithGoogle).toHaveBeenCalledTimes(1));
    expect(mockApple.signInWithApple).not.toHaveBeenCalled();
  });

  it("Google の処理中は Apple とメールを押せない", async () => {
    mockGoogle.loading = true;
    await renderScreen(<GetStartedScreen />);
    await fireEvent.press(screen.getByLabelText(new RegExp(`^${LABEL.apple}`)));
    await fireEvent.press(screen.getByTestId("get-started-email-button"));
    expect(mockApple.signInWithApple).not.toHaveBeenCalled();
    expect(mockRouter.push).not.toHaveBeenCalled();
  });

  it("Apple の処理中は Google とメールを押せない", async () => {
    mockApple.loading = true;
    await renderScreen(<GetStartedScreen />);
    await fireEvent.press(screen.getByLabelText(new RegExp(`^${LABEL.google}`)));
    await fireEvent.press(screen.getByTestId("get-started-email-button"));
    expect(mockGoogle.signInWithGoogle).not.toHaveBeenCalled();
    expect(mockRouter.push).not.toHaveBeenCalled();
  });
});

describe("入口: メールアドレスで続ける (成功条件 4)", () => {
  it("押すと /(auth)/email へ push する (replace ではない)", async () => {
    await renderScreen(<GetStartedScreen />);
    await fireEvent.press(screen.getByTestId("get-started-email-button"));
    expect(mockRouter.push).toHaveBeenCalledTimes(1);
    expect(mockRouter.push).toHaveBeenCalledWith("/(auth)/email");
    expect(mockRouter.replace).not.toHaveBeenCalled();
  });

  it("消した画面 (login-method・email-login・email-signup) へは行かない", async () => {
    await renderScreen(<GetStartedScreen />);
    await fireEvent.press(screen.getByTestId("get-started-email-button"));
    const targets = mockRouter.push.mock.calls.map((c) => JSON.stringify(c[0]));
    expect(targets.some((t) => /login-method|email-login|email-signup/.test(t))).toBe(false);
  });
});

describe("入口: 直近で利用 (成功条件 10)", () => {
  it("記録が無ければラベルを出さない", async () => {
    await renderScreen(<GetStartedScreen />);
    expect(screen.queryByText(LAST_USED, { includeHiddenElements: true })).toBeNull();
  });

  it.each([
    ["apple", LABEL.apple, "login-last-used-apple"],
    ["google", LABEL.google, "login-last-used-google"],
    ["email", LABEL.email, "login-last-used-email"],
  ])("%s が記録されていればそのボタンにだけ付き、読み上げラベルに含まれる", async (method, label, badgeId) => {
    await AsyncStorage.setItem("last-login-method", method);
    await renderScreen(<GetStartedScreen />);
    const hidden = { includeHiddenElements: true };
    expect(await screen.findByTestId(badgeId, hidden)).toBeTruthy();
    expect(screen.getAllByText(LAST_USED, hidden)).toHaveLength(1);
    // バッジ自体は読み上げ対象外で、ボタンの読み上げラベルに含まれる
    expect(screen.queryByTestId(badgeId)).toBeNull();
    const labelled = screen.getAllByRole("button").filter((b) => String(b.props.accessibilityLabel ?? "").includes(LAST_USED));
    expect(labelled).toHaveLength(1);
    expect(String(labelled[0]!.props.accessibilityLabel)).toMatch(new RegExp(`^${label}`));
  });

  it("不正な値が記録されていても何も付けない", async () => {
    await AsyncStorage.setItem("last-login-method", "github");
    await renderScreen(<GetStartedScreen />);
    await act(async () => {});
    expect(screen.queryByText(LAST_USED, { includeHiddenElements: true })).toBeNull();
  });
});

describe("入口: 戻るボタン (成功条件 12)", () => {
  it("起動直後 (戻り先が無い) は出さない", async () => {
    mockRouter.canGoBack.mockReturnValue(false);
    await renderScreen(<GetStartedScreen />);
    expect(screen.queryByTestId("get-started-back-button")).toBeNull();
    expect(screen.getByText(ENTRY_TITLE)).toBeTruthy();
  });

  it("戻り先があるときは出し、押すと戻る", async () => {
    mockRouter.canGoBack.mockReturnValue(true);
    await renderScreen(<GetStartedScreen />);
    await fireEvent.press(screen.getByTestId("get-started-back-button"));
    expect(mockRouter.back).toHaveBeenCalledTimes(1);
  });
});

// ===========================================================================
// メール画面 (email)
// ===========================================================================

const tab = (name: keyof typeof TAB) => screen.getByTestId(`email-auth-tab-${name}`);
const loginEmail = () => screen.getByTestId("login-email-input");
const loginPassword = () => screen.getByTestId("login-password-input");
const signupName = () => screen.getByTestId("signup-name-input");
const signupEmail = () => screen.getByTestId("signup-email-input");
const signupPassword = () => screen.getByTestId("signup-password-input");

async function fillLogin(email: string, password: string) {
  await fireEvent.changeText(loginEmail(), email);
  await fireEvent.changeText(loginPassword(), password);
}

async function submitLogin(email = EMAIL, password = STRONG) {
  await fillLogin(email, password);
  await fireEvent.press(screen.getByTestId("login-submit-button"));
}

async function submitSignup(name = "山田太郎", email = EMAIL, password = STRONG) {
  await fireEvent.press(tab("signup"));
  await fireEvent.changeText(signupName(), name);
  await fireEvent.changeText(signupEmail(), email);
  await fireEvent.changeText(signupPassword(), password);
  await fireEvent.press(screen.getByTestId("signup-submit-button"));
}

function isSelected(el: { props: Record<string, unknown> }): boolean {
  const state = el.props.accessibilityState as { selected?: boolean } | undefined;
  return state?.selected === true || el.props["aria-selected"] === true;
}

describe("メール画面: 作り (成功条件 4)", () => {
  it("タイトルは「メールアドレスで続ける」", async () => {
    await renderScreen(<EmailAuthScreen />);
    expect(screen.getByText(EMAIL_TITLE)).toBeTruthy();
  });

  it("「ログイン | 新規登録」の切り替えはタブとして読み上げ、最初はログインが選ばれている", async () => {
    await renderScreen(<EmailAuthScreen />);
    const tabs = screen.getAllByRole("tab");
    expect(tabs).toHaveLength(2);
    expect(tab("login")).toBe(tabs[0]);
    expect(tab("signup")).toBe(tabs[1]);
    expect(screen.getByRole("tab", { name: TAB.login })).toBe(tab("login"));
    expect(screen.getByRole("tab", { name: TAB.signup })).toBe(tab("signup"));
    expect(isSelected(tab("login"))).toBe(true);
    expect(isSelected(tab("signup"))).toBe(false);
    expect(loginEmail()).toBeTruthy();
    expect(screen.queryByTestId("signup-name-input")).toBeNull();
  });

  it("新規登録を押すと選択が移り、名前の欄と「アカウントを作成」が出る", async () => {
    await renderScreen(<EmailAuthScreen />);
    await fireEvent.press(tab("signup"));
    expect(isSelected(tab("signup"))).toBe(true);
    expect(isSelected(tab("login"))).toBe(false);
    expect(signupName()).toBeTruthy();
    expect(screen.getByText("アカウントを作成")).toBeTruthy();
    expect(screen.queryByTestId("login-submit-button")).toBeNull();
  });

  it("戻るボタンは、戻り先があれば戻る", async () => {
    mockRouter.canGoBack.mockReturnValue(true);
    await renderScreen(<EmailAuthScreen />);
    await fireEvent.press(screen.getByTestId("email-auth-back-button"));
    expect(mockRouter.back).toHaveBeenCalledTimes(1);
  });

  it("戻り先が無い (直接開かれた) ときも、戻るボタンで入口へ行ける", async () => {
    mockRouter.canGoBack.mockReturnValue(false);
    await renderScreen(<EmailAuthScreen />);
    await fireEvent.press(screen.getByTestId("email-auth-back-button"));
    expect(mockRouter.back).not.toHaveBeenCalled();
    expect(mockRouter.replace).toHaveBeenCalledWith("/(auth)/get-started");
  });

  it("Apple・Google のボタンと「直近で利用」はメール画面には無い", async () => {
    await AsyncStorage.setItem("last-login-method", "email");
    await renderScreen(<EmailAuthScreen />);
    await act(async () => {});
    expect(screen.queryByText(LABEL.apple)).toBeNull();
    expect(screen.queryByText(LABEL.google)).toBeNull();
    expect(screen.queryByText(LAST_USED, { includeHiddenElements: true })).toBeNull();
  });
});

describe("メール画面: 切り替え (成功条件 5)", () => {
  it("ログイン側のメールアドレスは新規登録側に残り、パスワードは消える", async () => {
    await renderScreen(<EmailAuthScreen />);
    await fillLogin(EMAIL, STRONG);
    await fireEvent.press(tab("signup"));
    expect(signupEmail().props.value).toBe(EMAIL);
    expect(signupPassword().props.value ?? "").toBe("");
  });

  it("新規登録側のメールアドレスはログイン側に残り、パスワードは消える", async () => {
    await renderScreen(<EmailAuthScreen />);
    await fireEvent.press(tab("signup"));
    await fireEvent.changeText(signupEmail(), "hanako@example.com");
    await fireEvent.changeText(signupPassword(), STRONG);
    await fireEvent.press(tab("login"));
    expect(loginEmail().props.value).toBe("hanako@example.com");
    expect(loginPassword().props.value ?? "").toBe("");
  });

  it("エラー表示は切り替えると消える", async () => {
    await renderScreen(<EmailAuthScreen />);
    await submitLogin(EMAIL, "");
    expect(screen.getByText(ja.auth.emailLoginScreen.passwordRequired)).toBeTruthy();
    await fireEvent.press(tab("signup"));
    expect(screen.queryByText(ja.auth.emailLoginScreen.passwordRequired)).toBeNull();
    await fireEvent.press(tab("login"));
    expect(screen.queryByText(ja.auth.emailLoginScreen.passwordRequired)).toBeNull();
    expect(loginEmail().props.value).toBe(EMAIL);
  });
});

describe("メール画面: ログイン側 (成功条件 6)", () => {
  it("正しい組で signInWithPassword を入力どおりに呼び、「直近で利用」に email を記録する", async () => {
    await renderScreen(<EmailAuthScreen />);
    await submitLogin();
    await waitFor(() => expect(mockAuthApi.signInWithPassword).toHaveBeenCalledTimes(1));
    expect(mockAuthApi.signInWithPassword).toHaveBeenCalledWith({ email: EMAIL, password: STRONG });
    await waitFor(async () => expect(await AsyncStorage.getItem("last-login-method")).toBe("email"));
  });

  it.each([
    ["メールアドレスが空", "", STRONG, ja.auth.emailLoginScreen.emailRequired],
    ["メールアドレスが空白だけ", "   ", STRONG, ja.auth.emailLoginScreen.emailRequired],
    ["形式違い", "taro", STRONG, ja.auth.emailLoginScreen.emailInvalid],
    ["パスワードが空", EMAIL, "", ja.auth.emailLoginScreen.passwordRequired],
  ])("%s なら「%s」を出し、Supabase を呼ばない", async (_label, email, password, message) => {
    await renderScreen(<EmailAuthScreen />);
    await submitLogin(email, password);
    expect(screen.getByText(message)).toBeTruthy();
    expect(mockAuthApi.signInWithPassword).not.toHaveBeenCalled();
  });

  it("誤った組なら「メールアドレスまたはパスワードが正しくありません」を出し、もう一度押せる", async () => {
    mockAuthApi.signInWithPassword.mockResolvedValue({ data: {}, error: { message: "Invalid login credentials" } });
    await renderScreen(<EmailAuthScreen />);
    await submitLogin();
    expect(await screen.findByText(ja.auth.emailLoginScreen.invalidCredentials)).toBeTruthy();
    expect(await AsyncStorage.getItem("last-login-method")).toBeNull();
    await fireEvent.press(screen.getByTestId("login-submit-button"));
    await waitFor(() => expect(mockAuthApi.signInWithPassword).toHaveBeenCalledTimes(2));
  });

  it("通信エラーなら「ネットワークエラーが発生しました」を出し、もう一度押せる", async () => {
    mockAuthApi.signInWithPassword.mockResolvedValue({ data: {}, error: { message: "Network request failed" } });
    await renderScreen(<EmailAuthScreen />);
    await submitLogin();
    expect(await screen.findByText(ja.auth.emailLoginScreen.networkError)).toBeTruthy();
    await fireEvent.press(screen.getByTestId("login-submit-button"));
    await waitFor(() => expect(mockAuthApi.signInWithPassword).toHaveBeenCalledTimes(2));
  });

  it("Supabase が例外を投げても画面は落ちずにエラーを出す", async () => {
    mockAuthApi.signInWithPassword.mockRejectedValue(new TypeError("Network request failed"));
    await renderScreen(<EmailAuthScreen />);
    await submitLogin();
    await waitFor(() =>
      expect(
        screen.queryByText(ja.auth.emailLoginScreen.networkError) ??
          screen.queryByText(ja.auth.emailLoginScreen.unexpectedError),
      ).toBeTruthy(),
    );
  });

  it("未確認のメールは今のまま「メールアドレスが確認されていません」", async () => {
    mockAuthApi.signInWithPassword.mockResolvedValue({ data: {}, error: { message: "Email not confirmed" } });
    await renderScreen(<EmailAuthScreen />);
    await submitLogin();
    expect(await screen.findByText(ja.auth.emailLoginScreen.emailNotConfirmed)).toBeTruthy();
  });
});

describe("メール画面: パスワードをお忘れですか？ (成功条件 17: 今の再設定の導線)", () => {
  it("ログイン側にあり、新規登録側には無い", async () => {
    await renderScreen(<EmailAuthScreen />);
    expect(screen.getByTestId("login-forgot-password-button")).toBeTruthy();
    await fireEvent.press(tab("signup"));
    expect(screen.queryByTestId("login-forgot-password-button")).toBeNull();
  });

  it("メールアドレスが空なら案内を出し、送らない", async () => {
    await renderScreen(<EmailAuthScreen />);
    await fireEvent.press(screen.getByTestId("login-forgot-password-button"));
    expect(alertSpy).toHaveBeenCalledTimes(1);
    expect(alertSpy.mock.calls[0]![0]).toBe(ja.auth.emailLoginScreen.resetEmailRequiredTitle);
    expect(mockAuthApi.resetPasswordForEmail).not.toHaveBeenCalled();
  });

  it("入力済みのメールアドレスへ、今と同じ deep link で再設定メールを送り、送ったと伝える", async () => {
    await renderScreen(<EmailAuthScreen />);
    await fireEvent.changeText(loginEmail(), EMAIL);
    await fireEvent.press(screen.getByTestId("login-forgot-password-button"));
    await waitFor(() => expect(mockAuthApi.resetPasswordForEmail).toHaveBeenCalledTimes(1));
    expect(mockAuthApi.resetPasswordForEmail).toHaveBeenCalledWith(EMAIL, {
      redirectTo: "swimhub-scanner://reset-password",
    });
    await waitFor(() => expect(alertSpy).toHaveBeenCalled());
    expect(alertSpy.mock.calls.at(-1)![0]).toBe(ja.auth.emailLoginScreen.resetSuccessTitle);
  });

  it("レート制限なら失敗として伝える", async () => {
    mockAuthApi.resetPasswordForEmail.mockResolvedValue({ data: null, error: { message: "rate limit exceeded" } });
    await renderScreen(<EmailAuthScreen />);
    await fireEvent.changeText(loginEmail(), EMAIL);
    await fireEvent.press(screen.getByTestId("login-forgot-password-button"));
    await waitFor(() => expect(alertSpy).toHaveBeenCalled());
    expect(alertSpy.mock.calls.at(-1)![1]).toBe(ja.auth.emailLoginScreen.rateLimited);
  });
});

describe("メール画面: 新規登録側 (成功条件 7・8・9)", () => {
  it("項目は名前・メールアドレス・パスワードで、条件の一覧は6文字以上から (8文字ではない)", async () => {
    await renderScreen(<EmailAuthScreen />);
    await fireEvent.press(tab("signup"));
    expect(signupName()).toBeTruthy();
    expect(signupEmail()).toBeTruthy();
    expect(signupPassword()).toBeTruthy();
    for (const key of ["minLength", "lowercase", "uppercase", "digit", "symbol"] as const) {
      expect(screen.getByText(ja.auth.passwordRequirements[key])).toBeTruthy();
    }
    expect(ja.auth.passwordRequirements.minLength).toBe("6文字以上");
    expect(screen.queryByText(/8文字/)).toBeNull();
  });

  it("規約とプライバシーポリシーへの同意文があり、押すとページを開く", async () => {
    await renderScreen(<EmailAuthScreen />);
    await fireEvent.press(tab("signup"));
    await fireEvent.press(screen.getByText(ja.auth.terms));
    expect(openURLSpy).toHaveBeenCalledWith("https://scanner.swim-hub.app/terms");
  });

  it("送信すると signUp を入力どおりに呼ぶ (名前は前後の空白を落とし、確認メールはアプリへ戻す)", async () => {
    await renderScreen(<EmailAuthScreen />);
    await submitSignup("  山田太郎 ");
    await waitFor(() => expect(mockAuthApi.signUp).toHaveBeenCalledTimes(1));
    expect(mockAuthApi.signUp).toHaveBeenCalledWith({
      email: EMAIL,
      password: STRONG,
      options: { data: { name: "山田太郎" }, emailRedirectTo: "swimhub-scanner://" },
    });
  });

  it.each([
    ["名前が空", "", EMAIL, STRONG, ja.auth.nameRequired],
    ["名前が空白だけ", "  ", EMAIL, STRONG, ja.auth.nameRequired],
    ["メールアドレスが空", "山田太郎", "", STRONG, ja.auth.emailSignupScreen.emailRequired],
    ["形式違い", "山田太郎", "taro@", STRONG, ja.auth.emailSignupScreen.emailInvalid],
    ["パスワードが空", "山田太郎", EMAIL, "", ja.auth.emailSignupScreen.passwordRequired],
    ["5文字 (境界)", "山田太郎", EMAIL, "Ab1!x", ja.auth.emailSignupScreen.passwordTooShort],
    ["小文字が無い", "山田太郎", EMAIL, "ABCDE1!", ja.auth.passwordMissingLowercase],
    ["大文字が無い", "山田太郎", EMAIL, "abcde1!", ja.auth.passwordMissingUppercase],
    ["数字が無い", "山田太郎", EMAIL, "Abcdef!", ja.auth.passwordMissingDigit],
    ["記号が無い", "山田太郎", EMAIL, "Abcdef1", ja.auth.passwordMissingSymbol],
  ])("%s なら「%s」を出し、signUp を呼ばない", async (_label, name, email, password, message) => {
    await renderScreen(<EmailAuthScreen />);
    await submitSignup(name, email, password);
    expect(screen.getByText(message)).toBeTruthy();
    expect(mockAuthApi.signUp).not.toHaveBeenCalled();
  });

  it("6文字ちょうどで条件を満たせば通る (境界)", async () => {
    await renderScreen(<EmailAuthScreen />);
    await submitSignup("山田太郎", EMAIL, "Ab1!xy");
    await waitFor(() => expect(mockAuthApi.signUp).toHaveBeenCalledTimes(1));
  });

  it("送信に成功したら確認メールの案内を画面に出す", async () => {
    await renderScreen(<EmailAuthScreen />);
    await submitSignup();
    expect(await screen.findByTestId("signup-confirm-sent")).toBeTruthy();
    expect(screen.getByText(ja.auth.confirmEmailSent)).toBeTruthy();
    expect(screen.getByText(ja.auth.confirmEmailDesc)).toBeTruthy();
  });

  it("「ログインに戻る」を押すと、ログイン側がメールアドレス入力済み・パスワード空で開く", async () => {
    await renderScreen(<EmailAuthScreen />);
    await submitSignup();
    await screen.findByTestId("signup-confirm-sent");
    const back = screen.getByTestId("signup-back-to-login-button");
    expect(screen.getByText(BACK_TO_LOGIN)).toBeTruthy();
    await fireEvent.press(back);
    expect(screen.queryByTestId("signup-confirm-sent")).toBeNull();
    expect(isSelected(tab("login"))).toBe(true);
    expect(loginEmail().props.value).toBe(EMAIL);
    expect(loginPassword().props.value ?? "").toBe("");
    // 画面は移らない (同じメール画面の中で切り替える)
    expect(mockRouter.back).not.toHaveBeenCalled();
    expect(mockRouter.replace).not.toHaveBeenCalled();
  });

  it("登録済みのメール (identities が空) なら「このメールアドレスは既に登録されています」を出し、確認メールの案内は出さない", async () => {
    mockAuthApi.signUp.mockResolvedValue({ data: { user: { id: "existing", identities: [] }, session: null }, error: null });
    await renderScreen(<EmailAuthScreen />);
    await submitSignup();
    expect(await screen.findByText(ALREADY_REGISTERED)).toBeTruthy();
    expect(screen.queryByTestId("signup-confirm-sent")).toBeNull();
    expect(screen.queryByText(ja.auth.confirmEmailSent)).toBeNull();
  });

  it("Supabase が User already registered を返したときも「既に登録されています」", async () => {
    mockAuthApi.signUp.mockResolvedValue({ data: { user: null, session: null }, error: { message: "User already registered" } });
    await renderScreen(<EmailAuthScreen />);
    await submitSignup();
    expect(await screen.findByText(ALREADY_REGISTERED)).toBeTruthy();
  });

  it("通信エラーなら「ネットワークエラーが発生しました」を出し、もう一度押せる", async () => {
    mockAuthApi.signUp.mockResolvedValue({ data: { user: null, session: null }, error: { message: "Network request failed" } });
    await renderScreen(<EmailAuthScreen />);
    await submitSignup();
    expect(await screen.findByText(ja.auth.emailSignupScreen.networkError)).toBeTruthy();
    await fireEvent.press(screen.getByTestId("signup-submit-button"));
    await waitFor(() => expect(mockAuthApi.signUp).toHaveBeenCalledTimes(2));
  });

  it("確認メールの案内は Alert ではなく画面に出す (Alert の OK で前の画面へ戻さない)", async () => {
    await renderScreen(<EmailAuthScreen />);
    await submitSignup();
    await screen.findByTestId("signup-confirm-sent");
    expect(alertSpy).not.toHaveBeenCalled();
    expect(mockRouter.back).not.toHaveBeenCalled();
  });
});
