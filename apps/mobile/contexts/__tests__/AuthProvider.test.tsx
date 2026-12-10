/**
 * scanner mobile の AuthProvider (contexts/AuthProvider.tsx)
 *
 * Sprint Contract「ゲスト廃止とログアウト範囲の変更」(トラック1) D2 の分:
 * - 成功条件 10: 通常のログアウトは supabase.auth.signOut({ scope: "local" }) だけを呼び、global (引数なし) を呼ばない。
 *   失敗時のフォールバックで MMKV が消えるのは従来どおり
 *   (解析結果ストアのリセットは AuthProvider が動的 import で行うが、jest は --experimental-vm-modules 無しでは
 *   動的 import を解決できず (ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING_FLAG、2026-12-07 実測)、本番コードがそれを
 *   握りつぶすので、ここでは観測できない。手動で確かめる)
 * - D2: reset-password のキャンセル (recovery セッションからの離脱) も local
 * - 成功条件 4・9: ゲスト状態 (isGuest / enterGuestMode / exitGuestMode) がコンテキストから無くなり、
 *   ログインしても /api/user/migrate-tokens を呼ばない
 *
 * signOut の引数を捨てないよう、supabase.auth.signOut は jest.fn のまま呼び出し引数を assert する。
 */
import React from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { Text } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";

// ---------------------------------------------------------------------------
// モック
// ---------------------------------------------------------------------------

type AuthListener = (event: string, session: unknown) => void;
type SignOutResult = { error: { message: string } | null };

let mockAuthListener: AuthListener | null = null;
let mockInitialSession: unknown = null;
const mockSignOut = jest.fn<Promise<SignOutResult>, [unknown?]>();
const mockClearMmkvCaches = jest.fn();
const mockSupabase = {
  auth: {
    onAuthStateChange: jest.fn((cb: AuthListener) => {
      mockAuthListener = cb;
      return { data: { subscription: { unsubscribe: jest.fn() } } };
    }),
    getSession: jest.fn(() => Promise.resolve({ data: { session: mockInitialSession } })),
    signOut: mockSignOut,
    signInWithPassword: jest.fn(() => Promise.resolve({ error: null })),
    signUp: jest.fn(),
    updateUser: jest.fn(),
  },
  from: jest.fn(() => ({
    select: () => ({
      eq: () => ({ single: () => Promise.resolve({ data: null, error: null }) }),
    }),
  })),
};
jest.mock("@/lib/supabase", () => ({
  get supabase() {
    return mockSupabase;
  },
  clearMmkvCaches: () => mockClearMmkvCaches(),
}));

const mockLogoutRevenueCat = jest.fn(() => Promise.resolve());
jest.mock("@/lib/revenucat", () => ({
  initRevenueCat: jest.fn(() => Promise.resolve()),
  loginRevenueCat: jest.fn(() => Promise.resolve()),
  logoutRevenueCat: () => mockLogoutRevenueCat(),
  addCustomerInfoListener: jest.fn(() => () => {}),
  PREMIUM_ENTITLEMENT_ID: "premium",
}));

const mockReplace = jest.fn();
jest.mock("expo-router", () => ({
  useRouter: () => ({ replace: mockReplace, push: jest.fn(), back: jest.fn() }),
}));

jest.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

import { AuthProvider, useAuth, type AuthContextType } from "../AuthProvider";
import ResetPasswordScreen from "../../app/(auth)/reset-password";

// ---------------------------------------------------------------------------
// ヘルパー
// ---------------------------------------------------------------------------

const USER = { id: "user-1", email: "taro@example.com", user_metadata: {} };
const SESSION = { access_token: "access-1", user: USER };

async function renderAuth(children?: React.ReactNode): Promise<{ current: AuthContextType | null }> {
  const ref: { current: AuthContextType | null } = { current: null };
  function Capture() {
    ref.current = useAuth();
    return <Text testID="auth-loading">{String(ref.current.loading)}</Text>;
  }
  // RNTL 14 の render は Promise を返す。await しないと screen が束ねられる前に waitFor が走り、
  // 負荷が高いと「render function has not been called」で落ちる (2026-12-07 に3並列で再現)
  await render(
    <AuthProvider>
      <Capture />
      {children}
    </AuthProvider>,
  );
  return ref;
}

async function waitForLoaded() {
  await waitFor(() => expect(screen.getByTestId("auth-loading").props.children).toBe("false"));
}

let fetchSpy: jest.SpyInstance;
let consoleErrorSpy: jest.SpyInstance;

beforeEach(async () => {
  jest.clearAllMocks();
  mockAuthListener = null;
  mockInitialSession = SESSION;
  mockSignOut.mockResolvedValue({ error: null });
  await AsyncStorage.clear();
  fetchSpy = jest
    .spyOn(globalThis, "fetch")
    .mockResolvedValue({ ok: true, json: async () => ({}) } as unknown as Response);
  consoleErrorSpy = jest.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  fetchSpy.mockRestore();
  consoleErrorSpy.mockRestore();
});

function signOutArgs() {
  return mockSignOut.mock.calls.map((c) => c[0]);
}

// ---------------------------------------------------------------------------
// 成功条件 10: ログアウトは local
// ---------------------------------------------------------------------------

describe("signOut はこの端末のこのアプリだけをログアウトする (成功条件 10)", () => {
  it("通常のログアウトは signOut({ scope: \"local\" }) を1回だけ呼び、global (引数なし) を呼ばない", async () => {
    const auth = await renderAuth();
    await waitForLoaded();

    let result: { error: Error | null } | undefined;
    await act(async () => {
      result = await auth.current!.signOut();
    });

    expect(result?.error).toBeNull();
    expect(signOutArgs()).toEqual([{ scope: "local" }]);
    expect(mockSignOut).not.toHaveBeenCalledWith();
    expect(mockSignOut).not.toHaveBeenCalledWith(undefined);
    expect(mockSignOut).not.toHaveBeenCalledWith({ scope: "global" });
    expect(mockLogoutRevenueCat).toHaveBeenCalledTimes(1);
  });

  it("ログアウトで MMKV のキャッシュが消える", async () => {
    const auth = await renderAuth();
    await waitForLoaded();

    await act(async () => {
      await auth.current!.signOut();
    });

    expect(mockClearMmkvCaches).toHaveBeenCalledTimes(1);
  });

  it("signOut が再試行でもエラーを返したら、そのエラーを返す。呼ぶのは local だけで、MMKV は消える", async () => {
    mockSignOut.mockResolvedValue({ error: { message: "network" } });
    const auth = await renderAuth();
    await waitForLoaded();

    let result: { error: unknown } | undefined;
    await act(async () => {
      result = await auth.current!.signOut();
    });

    expect(result?.error).toEqual({ message: "network" });
    expect(mockSignOut).toHaveBeenCalledTimes(2);
    expect(signOutArgs().every((arg) => JSON.stringify(arg) === JSON.stringify({ scope: "local" }))).toBe(true);
    expect(mockClearMmkvCaches).toHaveBeenCalledTimes(1);
  });

  it("signOut が例外を投げても、呼ぶのは local だけで、後片付けをしてエラーなしで返る", async () => {
    mockSignOut.mockRejectedValueOnce(new TypeError("Network request failed"));
    const auth = await renderAuth();
    await waitForLoaded();

    let result: { error: Error | null } | undefined;
    await act(async () => {
      result = await auth.current!.signOut();
    });

    expect(result?.error).toBeNull();
    expect(mockSignOut).toHaveBeenCalled();
    expect(signOutArgs().every((arg) => JSON.stringify(arg) === JSON.stringify({ scope: "local" }))).toBe(true);
    expect(mockClearMmkvCaches).toHaveBeenCalledTimes(1);
  });

  it("local のログアウトまで例外になったらエラーを返す。後片付けはする", async () => {
    mockSignOut.mockRejectedValue(new TypeError("Network request failed"));
    const auth = await renderAuth();
    await waitForLoaded();

    let result: { error: Error | null } | undefined;
    await act(async () => {
      result = await auth.current!.signOut();
    });

    expect(result?.error).toBeInstanceOf(Error);
    expect(signOutArgs().every((arg) => JSON.stringify(arg) === JSON.stringify({ scope: "local" }))).toBe(true);
    expect(mockClearMmkvCaches).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// D2: reset-password のキャンセルも local
// ---------------------------------------------------------------------------

describe("パスワード再設定画面のキャンセル (D2)", () => {
  // auth-entry Contract (swim-hub/docs/specs/auth-entry.md 3): login-method は消え、戻り先は入口 get-started
  it("「ログインに戻る」は signOut({ scope: \"local\" }) だけを呼び、入口 (get-started) へ移る", async () => {
    await renderAuth(<ResetPasswordScreen />);
    await waitForLoaded();

    await fireEvent.press(screen.getByLabelText("auth.backToLogin"));

    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith("/(auth)/get-started"));
    expect(mockReplace).not.toHaveBeenCalledWith("/(auth)/login-method");
    expect(signOutArgs()).toEqual([{ scope: "local" }]);
    expect(mockSignOut).not.toHaveBeenCalledWith(undefined);
  });

  it("サインアウトがエラーを返したら画面に留まる (通信できないとき supabase-js は例外でなく error を返す)", async () => {
    mockSignOut.mockResolvedValue({ error: { message: "network" } });
    await renderAuth(<ResetPasswordScreen />);
    await waitForLoaded();

    await fireEvent.press(screen.getByLabelText("auth.backToLogin"));

    await waitFor(() => expect(screen.getByText("auth.resetPasswordScreen.unexpectedError")).toBeTruthy());
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it("サインアウトに失敗したら画面に留まる (recovery セッションのままアプリ内へ移らない)", async () => {
    mockSignOut.mockRejectedValue(new TypeError("Network request failed"));
    await renderAuth(<ResetPasswordScreen />);
    await waitForLoaded();

    await fireEvent.press(screen.getByLabelText("auth.backToLogin"));

    await waitFor(() => expect(screen.getByText("auth.resetPasswordScreen.unexpectedError")).toBeTruthy());
    expect(mockReplace).not.toHaveBeenCalled();
    expect(signOutArgs().every((arg) => JSON.stringify(arg) === JSON.stringify({ scope: "local" }))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 成功条件 4・9: ゲスト状態と migrate-tokens が無い
// ---------------------------------------------------------------------------

describe("ゲスト廃止 (成功条件 4・9)", () => {
  it("コンテキストにゲストの状態と操作 (isGuest / enterGuestMode / exitGuestMode) が無い", async () => {
    const auth = await renderAuth();
    await waitForLoaded();

    const value = auth.current as unknown as Record<string, unknown>;
    expect("isGuest" in value).toBe(false);
    expect("enterGuestMode" in value).toBe(false);
    expect("exitGuestMode" in value).toBe(false);
    // ログイン状態は従来どおり
    expect(value.isAuthenticated).toBe(true);
  });

  it("未ログインから端末に旧ゲストの利用記録がある状態でログインしても /api/user/migrate-tokens を呼ばない", async () => {
    // 旧版でゲスト利用していた端末 (lib/guest-daily-limit が書いていたキー)
    await AsyncStorage.setItem(
      "swimhub_guest_daily_usage_scanner",
      JSON.stringify({ date: "2026-12-07", count: 1 }),
    );
    mockInitialSession = null;
    const auth = await renderAuth();
    await waitForLoaded();
    expect(auth.current!.isAuthenticated).toBe(false);

    await act(async () => {
      mockAuthListener?.("SIGNED_IN", SESSION);
    });
    await waitFor(() => expect(auth.current!.isAuthenticated).toBe(true));
    // 後続の effect (subscription 取得など) が走り切るのを待つ
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });

    const urls = fetchSpy.mock.calls.map((c) => String(c[0]));
    expect(urls.some((u) => u.includes("migrate-tokens"))).toBe(false);
  });
});
