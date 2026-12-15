/**
 * QA Phase B: RootLayout(AuthGate) の handleAuthDeepLink (app/_layout.tsx, 非 export の
 * 内部関数) が token_hash + type クエリを検知して supabase.auth.verifyOtp を呼び出すこと、
 * および既存の code (PKCE) 経路が壊れていないことを、実コンポーネントのマウント経由で検証する。
 *
 * handleAuthDeepLink 自体は export されていないため直接 import できない。RootLayout を
 * マウントし、Linking.getInitialURL が解決した URL をトリガーとして実行される副作用
 * (supabase.auth.verifyOtp / exchangeCodeForSession 呼び出し) を観測することで間接的に
 * 検証する (トートロジー回避: token_hash 抽出/type 判定ロジックをテストファイル内で
 * 再実装しない。lib/auth-deep-link.ts の実装をそのまま使わせる)。
 *
 * 手法は swimhub-timer/apps/mobile/__tests__/rootLayoutAuthDeepLink.test.tsx を踏襲するが、
 * scanner の app/_layout.tsx は timer と異なり、OAuth コールバック判定を
 * `Linking.parse(url).hostname === "auth" && path === "callback"` の構造化フィールドで
 * 行う (timer は `url.includes("auth/callback")` という文字列判定)。そのため expo-linking の
 * `parse` モックは queryParams だけでなく hostname/path も本物同様に返す必要がある
 * (下記 parseMock 参照)。
 *
 * Sprint Contract: V-04/V-07 相当 (token_hash 優先, code フロー非破壊)。
 */
import React from "react";
import { act, render, waitFor } from "@testing-library/react-native";
import RootLayout from "../app/_layout";
import * as Linking from "expo-linking";
import { supabase } from "../lib/supabase";
import { useRouter } from "expo-router";
import { useAuth } from "../contexts/AuthProvider";
import { Alert } from "react-native";
import { i18nResources, supportedLocales } from "@swimhub-scanner/i18n";

// AuthGate のリダイレクトを確かめる describe が、今いるルートグループを差し替える
let mockSegments: string[] = [];
jest.mock("expo-router", () => ({
  Slot: () => null,
  useRouter: jest.fn(),
  useSegments: () => mockSegments,
}));

jest.mock("expo-font", () => ({
  loadAsync: jest.fn().mockResolvedValue(undefined),
}));

jest.mock("expo-status-bar", () => ({
  StatusBar: () => null,
}));

jest.mock("@expo-google-fonts/chakra-petch", () => ({
  ChakraPetch_700Bold: "mock-font-asset",
}));

jest.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

// app/_layout.tsx が `../lib/i18n` (i18next インスタンス) を side-effect import する。
// 実物は expo-localization (getLocales) に依存し jest 環境では未セットアップのため
// クラッシュしうる。react-i18next 自体は上でモック済みで t しか使わないため、
// side-effect の中身は空のダミーで十分。
jest.mock("../lib/i18n", () => ({
  __esModule: true,
  default: { t: (key: string) => key },
}));

jest.mock("../contexts/AuthProvider", () => ({
  AuthProvider: ({ children }: { children: React.ReactNode }) => children,
  useAuth: jest.fn(),
}));

jest.mock("../lib/supabase", () => ({
  supabase: {
    auth: {
      verifyOtp: jest.fn(),
      exchangeCodeForSession: jest.fn(),
      setSession: jest.fn(),
      // F6: ログイン中かどうかは getSession で決める (既定は未ログイン)
      getSession: jest.fn(),
    },
  },
}));

// expo-linking の実装 (Linking.parse) は内部で expo-constants のマニフェスト情報に
// 依存しており jest 環境では例外を投げうる。handleAuthDeepLink は try/catch で
// 包んでいないため (parse 自体は auth-deep-link.ts 内で try/catch されるが、
// isOAuthCallback の判定は _layout.tsx が直接 Linking.parse を呼ぶ)、ここでは
// parse を「hostname/path/queryParams を返す最小実装」に差し替える。
// scheme://auth/callback?... → hostname:"auth", path:"callback"
// scheme://reset-password?... → hostname:"reset-password", path:null
// scheme://?...              → hostname:null, path:null (メール確認の bare scheme)
// (_layout.tsx 冒頭のコメントに書かれている expo-linking の実際の解釈と同じ)
jest.mock("expo-linking", () => {
  const state: { url: string | null } = { url: null };
  return {
    parse: jest.fn((url: string) => {
      const query = url.split("?")[1]?.split("#")[0] ?? "";
      const params = new URLSearchParams(query);
      const afterScheme = url.split("://")[1] ?? "";
      const withoutQuery = afterScheme.split("?")[0] ?? "";
      const segments = withoutQuery.split("/").filter(Boolean);
      const hostname = segments[0] ?? null;
      const path = segments.length > 1 ? segments.slice(1).join("/") : null;
      return { hostname, path, queryParams: Object.fromEntries(params.entries()) };
    }),
    getInitialURL: jest.fn(() => Promise.resolve(state.url)),
    addEventListener: jest.fn(() => ({ remove: jest.fn() })),
    __setInitialUrl: (url: string | null) => {
      state.url = url;
    },
  };
});

const mockVerifyOtp = supabase!.auth.verifyOtp as jest.Mock;
const mockExchangeCodeForSession = supabase!.auth.exchangeCodeForSession as jest.Mock;
const mockSetSession = supabase!.auth.setSession as jest.Mock;
const mockGetSession = supabase!.auth.getSession as jest.Mock;
const mockUseRouter = useRouter as jest.Mock;
const mockUseAuth = useAuth as jest.Mock;
const setInitialUrl = (Linking as unknown as { __setInitialUrl: (url: string | null) => void })
  .__setInitialUrl;

const mockRouterReplace = jest.fn();
const mockSetPendingRecoveryCheck = jest.fn();

beforeEach(() => {
  jest.clearAllMocks();
  mockSegments = [];
  setInitialUrl(null);
  mockVerifyOtp.mockResolvedValue({ data: {}, error: null });
  mockExchangeCodeForSession.mockResolvedValue({ data: { session: { access_token: "t" } }, error: null });
  mockSetSession.mockResolvedValue({ data: {}, error: null });
  mockGetSession.mockResolvedValue({ data: { session: null }, error: null });
  mockUseRouter.mockReturnValue({ replace: mockRouterReplace });
  mockUseAuth.mockReturnValue({
    user: null,
    isAuthenticated: false,
    loading: false,
    transitioning: false,
    pendingRecoveryCheck: false,
    setPendingRecoveryCheck: mockSetPendingRecoveryCheck,
  });
});

describe("RootLayout(AuthGate) — handleAuthDeepLink token_hash 分岐", () => {
  it("SC-01: token_hash + type=signup → verifyOtp が呼ばれ、成功時は特に画面遷移しない (exchangeCodeForSession は呼ばれない)", async () => {
    // 実際の emailRedirectTo は bare scheme "swimhub-scanner://" (contexts/AuthProvider.tsx)
    setInitialUrl("swimhub-scanner://?token_hash=abc123&type=signup");
    await render(<RootLayout />);

    await waitFor(() => {
      expect(mockVerifyOtp).toHaveBeenCalledWith({ type: "signup", token_hash: "abc123" });
    });
    expect(mockExchangeCodeForSession).not.toHaveBeenCalled();
  });

  it("SC-02: token_hash + type=recovery → setPendingRecoveryCheck(true) → verifyOtp 成功 → router.replace(\"/(auth)/reset-password\")", async () => {
    setInitialUrl("swimhub-scanner://reset-password?token_hash=abc123&type=recovery");
    await render(<RootLayout />);

    await waitFor(() => {
      expect(mockVerifyOtp).toHaveBeenCalledWith({ type: "recovery", token_hash: "abc123" });
    });
    expect(mockSetPendingRecoveryCheck).toHaveBeenCalledWith(true);
    await waitFor(() => {
      expect(mockRouterReplace).toHaveBeenCalledWith("/(auth)/reset-password");
    });
  });

  it("SC-03: token_hash + type=recovery で verifyOtp がエラー → setPendingRecoveryCheck(false) に戻り、reset-password へ遷移しない", async () => {
    mockVerifyOtp.mockResolvedValue({ data: null, error: { message: "expired" } });

    setInitialUrl("swimhub-scanner://reset-password?token_hash=expired&type=recovery");
    await render(<RootLayout />);

    await waitFor(() => {
      expect(mockVerifyOtp).toHaveBeenCalledWith({ type: "recovery", token_hash: "expired" });
    });
    await waitFor(() => {
      expect(mockSetPendingRecoveryCheck).toHaveBeenCalledWith(false);
    });
    expect(mockRouterReplace).not.toHaveBeenCalledWith("/(auth)/reset-password");
  });

  it("SC-04: token_hash と code が両方ある URL では token_hash が優先され exchangeCodeForSession は呼ばれない (V-07)", async () => {
    setInitialUrl("swimhub-scanner://reset-password?token_hash=abc123&type=recovery&code=some-pkce-code");
    await render(<RootLayout />);

    await waitFor(() => {
      expect(mockVerifyOtp).toHaveBeenCalledWith({ type: "recovery", token_hash: "abc123" });
    });
    expect(mockExchangeCodeForSession).not.toHaveBeenCalled();
  });

  it("SC-05: token_hash が無く code のみの URL では exchangeCodeForSession が呼ばれる (V-04: 既存 OAuth / PKCE 回帰)", async () => {
    setInitialUrl("swimhub-scanner://reset-password?code=some-pkce-code");
    await render(<RootLayout />);

    await waitFor(() => {
      expect(mockExchangeCodeForSession).toHaveBeenCalledWith("some-pkce-code");
    });
    expect(mockVerifyOtp).not.toHaveBeenCalled();
  });

  it('SC-06: hostname==="auth" && path==="callback" (Google OAuth) の URL では token_hash が無視される (verifyOtp は呼ばれない)。安全網により code があれば exchangeCodeForSession は呼ばれる', async () => {
    // NOTE: 今回の安全網修正により、この URL 形状はもはや「完全に無視」ではなく
    // claimOAuthCode 経由の安全網処理に入る (詳細は oauthCallbackSafetyNet.test.tsx)。
    // ここで固定したいのは「token_hash 抽出ロジックには絶対に渡らない」という一点。
    setInitialUrl("swimhub-scanner://auth/callback?token_hash=abc123&type=signup&code=oauth-code-001");
    await render(<RootLayout />);

    await waitFor(() => {
      expect(mockExchangeCodeForSession).toHaveBeenCalledWith("oauth-code-001");
    });
    expect(mockVerifyOtp).not.toHaveBeenCalled();
  });

  it("SC-07: 同一 token_hash を含む URL が2回処理されても verifyOtp は1回しか呼ばれない (processedCodesRef による重複排除)", async () => {
    const url = "swimhub-scanner://?token_hash=dup-hash-001&type=signup";
    setInitialUrl(url);
    await render(<RootLayout />);

    await waitFor(() => {
      expect(mockVerifyOtp).toHaveBeenCalledTimes(1);
    });

    const listenerCalls = (Linking.addEventListener as jest.Mock).mock.calls as [
      string,
      (e: { url: string }) => void,
    ][];
    const urlHandler = listenerCalls.find(([eventName]) => eventName === "url")?.[1];
    expect(urlHandler).toBeDefined();

    mockVerifyOtp.mockClear();
    await urlHandler!({ url });
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(mockVerifyOtp).not.toHaveBeenCalled();
  });

  it("SC-08: 境界値: token_hash はあるが type が未知の値 → extractTokenHash が null を返し、code 分岐にもフォールバックしない (type なしとして無視される)", async () => {
    setInitialUrl("swimhub-scanner://?token_hash=abc123&type=unknown-type");
    await render(<RootLayout />);

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(mockVerifyOtp).not.toHaveBeenCalled();
    expect(mockExchangeCodeForSession).not.toHaveBeenCalled();
  });

  it("回帰: auth/callback を含まない完全に無関係な URL では verifyOtp も exchangeCodeForSession も呼ばれない", async () => {
    setInitialUrl("swimhub-scanner://some/other/path");
    await render(<RootLayout />);

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(mockVerifyOtp).not.toHaveBeenCalled();
    expect(mockExchangeCodeForSession).not.toHaveBeenCalled();
  });

  it("境界値: token_hash が空文字の場合は verifyOtp を呼ばず code フローにもフォールバックしない (type だけでは起動しない)", async () => {
    setInitialUrl("swimhub-scanner://?token_hash=&type=signup");
    await render(<RootLayout />);

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(mockVerifyOtp).not.toHaveBeenCalled();
    expect(mockExchangeCodeForSession).not.toHaveBeenCalled();
  });

  it("PM依頼4-2 相当: 同一 code (非 OAuth callback パス) を含む URL を2回連続で流しても exchangeCodeForSession は1回だけ呼ばれる", async () => {
    const url = "swimhub-scanner://reset-password?code=dup-guard-code-001";
    setInitialUrl(url);
    await render(<RootLayout />);

    await waitFor(() => {
      expect(mockExchangeCodeForSession).toHaveBeenCalledTimes(1);
    });
    expect(mockExchangeCodeForSession).toHaveBeenCalledWith("dup-guard-code-001");

    const listenerCalls = (Linking.addEventListener as jest.Mock).mock.calls as [
      string,
      (e: { url: string }) => void,
    ][];
    const urlHandler = listenerCalls.find(([eventName]) => eventName === "url")?.[1];
    expect(urlHandler).toBeDefined();

    mockExchangeCodeForSession.mockClear();
    await urlHandler!({ url });
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(mockExchangeCodeForSession).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// ゲスト廃止 (トラック1 成功条件 1・3): ログインしていなければ (app) に入れない
// ---------------------------------------------------------------------------

describe("RootLayout(AuthGate) — 未ログインは get-started へ (ゲスト廃止)", () => {
  const LOGGED_OUT = {
    user: null,
    session: null,
    isAuthenticated: false,
    loading: false,
    transitioning: false,
    pendingRecoveryCheck: false,
    setPendingRecoveryCheck: mockSetPendingRecoveryCheck,
  };
  const LOGGED_IN = {
    ...LOGGED_OUT,
    user: { id: "user-1", email: "taro@example.com" },
    session: { access_token: "t" },
    isAuthenticated: true,
  };

  it.each([
    ["起動直後 (ルート未確定)", [] as string[]],
    ["(app) の画面 (deep link・セッション切れ)", ["(app)"]],
    ["(app) の結果画面の下", ["(app)", "paywall"]],
  ])("未ログインで %s にいると /(auth)/get-started へ replace する", async (_label, segments) => {
    mockSegments = segments;
    mockUseAuth.mockReturnValue(LOGGED_OUT);
    await render(<RootLayout />);

    await waitFor(() => expect(mockRouterReplace).toHaveBeenCalledWith("/(auth)/get-started"));
    expect(mockRouterReplace).not.toHaveBeenCalledWith("/(app)");
  });

  it("AuthProvider の値に旧版の isGuest: true が残っていても、未ログインなら (app) に留まらせない", async () => {
    // ゲストは廃止されたので、どんな値が来ても isGuest でガードを素通りさせない
    mockSegments = ["(app)"];
    mockUseAuth.mockReturnValue({ ...LOGGED_OUT, isGuest: true });
    await render(<RootLayout />);

    await waitFor(() => expect(mockRouterReplace).toHaveBeenCalledWith("/(auth)/get-started"));
  });

  // auth-entry Contract: (auth) の画面は get-started・email・reset-password。AuthGate は segments[0] しか見ないので判定は同じ
  it("未ログインで (auth) の画面にいる間はリダイレクトしない (入口とメール画面を行き来できる)", async () => {
    mockSegments = ["(auth)", "email"];
    mockUseAuth.mockReturnValue(LOGGED_OUT);
    await render(<RootLayout />);
    await act(async () => {});

    expect(mockRouterReplace).not.toHaveBeenCalled();
  });

  it("ログイン済みで (auth) にいると /(app) へ replace する (ログイン後にホームへ)", async () => {
    mockSegments = ["(auth)", "email"];
    mockUseAuth.mockReturnValue(LOGGED_IN);
    await render(<RootLayout />);

    await waitFor(() => expect(mockRouterReplace).toHaveBeenCalledWith("/(app)"));
    expect(mockRouterReplace).not.toHaveBeenCalledWith("/(auth)/get-started");
  });

  it("ログイン済みで (app) にいる間はリダイレクトしない", async () => {
    mockSegments = ["(app)"];
    mockUseAuth.mockReturnValue(LOGGED_IN);
    await render(<RootLayout />);
    await act(async () => {});

    expect(mockRouterReplace).not.toHaveBeenCalled();
  });

  it("パスワード再設定の確認中 (pendingRecoveryCheck) はログイン済みでも (app) へ移らない (リカバリーガード)", async () => {
    mockSegments = ["(auth)", "reset-password"];
    mockUseAuth.mockReturnValue({ ...LOGGED_IN, pendingRecoveryCheck: true });
    await render(<RootLayout />);
    await act(async () => {});

    expect(mockRouterReplace).not.toHaveBeenCalledWith("/(app)");
  });

  it("get-started へ送った後に deep link で (app) に入っても、もう一度 get-started へ送る", async () => {
    mockUseAuth.mockReturnValue(LOGGED_OUT);
    mockSegments = ["(app)"];
    const view = await render(<RootLayout />);
    await act(async () => {});
    expect(mockRouterReplace).toHaveBeenLastCalledWith("/(auth)/get-started");

    mockSegments = ["(auth)", "get-started"];
    await view.rerender(<RootLayout />);
    await act(async () => {});
    mockRouterReplace.mockClear();

    mockSegments = ["(app)", "paywall"];
    await view.rerender(<RootLayout />);
    await act(async () => {});
    expect(mockRouterReplace).toHaveBeenCalledWith("/(auth)/get-started");
  });

  it("(app) で一瞬未ログインになり、get-started に着く前にログインが戻ったら、着いたところで /(app) へ戻す", async () => {
    mockUseAuth.mockReturnValue(LOGGED_IN);
    mockSegments = ["(app)"];
    const view = await render(<RootLayout />);
    await act(async () => {});
    expect(mockRouterReplace).not.toHaveBeenCalled();

    mockUseAuth.mockReturnValue(LOGGED_OUT);
    await view.rerender(<RootLayout />);
    await act(async () => {});
    expect(mockRouterReplace).toHaveBeenLastCalledWith("/(auth)/get-started");

    mockUseAuth.mockReturnValue(LOGGED_IN);
    await view.rerender(<RootLayout />);
    await act(async () => {});
    mockSegments = ["(auth)", "get-started"];
    await view.rerender(<RootLayout />);
    await act(async () => {});
    expect(mockRouterReplace).toHaveBeenLastCalledWith("/(app)");
  });

  it("読み込み中 (loading) はまだリダイレクトしない", async () => {
    mockSegments = ["(app)"];
    mockUseAuth.mockReturnValue({ ...LOGGED_OUT, loading: true });
    await render(<RootLayout />);
    await act(async () => {});

    expect(mockRouterReplace).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// F6 (2026-12 セキュリティ修正, SPRINT-CONTRACT.md 裁定 D4・「F6 のログイン中の判定」):
// ログイン中に token_hash のリンクが来たら verifyOtp を呼ばずに断る (細工したリンクで攻撃者の
// アカウントへ確認なしに切り替わる「ログイン CSRF」を防ぐ)。
//   F6-1 ログイン中 (getSession にセッションあり) は verifyOtp を呼ばず、auth.deepLinkAlreadyLoggedIn の Alert を出す。
//        そのリンクは処理済みとして記録しない (ログアウト後に開き直せる)
//   F6-2 未ログインなら従来どおり verifyOtp (signup・recovery・email_change)。パスワード再設定の流れは不変
//   F6-4 ?code (Google/Apple の PKCE) は不変
// ログイン中かどうかは getSession で決め、React state (useAuth) では決めない
// (コールドスタートでは deep link の処理が state の確定より先に走る)。
// ---------------------------------------------------------------------------

/** Alert の (title, message) が、キー名 (t のモック) かいずれかの言語の訳文と一致するか */
function isAlreadyLoggedInAlert(args: unknown[]): boolean {
  const [title, message] = args;
  const candidates = (field: "title" | "message") => [
    `auth.deepLinkAlreadyLoggedIn.${field}`,
    ...supportedLocales.map((l) => {
      const auth = (i18nResources[l].translation as unknown as { auth: Record<string, Record<string, string> | undefined> }).auth;
      return auth.deepLinkAlreadyLoggedIn?.[field];
    }),
  ].filter((v): v is string => typeof v === "string");
  return candidates("title").includes(String(title)) && candidates("message").includes(String(message));
}

describe("RootLayout(AuthGate) — F6 ログイン中は token_hash のリンクで切り替えない", () => {
  const LOGGED_IN_SESSION = { access_token: "current-user-token", user: { id: "current-user" } };
  let alertSpy: jest.SpyInstance;

  beforeEach(() => {
    alertSpy = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  });
  afterEach(() => {
    alertSpy.mockRestore();
  });

  function urlHandler(): (e: { url: string }) => unknown {
    const listenerCalls = (Linking.addEventListener as jest.Mock).mock.calls as [string, (e: { url: string }) => unknown][];
    const handler = listenerCalls.find(([eventName]) => eventName === "url")?.[1];
    if (!handler) throw new Error("url リスナーが登録されていない");
    return handler;
  }

  it.each([
    ["signup", "swimhub-scanner://?token_hash=attacker-hash&type=signup"],
    ["magiclink", "swimhub-scanner://?token_hash=attacker-hash&type=magiclink"],
    ["email", "swimhub-scanner://?token_hash=attacker-hash&type=email"],
    ["email_change", "swimhub-scanner://?token_hash=attacker-hash&type=email_change"],
    ["recovery", "swimhub-scanner://reset-password?token_hash=attacker-hash&type=recovery"],
  ])("F6-1: ログイン中に type=%s のリンクが来たら verifyOtp を呼ばず、「ログイン中です」の Alert を1回出す", async (_type, url) => {
    mockGetSession.mockResolvedValue({ data: { session: LOGGED_IN_SESSION }, error: null });
    setInitialUrl(url);
    await render(<RootLayout />);

    await waitFor(() => expect(alertSpy).toHaveBeenCalledTimes(1));
    expect(isAlreadyLoggedInAlert(alertSpy.mock.calls[0]!)).toBe(true);
    expect(mockVerifyOtp).not.toHaveBeenCalled();
    expect(mockExchangeCodeForSession).not.toHaveBeenCalled();
    expect(mockSetSession).not.toHaveBeenCalled();
  });

  it("F6-1: ログイン中に recovery のリンクが来ても、パスワード再設定画面へ移らず、リカバリー待ちのまま残さない", async () => {
    mockGetSession.mockResolvedValue({ data: { session: LOGGED_IN_SESSION }, error: null });
    setInitialUrl("swimhub-scanner://reset-password?token_hash=attacker-hash&type=recovery");
    await render(<RootLayout />);

    await waitFor(() => expect(alertSpy).toHaveBeenCalled());
    await act(async () => {});
    expect(mockRouterReplace).not.toHaveBeenCalledWith("/(auth)/reset-password");
    // true にしたなら false に戻している (AuthGate の (app) への遷移を止めたままにしない)
    const pending = mockSetPendingRecoveryCheck.mock.calls.map((c) => c[0]);
    expect(pending.length === 0 || pending[pending.length - 1] === false).toBe(true);
  });

  it("F6-1: 断ったリンクは処理済みにしない。ログアウト後に同じリンクを開き直すと verifyOtp が呼ばれる", async () => {
    const url = "swimhub-scanner://?token_hash=reopen-hash&type=signup";
    mockGetSession.mockResolvedValue({ data: { session: LOGGED_IN_SESSION }, error: null });
    setInitialUrl(url);
    await render(<RootLayout />);
    await waitFor(() => expect(alertSpy).toHaveBeenCalledTimes(1));
    expect(mockVerifyOtp).not.toHaveBeenCalled();

    // ログアウトした
    mockGetSession.mockResolvedValue({ data: { session: null }, error: null });
    await act(async () => {
      await urlHandler()({ url });
    });

    await waitFor(() => expect(mockVerifyOtp).toHaveBeenCalledWith({ type: "signup", token_hash: "reopen-hash" }));
    expect(mockVerifyOtp).toHaveBeenCalledTimes(1);
  });

  it("F6-1: React state がまだ未ログイン (コールドスタートで state 確定前) でも、getSession にセッションがあれば断る", async () => {
    mockUseAuth.mockReturnValue({
      user: null,
      isAuthenticated: false,
      loading: false,
      transitioning: false,
      pendingRecoveryCheck: false,
      setPendingRecoveryCheck: mockSetPendingRecoveryCheck,
    });
    mockGetSession.mockResolvedValue({ data: { session: LOGGED_IN_SESSION }, error: null });
    setInitialUrl("swimhub-scanner://?token_hash=attacker-hash&type=signup");
    await render(<RootLayout />);

    await waitFor(() => expect(alertSpy).toHaveBeenCalled());
    expect(mockVerifyOtp).not.toHaveBeenCalled();
    expect(mockGetSession).toHaveBeenCalled();
  });

  it("F6-1: React state がログイン済みでも、getSession にセッションが無ければ (ログアウト直後など) 従来どおり verifyOtp する", async () => {
    mockUseAuth.mockReturnValue({
      user: { id: "stale-user" },
      isAuthenticated: true,
      loading: false,
      transitioning: false,
      pendingRecoveryCheck: false,
      setPendingRecoveryCheck: mockSetPendingRecoveryCheck,
    });
    setInitialUrl("swimhub-scanner://?token_hash=abc123&type=signup");
    await render(<RootLayout />);

    await waitFor(() => expect(mockVerifyOtp).toHaveBeenCalledWith({ type: "signup", token_hash: "abc123" }));
    expect(mockGetSession).toHaveBeenCalled();
  });

  it("F6-1 (v2 裁定): getSession がエラーを返したらログイン中とみなして断る (verifyOtp を呼ばない)", async () => {
    mockGetSession.mockResolvedValue({ data: { session: null }, error: { message: "storage read failed" } });
    setInitialUrl("swimhub-scanner://?token_hash=attacker-hash&type=signup");
    await render(<RootLayout />);

    await waitFor(() => expect(alertSpy).toHaveBeenCalledTimes(1));
    expect(isAlreadyLoggedInAlert(alertSpy.mock.calls[0]!)).toBe(true);
    expect(mockVerifyOtp).not.toHaveBeenCalled();
  });

  it("F6-1 (v2 裁定): getSession が例外を投げてもログイン中とみなして断る", async () => {
    mockGetSession.mockRejectedValue(new Error("boom"));
    setInitialUrl("swimhub-scanner://?token_hash=attacker-hash&type=signup");
    await render(<RootLayout />);

    await waitFor(() => expect(alertSpy).toHaveBeenCalledTimes(1));
    expect(mockVerifyOtp).not.toHaveBeenCalled();
  });

  it("回帰 (F6 で getSession の await が入った後も): 未ログインで同じ token_hash のリンクが getInitialURL と url イベントから同時に届いても verifyOtp は1回", async () => {
    const url = "swimhub-scanner://?token_hash=concurrent-hash&type=signup";
    // getSession を遅らせ、1本目が判定待ちの間に2本目が届く状況を作る
    let releaseSession: () => void = () => {};
    const gate = new Promise<void>((r) => {
      releaseSession = r;
    });
    mockGetSession.mockImplementation(async () => {
      await gate;
      return { data: { session: null }, error: null };
    });
    setInitialUrl(url);
    await render(<RootLayout />);
    await act(async () => {
      void urlHandler()({ url });
    });
    await act(async () => {
      releaseSession();
    });

    await waitFor(() => expect(mockVerifyOtp).toHaveBeenCalled());
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(mockVerifyOtp).toHaveBeenCalledTimes(1);
  });

  it("F6-2: 未ログインなら type=email_change も従来どおり verifyOtp する (Alert は出さない)", async () => {
    setInitialUrl("swimhub-scanner://?token_hash=change-hash&type=email_change");
    await render(<RootLayout />);

    await waitFor(() => expect(mockVerifyOtp).toHaveBeenCalledWith({ type: "email_change", token_hash: "change-hash" }));
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it("F6-2: 未ログインの recovery は従来どおり verifyOtp → reset-password へ移る (getSession を見たうえで)", async () => {
    setInitialUrl("swimhub-scanner://reset-password?token_hash=reset-hash&type=recovery");
    await render(<RootLayout />);

    await waitFor(() => expect(mockRouterReplace).toHaveBeenCalledWith("/(auth)/reset-password"));
    expect(mockVerifyOtp).toHaveBeenCalledWith({ type: "recovery", token_hash: "reset-hash" });
    expect(mockGetSession).toHaveBeenCalled();
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it("F6-4: ログイン中でも ?code (PKCE) のリンクは従来どおり exchangeCodeForSession する", async () => {
    mockGetSession.mockResolvedValue({ data: { session: LOGGED_IN_SESSION }, error: null });
    setInitialUrl("swimhub-scanner://reset-password?code=pkce-code-001");
    await render(<RootLayout />);

    await waitFor(() => expect(mockExchangeCodeForSession).toHaveBeenCalledWith("pkce-code-001"));
    expect(mockVerifyOtp).not.toHaveBeenCalled();
  });

  it("F6-4: ログイン中でも Google OAuth の auth/callback?code は従来どおり安全網が交換する", async () => {
    mockGetSession.mockResolvedValue({ data: { session: LOGGED_IN_SESSION }, error: null });
    setInitialUrl("swimhub-scanner://auth/callback?code=oauth-code-f6");
    await render(<RootLayout />);

    await waitFor(() => expect(mockExchangeCodeForSession).toHaveBeenCalledWith("oauth-code-f6"));
    expect(alertSpy).not.toHaveBeenCalled();
  });
});
