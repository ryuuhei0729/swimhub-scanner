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
 *
 * 2026-12 セキュリティ修正 F7 (保護者アカウントの締め出し) は末尾の describe。実際の AuthGate を通すため
 * RootLayout (app/_layout.tsx) ごと描画する (そのための expo-router の Slot・useSegments、フォント・Linking のモックを足している)。
 */
import React from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { Text } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Alert, AppState, type AppStateStatus } from "react-native";
import { i18nResources, supportedLocales } from "@swimhub-scanner/i18n";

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
    verifyOtp: jest.fn(),
    exchangeCodeForSession: jest.fn(),
  },
  // F7: 保護者の判定 (is_guardian_account)。既定は「保護者でない」
  rpc: jest.fn((_fn: string): Promise<{ data: unknown; error: unknown }> => Promise.resolve({ data: false, error: null })),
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
const mockLoginRevenueCat = jest.fn((_userId: string) => Promise.resolve());
jest.mock("@/lib/revenucat", () => ({
  initRevenueCat: jest.fn(() => Promise.resolve()),
  loginRevenueCat: (userId: string) => mockLoginRevenueCat(userId),
  logoutRevenueCat: () => mockLogoutRevenueCat(),
  addCustomerInfoListener: jest.fn(() => () => {}),
  PREMIUM_ENTITLEMENT_ID: "premium",
}));

const mockReplace = jest.fn();
// F7 の describe が今いるルートグループを差し替える
let mockSegments: string[] = [];
// router.replace の回数 (F6-2 回帰の describe が増やす)。モックの Slot が key に使い、遷移のたびに画面を作り直す
let mockNavCount = 0;
jest.mock("expo-router", () => {
  const { Text: MockText } = jest.requireActual("react-native");
  const MockReact = jest.requireActual("react");
  return {
    useRouter: () => ({ replace: mockReplace, push: jest.fn(), back: jest.fn() }),
    useSegments: () => mockSegments,
    // アプリの画面 (ルート) が描かれているかを testID で見る
    // (auth)/reset-password では本物の再設定画面を描く (アンマウント時に pendingRecoveryCheck を戻す処理まで通すため)。
    // key に遷移の回数を入れ、本物の expo-router と同じく replace のたびに (同じ画面への replace でも) 作り直す
    Slot: () =>
      mockSegments[0] === "(auth)" && mockSegments[1] === "reset-password"
        ? MockReact.createElement(jest.requireActual("../../app/(auth)/reset-password").default, {
            key: `reset-password-${mockNavCount}`,
          })
        : MockReact.createElement(MockText, { testID: "app-slot" }, mockSegments.join("/")),
  };
});

// RootLayout (app/_layout.tsx) を描くための周辺のモック (authDeepLinkTokenHash.test.tsx と同じ方針)
// @expo/vector-icons (reset-password の Ionicons) が isLoaded などを使うので、本物に loadAsync だけ被せる
jest.mock("expo-font", () => ({ ...jest.requireActual("expo-font"), loadAsync: jest.fn().mockResolvedValue(undefined) }));
jest.mock("expo-status-bar", () => ({ StatusBar: () => null }));
jest.mock("@expo-google-fonts/chakra-petch", () => ({ ChakraPetch_700Bold: "mock-font-asset" }));
jest.mock("../../lib/i18n", () => ({ __esModule: true, default: { t: (key: string) => key } }));
jest.mock("../../lib/google-auth", () => ({
  claimOAuthCode: jest.fn(() => ({ claimed: false, resolve: jest.fn() })),
  APP_SCHEME: "swimhub-scanner",
}));
// 起動時の URL はパスワード再設定の describe だけが入れる (既定は null)。parse は authDeepLinkTokenHash.test.tsx と同じ最小実装
let mockInitialUrl: string | null = null;
jest.mock("expo-linking", () => ({
  parse: jest.fn((url: string) => {
    const query = url.split("?")[1]?.split("#")[0] ?? "";
    const afterScheme = url.split("://")[1] ?? "";
    const segments = (afterScheme.split("?")[0] ?? "").split("/").filter(Boolean);
    return {
      hostname: segments[0] ?? null,
      path: segments.length > 1 ? segments.slice(1).join("/") : null,
      queryParams: Object.fromEntries(new URLSearchParams(query).entries()),
    };
  }),
  getInitialURL: jest.fn(() => Promise.resolve(mockInitialUrl)),
  addEventListener: jest.fn(() => ({ remove: jest.fn() })),
}));

jest.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

import { AuthProvider, useAuth, type AuthContextType } from "../AuthProvider";
import ResetPasswordScreen from "../../app/(auth)/reset-password";
import RootLayout from "../../app/_layout";
import * as Linking from "expo-linking";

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
  mockSignOut.mockReset().mockResolvedValue({ error: null });
  mockSupabase.rpc.mockReset().mockResolvedValue({ data: false, error: null });
  mockSegments = [];
  mockInitialUrl = null;
  mockNavCount = 0;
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
    // ログイン状態は従来どおり (F7 の保護者判定が終わるのを待つ)
    await waitFor(() => expect(auth.current!.isAuthenticated).toBe(true));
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

// ---------------------------------------------------------------------------
// F7 (2026-12 セキュリティ修正, SPRINT-CONTRACT.md F7-3〜F7-5・裁定 D5):
// 保護者アカウント (複数の保護者が共有する閲覧専用アカウント) は scanner を使えない。
//   F7-3 どの経路 (メール・Google・Apple・リンクはすべて SIGNED_IN、起動時の復元は getSession) でも、保護者なら
//        アプリ自身の signOut (local) を呼び、Alert で理由 (auth.guardianNotAllowed) を出し、ログイン入口に戻る。
//        判定が終わるまでアプリ本体の画面に入らない
//   F7-4 保護者でないと確定するまで RevenueCat の logIn を呼ばない (保護者のときは呼ばない)
//   F7-5 通信エラーで判定できないとき: 端末に保存したユーザー別の判定があればそれを使い、無ければ通常ユーザーとして
//        仮に通し、通信が戻ったら判定し直す。RevenueCat の logIn は確定まで待つ
// 判定は RPC is_guardian_account (「F7 の API 判定」と同じ DB の関数) を想定している。
// 「通信が戻ったら」のきっかけは、このアプリの既存パターン (app/(app)/index.tsx) と同じフォアグラウンド復帰
// (AppState が active) で確かめる。
// ---------------------------------------------------------------------------

describe("F7: 保護者アカウントは mobile から締め出す", () => {
  const GUARDIAN = { id: "guardian-user-1", email: "parents@example.com", user_metadata: {} };
  const GUARDIAN_SESSION = { access_token: "guardian-token", user: GUARDIAN };
  const NETWORK_ERROR = { data: null, error: { message: "TypeError: Network request failed", details: "", hint: "", code: "" } };

  let alertSpy: jest.SpyInstance;
  let appStateHandlers: Array<(state: AppStateStatus) => void>;

  beforeEach(() => {
    alertSpy = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    appStateHandlers = [];
    jest.spyOn(AppState, "addEventListener").mockImplementation((event, handler) => {
      if (event === "change") appStateHandlers.push(handler as (state: AppStateStatus) => void);
      return { remove: jest.fn() } as unknown as ReturnType<typeof AppState.addEventListener>;
    });
    // 本物の supabase-js と同じく、signOut が成功したら SIGNED_OUT を通知する
    mockSignOut.mockImplementation(async () => {
      mockAuthListener?.("SIGNED_OUT", null);
      return { error: null };
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  /** 保護者の判定の RPC 応答をユーザーごとに決める */
  function answerGuardian(byUser: Record<string, boolean | "network-error" | "pending">) {
    const pending: Array<(v: { data: unknown; error: unknown }) => void> = [];
    mockSupabase.rpc.mockImplementation(async (fn: string) => {
      if (fn !== "is_guardian_account") return { data: null, error: { message: `unexpected rpc ${fn}` } };
      const session = (await mockSupabase.auth.getSession()).data.session as { user?: { id: string } } | null;
      const answer = byUser[session?.user?.id ?? ""] ?? false;
      if (answer === "network-error") return NETWORK_ERROR;
      if (answer === "pending") return new Promise((resolve) => pending.push(resolve));
      return { data: answer, error: null };
    });
    return {
      resolvePending: (data: boolean) => pending.splice(0).forEach((r) => r({ data, error: null })),
    };
  }

  function guardianRpcCalls(): number {
    return mockSupabase.rpc.mock.calls.filter((c) => c[0] === "is_guardian_account").length;
  }

  function isGuardianAlert(args: unknown[]): boolean {
    const [title, message] = args;
    const candidates = (field: "title" | "description") =>
      [
        `auth.guardianNotAllowed.${field}`,
        ...supportedLocales.map((l) => {
          const auth = (i18nResources[l].translation as unknown as { auth: Record<string, Record<string, string> | undefined> }).auth;
          return auth.guardianNotAllowed?.[field];
        }),
      ].filter((v): v is string => typeof v === "string");
    return candidates("title").includes(String(title)) && candidates("description").includes(String(message));
  }

  function guardianAlerts(): number {
    return alertSpy.mock.calls.filter((c) => isGuardianAlert(c)).length;
  }

  /** アプリ本体の画面が見えているか: (app) の Slot が描かれていて、入口 (auth) へ送り返してもいない */
  function appBodyVisible(): boolean {
    if (mockSegments[0] !== "(app)") return mockReplace.mock.calls.some((c) => c[0] === "/(app)");
    const slot = screen.queryByTestId("app-slot");
    const last = mockReplace.mock.calls.at(-1)?.[0];
    return slot !== null && !(typeof last === "string" && last.startsWith("/(auth)"));
  }

  async function wait(ms: number) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, ms));
    });
  }

  function expectLockedOut() {
    expect(mockSignOut).toHaveBeenCalled();
    expect(signOutArgs().every((arg) => JSON.stringify(arg) === JSON.stringify({ scope: "local" }))).toBe(true);
    // アプリ自身の signOut (後片付けまでする) を通っている
    expect(mockClearMmkvCaches).toHaveBeenCalled();
    expect(guardianAlerts()).toBe(1);
    expect(mockLoginRevenueCat).not.toHaveBeenCalled();
    expect(mockReplace).not.toHaveBeenCalledWith("/(app)");
  }

  it("F7-3: 起動時の復元で保護者なら、is_guardian_account で判定し、signOut(local)・Alert・入口 (get-started) へ戻す。RevenueCat の logIn は呼ばない", async () => {
    mockInitialSession = GUARDIAN_SESSION;
    mockSegments = ["(app)"];
    answerGuardian({ [GUARDIAN.id]: true });

    await render(<RootLayout />);

    await waitFor(() => expect(guardianAlerts()).toBe(1));
    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith("/(auth)/get-started"));
    expect(guardianRpcCalls()).toBeGreaterThanOrEqual(1);
    expectLockedOut();
  });

  it("F7-3: ログイン (メール・Google・Apple・リンクはどれも SIGNED_IN) で保護者なら、(app) へ入らずに締め出す", async () => {
    mockInitialSession = null;
    mockSegments = ["(auth)", "email"];
    answerGuardian({ [GUARDIAN.id]: true });
    await render(<RootLayout />);
    await wait(0);

    await act(async () => {
      mockInitialSession = GUARDIAN_SESSION;
      mockAuthListener?.("SIGNED_IN", GUARDIAN_SESSION);
    });

    await waitFor(() => expect(guardianAlerts()).toBe(1));
    await wait(600); // transitioning (400ms) が明けても (app) へ移らない
    expectLockedOut();
  });

  it("F7-3: 判定が終わるまでは (app) へ移らない。保護者でないと分かったら (app) へ移り、そこで RevenueCat の logIn を呼ぶ (F7-4)", async () => {
    mockInitialSession = null;
    mockSegments = ["(auth)", "email"];
    const rpc = answerGuardian({ [USER.id]: "pending" });
    await render(<RootLayout />);
    await wait(0);

    await act(async () => {
      mockInitialSession = SESSION;
      mockAuthListener?.("SIGNED_IN", SESSION);
    });
    await waitFor(() => expect(guardianRpcCalls()).toBeGreaterThanOrEqual(1));
    await wait(600);

    expect(appBodyVisible()).toBe(false);
    expect(mockLoginRevenueCat).not.toHaveBeenCalled();

    await act(async () => {
      rpc.resolvePending(false);
    });

    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith("/(app)"));
    await waitFor(() => expect(mockLoginRevenueCat).toHaveBeenCalledWith(USER.id));
    expect(mockSignOut).not.toHaveBeenCalled();
    expect(guardianAlerts()).toBe(0);
  });

  it("F7-3: 起動時の復元で (app) にいても、判定が終わるまではアプリ本体を見せない", async () => {
    mockInitialSession = SESSION;
    mockSegments = ["(app)"];
    const rpc = answerGuardian({ [USER.id]: "pending" });
    await render(<RootLayout />);
    await waitFor(() => expect(guardianRpcCalls()).toBeGreaterThanOrEqual(1));
    await wait(600);

    expect(appBodyVisible()).toBe(false);
    expect(mockLoginRevenueCat).not.toHaveBeenCalled();

    await act(async () => {
      rpc.resolvePending(false);
    });
    await waitFor(() => expect(screen.queryByTestId("app-slot")).not.toBeNull());
    await waitFor(() => expect(mockLoginRevenueCat).toHaveBeenCalledWith(USER.id));
  });

  it("F7-4: 保護者でないユーザーは従来どおり使え、RevenueCat の logIn は本人の id で呼ばれる。signOut も Alert も無い", async () => {
    mockInitialSession = SESSION;
    mockSegments = ["(app)"];
    answerGuardian({ [USER.id]: false });

    await render(<RootLayout />);

    await waitFor(() => expect(mockLoginRevenueCat).toHaveBeenCalledWith(USER.id));
    await wait(600);
    expect(screen.queryByTestId("app-slot")).not.toBeNull();
    expect(mockSignOut).not.toHaveBeenCalled();
    expect(guardianAlerts()).toBe(0);
    expect(mockLoginRevenueCat.mock.calls.every((c) => c[0] === USER.id)).toBe(true);
  });

  it("F7-5: 通信エラーで判定できず保存も無ければ、仮に通す (締め出さない) が、RevenueCat の logIn は呼ばない", async () => {
    mockInitialSession = null;
    mockSegments = ["(auth)", "email"];
    answerGuardian({ [USER.id]: "network-error" });
    await render(<RootLayout />);
    await wait(0);

    await act(async () => {
      mockInitialSession = SESSION;
      mockAuthListener?.("SIGNED_IN", SESSION);
    });

    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith("/(app)"));
    await wait(100);
    expect(mockSignOut).not.toHaveBeenCalled();
    expect(guardianAlerts()).toBe(0);
    expect(mockLoginRevenueCat).not.toHaveBeenCalled();
  });

  it("F7-5: 判定の RPC が例外 (fetch の TypeError) で終わっても、保存が無ければ仮に通す", async () => {
    mockInitialSession = SESSION;
    mockSegments = ["(app)"];
    mockSupabase.rpc.mockRejectedValue(new TypeError("Network request failed"));

    await render(<RootLayout />);
    await waitFor(() => expect(guardianRpcCalls()).toBeGreaterThanOrEqual(1));
    await waitFor(() => expect(screen.queryByTestId("app-slot")).not.toBeNull());
    await wait(100);

    expect(mockSignOut).not.toHaveBeenCalled();
    expect(mockLoginRevenueCat).not.toHaveBeenCalled();
  });

  it("F7-5: 仮に通した後、通信が戻って (フォアグラウンド復帰) 保護者でないと確定したら RevenueCat の logIn を呼ぶ", async () => {
    mockInitialSession = SESSION;
    mockSegments = ["(app)"];
    answerGuardian({ [USER.id]: "network-error" });
    await render(<RootLayout />);
    await waitFor(() => expect(guardianRpcCalls()).toBeGreaterThanOrEqual(1));
    await wait(100);
    expect(mockLoginRevenueCat).not.toHaveBeenCalled();
    const callsBefore = guardianRpcCalls();

    answerGuardian({ [USER.id]: false });
    await act(async () => {
      appStateHandlers.forEach((h) => h("background"));
      appStateHandlers.forEach((h) => h("active"));
    });

    await waitFor(() => expect(guardianRpcCalls()).toBeGreaterThan(callsBefore));
    await waitFor(() => expect(mockLoginRevenueCat).toHaveBeenCalledWith(USER.id));
    expect(mockSignOut).not.toHaveBeenCalled();
  });

  it("F7-5: 仮に通した後、通信が戻って保護者と分かったら、その時点で締め出す", async () => {
    mockInitialSession = GUARDIAN_SESSION;
    mockSegments = ["(app)"];
    answerGuardian({ [GUARDIAN.id]: "network-error" });
    await render(<RootLayout />);
    await waitFor(() => expect(guardianRpcCalls()).toBeGreaterThanOrEqual(1));
    await wait(100);
    expect(mockSignOut).not.toHaveBeenCalled();

    answerGuardian({ [GUARDIAN.id]: true });
    await act(async () => {
      appStateHandlers.forEach((h) => h("background"));
      appStateHandlers.forEach((h) => h("active"));
    });

    await waitFor(() => expect(guardianAlerts()).toBe(1));
    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith("/(auth)/get-started"));
    expectLockedOut();
  });

  it("F7-5: 一度「保護者」と判定されたユーザーは端末に保存され、次に通信エラーで判定できなくても保存に従って締め出す", async () => {
    // 1回目: 通信できる状態で保護者と判定され、締め出される
    mockInitialSession = GUARDIAN_SESSION;
    mockSegments = ["(app)"];
    answerGuardian({ [GUARDIAN.id]: true });
    const first = await render(<RootLayout />);
    await waitFor(() => expect(guardianAlerts()).toBe(1));
    await first.unmount();

    // 2回目: 同じ保護者がまたログインしたが、判定の RPC は通信エラー
    alertSpy.mockClear();
    mockSignOut.mockClear();
    mockClearMmkvCaches.mockClear();
    mockReplace.mockClear();
    mockInitialSession = GUARDIAN_SESSION;
    answerGuardian({ [GUARDIAN.id]: "network-error" });
    await render(<RootLayout />);

    await waitFor(() => expect(guardianAlerts()).toBe(1));
    expectLockedOut();
  });

  it("F7-5 (v2 裁定): 以前「保護者でない」と確定したユーザーは、通信エラーでも保存に従って確定とみなし RevenueCat の logIn を呼ぶ", async () => {
    mockInitialSession = SESSION;
    mockSegments = ["(app)"];
    answerGuardian({ [USER.id]: false });
    const first = await render(<RootLayout />);
    await waitFor(() => expect(mockLoginRevenueCat).toHaveBeenCalledWith(USER.id));
    await first.unmount();

    mockLoginRevenueCat.mockClear();
    answerGuardian({ [USER.id]: "network-error" });
    await render(<RootLayout />);

    await waitFor(() => expect(mockLoginRevenueCat).toHaveBeenCalledWith(USER.id));
    expect(mockSignOut).not.toHaveBeenCalled();
  });

  it("v2 裁定: RPC がエラー無しで null を返したら「保護者でない」と確定する (締め出さず、RevenueCat の logIn を呼ぶ)", async () => {
    mockInitialSession = SESSION;
    mockSegments = ["(app)"];
    mockSupabase.rpc.mockResolvedValue({ data: null, error: null });

    await render(<RootLayout />);

    await waitFor(() => expect(mockLoginRevenueCat).toHaveBeenCalledWith(USER.id));
    expect(mockSignOut).not.toHaveBeenCalled();
    expect(guardianAlerts()).toBe(0);
  });

  // R2 (SPRINT-CONTRACT.md「Phase 5 の差し戻し (v3)」): 保存値があれば RPC を待たない (D5 のプールサイドの意図)。
  // 保存値は1回目の描画で実際に判定させて作る (保存先のキーをテストに書かない)。
  async function rememberJudgement(session: typeof SESSION | typeof GUARDIAN_SESSION, isGuardian: boolean) {
    mockInitialSession = session;
    mockSegments = ["(app)"];
    answerGuardian({ [session.user.id]: isGuardian });
    const first = await render(<RootLayout />);
    if (isGuardian) {
      await waitFor(() => expect(guardianAlerts()).toBe(1));
    } else {
      await waitFor(() => expect(mockLoginRevenueCat).toHaveBeenCalledWith(session.user.id));
    }
    await first.unmount();
    alertSpy.mockClear();
    mockSignOut.mockClear();
    mockClearMmkvCaches.mockClear();
    mockReplace.mockClear();
    mockLoginRevenueCat.mockClear();
  }

  it("R2: 保存値が「保護者でない」なら、判定の RPC が終わらなくてもアプリ本体を描き、RevenueCat の logIn を呼ぶ", async () => {
    await rememberJudgement(SESSION, false);

    mockInitialSession = SESSION;
    mockSegments = ["(app)"];
    answerGuardian({ [USER.id]: "pending" });
    await render(<RootLayout />);

    await waitFor(() => expect(screen.queryByTestId("app-slot")).not.toBeNull());
    expect(appBodyVisible()).toBe(true);
    await waitFor(() => expect(mockLoginRevenueCat).toHaveBeenCalledWith(USER.id));
    expect(mockSignOut).not.toHaveBeenCalled();
    expect(guardianAlerts()).toBe(0);
  });

  it("R2: 保存値が「保護者でない」で先に通した後、裏の判定が「保護者」と返したら締め出す", async () => {
    await rememberJudgement(SESSION, false);

    mockInitialSession = SESSION;
    mockSegments = ["(app)"];
    const rpc = answerGuardian({ [USER.id]: "pending" });
    await render(<RootLayout />);
    await waitFor(() => expect(screen.queryByTestId("app-slot")).not.toBeNull());
    await waitFor(() => expect(guardianRpcCalls()).toBeGreaterThanOrEqual(1));

    await act(async () => {
      rpc.resolvePending(true);
    });

    await waitFor(() => expect(guardianAlerts()).toBe(1));
    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith("/(auth)/get-started"));
    expect(signOutArgs().every((arg) => JSON.stringify(arg) === JSON.stringify({ scope: "local" }))).toBe(true);
    expect(mockSignOut).toHaveBeenCalled();
  });

  it("R2: 保存値が「保護者」なら、判定の RPC を待たずに締め出す (アプリ本体も RevenueCat の logIn も無し)", async () => {
    await rememberJudgement(GUARDIAN_SESSION, true);

    mockInitialSession = GUARDIAN_SESSION;
    mockSegments = ["(app)"];
    answerGuardian({ [GUARDIAN.id]: "pending" });
    await render(<RootLayout />);

    await waitFor(() => expect(guardianAlerts()).toBe(1));
    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith("/(auth)/get-started"));
    expectLockedOut();
  });

  it("R2: 保存値が無ければ、従来どおり判定の RPC が終わるまでアプリ本体に入らず、RevenueCat の logIn も呼ばない", async () => {
    mockInitialSession = SESSION;
    mockSegments = ["(app)"];
    const rpc = answerGuardian({ [USER.id]: "pending" });
    await render(<RootLayout />);
    await waitFor(() => expect(guardianRpcCalls()).toBeGreaterThanOrEqual(1));
    await wait(600);

    expect(appBodyVisible()).toBe(false);
    expect(mockLoginRevenueCat).not.toHaveBeenCalled();

    await act(async () => {
      rpc.resolvePending(false);
    });
    await waitFor(() => expect(mockLoginRevenueCat).toHaveBeenCalledWith(USER.id));
  });

  it("F7-5: 保存はユーザー別。保護者の保存があっても、別のユーザーが通信エラーなら仮に通す", async () => {
    mockInitialSession = GUARDIAN_SESSION;
    mockSegments = ["(app)"];
    answerGuardian({ [GUARDIAN.id]: true });
    const first = await render(<RootLayout />);
    await waitFor(() => expect(guardianAlerts()).toBe(1));
    await first.unmount();

    alertSpy.mockClear();
    mockSignOut.mockClear();
    mockInitialSession = SESSION;
    answerGuardian({ [USER.id]: "network-error" });
    await render(<RootLayout />);
    await waitFor(() => expect(guardianRpcCalls()).toBeGreaterThanOrEqual(2));
    await waitFor(() => expect(screen.queryByTestId("app-slot")).not.toBeNull());
    await wait(100);

    expect(mockSignOut).not.toHaveBeenCalled();
    expect(guardianAlerts()).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// 2026-12-11 シミュレータで見つかった退行: 未ログインでパスワード再設定のリンクを開くと、再設定画面が一瞬出た後に
// ホーム (app) へ移ってしまい、新しいパスワードを設定できない。
// 開発者がシミュレータで実測した原因: expo-router がリンクの URL で先に (auth)/reset-password を開き、verifyOtp の後に
// アプリが同じ画面へもう一度 router.replace して画面が作り直される。そのときのアンマウントの cleanup
// (reset-password.tsx の setPendingRecoveryCheck(false)) で待ちが外れ、AuthGate が「ログイン済みで (auth) にいる」として
// /(app) へ replace していた。保護者の判定中に AuthGate が Slot を外すことでも、同じアンマウントが起きる。
// 直し方: app/_layout.tsx の goToResetPassword (すでに再設定画面なら replace しない) と、(auth) にいる間は判定中も
// Slot を外さない AuthGate。
// expo-router の代わりに、router.replace で segments を書き換え、segments に応じて Slot を描き分ける。モックの Slot は
// replace のたびに key を変えて画面を作り直す (同じ画面への replace でも作り直す本物と同じにするため)。
// ---------------------------------------------------------------------------
describe("F6-2 回帰: 未ログインでパスワード再設定のリンクを開くと、保護者の判定をはさんでも再設定画面に留まる", () => {
  const RECOVERY_URL = "swimhub-scanner://reset-password?token_hash=recovery-hash-001&type=recovery";

  beforeEach(() => {
    // router.replace の行き先を segments に反映する (本物の expo-router の遷移の代わり)
    mockReplace.mockImplementation((path: string) => {
      mockSegments = path.replace(/^\//, "").split("/").filter(Boolean);
      mockNavCount += 1;
    });
  });

  /**
   * verifyOtp が成功したら SIGNED_IN を通知する。signedInDelayMs が 0 なら verifyOtp が返る前に、
   * 正なら verifyOtp が返って router.replace が走った後に届く (どちらの順序でも再設定画面に留まることを見る)
   */
  function verifyOtpSignsIn(signedInDelayMs: number) {
    (mockSupabase.auth.verifyOtp as jest.Mock).mockImplementation(async () => {
      mockInitialSession = SESSION;
      const notify = () => mockAuthListener?.("SIGNED_IN", SESSION);
      if (signedInDelayMs === 0) notify();
      else setTimeout(() => void act(() => notify()), signedInDelayMs);
      return { data: { session: SESSION }, error: null };
    });
  }

  afterEach(() => {
    mockReplace.mockReset();
    (mockSupabase.auth.verifyOtp as jest.Mock).mockReset();
  });

  async function openRecoveryLinkWhileLoggedOut(rpcDelayMs: number) {
    mockInitialSession = null;
    mockSegments = ["(auth)", "get-started"];
    mockInitialUrl = RECOVERY_URL;
    mockSupabase.rpc.mockImplementation(
      () => new Promise((resolve) => setTimeout(() => resolve({ data: false, error: null }), rpcDelayMs)),
    );
    const view = await render(<RootLayout />);
    // replace で segments が変わったら描き直す (本物の expo-router は遷移で再描画される)
    for (let i = 0; i < 20; i++) {
      await act(async () => {
        await new Promise((r) => setTimeout(r, 100));
      });
      await view.rerender(<RootLayout />);
    }
  }

  it.each([
    [0, 0],
    [300, 0],
    [0, 200],
    [300, 200],
  ])(
    "判定の RPC が %ims・SIGNED_IN が verifyOtp の %ims 後に届いても、(auth)/reset-password に留まり、/(app) へ移らない",
    async (rpcDelayMs, signedInDelayMs) => {
      verifyOtpSignsIn(signedInDelayMs);
      await openRecoveryLinkWhileLoggedOut(rpcDelayMs);

      expect(mockSupabase.auth.verifyOtp).toHaveBeenCalledWith({ type: "recovery", token_hash: "recovery-hash-001" });
      expect(mockReplace).toHaveBeenCalledWith("/(auth)/reset-password");
      expect(mockReplace).not.toHaveBeenCalledWith("/(app)");
      expect(mockSegments).toEqual(["(auth)", "reset-password"]);
      expect(screen.getByLabelText("auth.backToLogin")).toBeTruthy();
    },
  );

  // 本物の順序: expo-router がリンクの URL (scheme://reset-password) で先に (auth)/reset-password を開いて描き、
  // その後でアプリがリンク (token_hash) を処理する。画面が描かれてから url イベントでリンクを渡す
  // (getInitialURL で渡すと、起動直後の読み込み中に replace まで済み、画面の作り直しが起きない)
  async function openRecoveryLinkOnResetScreen(rpcDelayMs: number) {
    mockInitialSession = null;
    mockSegments = ["(auth)", "reset-password"];
    mockInitialUrl = null;
    mockSupabase.rpc.mockImplementation(
      () => new Promise((resolve) => setTimeout(() => resolve({ data: false, error: null }), rpcDelayMs)),
    );
    const view = await render(<RootLayout />);
    await waitFor(() => expect(screen.getByLabelText("auth.backToLogin")).toBeTruthy());

    const listenerCalls = (Linking.addEventListener as jest.Mock).mock.calls as [string, (e: { url: string }) => unknown][];
    const urlHandler = listenerCalls.filter(([event]) => event === "url").at(-1)?.[1];
    if (!urlHandler) throw new Error("url リスナーが登録されていない");
    await act(async () => {
      void urlHandler({ url: RECOVERY_URL });
    });
    for (let i = 0; i < 20; i++) {
      await act(async () => {
        await new Promise((r) => setTimeout(r, 100));
      });
      await view.rerender(<RootLayout />);
    }
  }

  it.each([
    [0, 0],
    [300, 0],
    [0, 200],
    [300, 200],
  ])(
    "expo-router が先に再設定画面を描いていても (判定 %ims・SIGNED_IN %ims 後)、再設定画面に留まり、/(app) へ移らない",
    async (rpcDelayMs, signedInDelayMs) => {
      verifyOtpSignsIn(signedInDelayMs);
      await openRecoveryLinkOnResetScreen(rpcDelayMs);

      expect(mockSupabase.auth.verifyOtp).toHaveBeenCalledWith({ type: "recovery", token_hash: "recovery-hash-001" });
      expect(mockReplace).not.toHaveBeenCalledWith("/(app)");
      expect(mockSegments).toEqual(["(auth)", "reset-password"]);
      expect(screen.getByLabelText("auth.backToLogin")).toBeTruthy();
      expect(screen.queryByTestId("app-slot")).toBeNull();
    },
  );
});
