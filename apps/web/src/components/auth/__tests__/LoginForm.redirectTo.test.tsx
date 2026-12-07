/**
 * Sprint Contract v2 (swim-hub docs/specs/scanner-handoff.md) §2 SW2 / §4 55 / §7
 * 「scanner Web のログインに、同一オリジンの相対パスだけを受ける redirect_to を足す」
 *
 * LoginForm と本物の AuthProvider を一緒に描画し、Supabase クライアントだけを差し替える。
 * redirect_to を LoginForm → AuthProvider へどう渡すか (引数か URL を読むか) は実装に任せ、
 * 外から見える結果 (メールログイン後の遷移先、OAuth の redirectTo の URL) だけを確かめる。
 *
 * - メール: ログイン成功後に router.push(検証済みの redirect_to)。不正・無しは従来どおり /{locale}
 * - Google / Apple: redirectTo (= /api/auth/callback) に redirect_to を載せる。callback 側の
 *   handleAuthCallback は既に redirect_to を validateRedirectPath で検証して使う
 *   (route.oauth-migration-contract.test.ts 観点11・12)。不正な値は載せない。無いときは従来の URL のまま
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

let mockSearchParams = new URLSearchParams();
const mockRouter = { push: vi.fn(), replace: vi.fn(), back: vi.fn(), refresh: vi.fn() };
vi.mock("next/navigation", () => ({
  useRouter: () => mockRouter,
  useSearchParams: () => mockSearchParams,
  useParams: () => ({ locale: "ja" }),
  usePathname: () => "/ja/login",
}));
vi.mock("next/image", () => ({
  // eslint-disable-next-line @next/next/no-img-element, jsx-a11y/alt-text
  default: (props: Record<string, unknown>) => <img {...props} />,
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("@swimhub-scanner/shared/hooks", () => ({
  useAuthState: () => ({ user: null, session: null, loading: false }),
}));

const { mockAuthApi } = vi.hoisted(() => ({
  mockAuthApi: {
    signInWithOAuth: vi.fn(),
    signInWithPassword: vi.fn(),
    signUp: vi.fn(),
    signOut: vi.fn(),
  },
}));
vi.mock("@/lib/supabase/client", () => {
  const client = {
    auth: mockAuthApi,
    from: () => ({
      select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: null, error: null }) }) }),
    }),
  };
  return { getSupabaseBrowserClient: () => client, supabase: client };
});

import { AuthProvider } from "../AuthProvider";
import { LoginForm } from "../LoginForm";

const ORIGIN = window.location.origin;

function openLoginWith(redirectTo: string | null) {
  mockSearchParams = new URLSearchParams();
  if (redirectTo !== null) mockSearchParams.set("redirect_to", redirectTo);
  const search = mockSearchParams.toString();
  // AuthProvider が window.location から読む実装でも同じ値が見えるようにする
  window.history.replaceState({}, "", `/ja/login${search ? `?${search}` : ""}`);
  render(
    <AuthProvider>
      <LoginForm />
    </AuthProvider>,
  );
}

async function loginWithEmail() {
  fireEvent.change(document.getElementById("email")!, { target: { value: "taro@example.com" } });
  fireEvent.change(document.getElementById("password")!, { target: { value: "Passw0rd!" } });
  fireEvent.click(screen.getByTestId("email-submit-button"));
  await waitFor(() => expect(mockAuthApi.signInWithPassword).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(mockRouter.push).toHaveBeenCalledTimes(1));
  return String(mockRouter.push.mock.calls[0]?.[0]);
}

async function oauthRedirectTo(buttonTestId: "google-signin-button" | "apple-signin-button") {
  fireEvent.click(screen.getByTestId(buttonTestId));
  await waitFor(() => expect(mockAuthApi.signInWithOAuth).toHaveBeenCalledTimes(1));
  const arg = mockAuthApi.signInWithOAuth.mock.calls[0]?.[0] as { options?: { redirectTo?: string } };
  return new URL(String(arg.options?.redirectTo));
}

// 同一オリジンの相対パスでないもの (Contract §4 44 と同じ並び + 本リポジトリの callback 契約テストのケース)
const UNSAFE: Array<[string, string]> = [
  ["プロトコル相対 //evil.com", "//evil.com"],
  ["バックスラッシュ /\\evil.com", "/\\evil.com"],
  ["エンコードで回避 /%2F%2Fevil.com", "/%2F%2Fevil.com"],
  ["絶対 URL", "https://evil.com/phish"],
  ["javascript:", "javascript:alert(1)"],
  [".. を含む", "/ja/../../evil"],
  ["/ で始まらない", "evil.com"],
  ["改行を含む", "/ja\r\nSet-Cookie: x=1"],
  // 以下はそのままの形では安全な相対パスに見え、デコードした後の検査でだけ弾ける (レビューの指摘)
  ["エンコードしたバックスラッシュ /%5Cevil.com", "/%5Cevil.com"],
  ["エンコードした .. /ja/%2e%2e/evil", "/ja/%2e%2e/evil"],
];

beforeEach(() => {
  mockAuthApi.signInWithOAuth.mockResolvedValue({ data: {}, error: null });
  mockAuthApi.signInWithPassword.mockResolvedValue({ data: {}, error: null });
});
afterEach(() => {
  window.history.replaceState({}, "", "/");
  document.cookie = "swimhub_last_login_method=; Path=/; Max-Age=0";
});

describe("メールログイン後の遷移先 (redirect_to)", () => {
  it("redirect_to が無いときは従来どおり /ja", async () => {
    openLoginWith(null);
    expect(await loginWithEmail()).toBe("/ja");
  });

  it.each([["/ja"], ["/en"], ["/ja?tab=result"]])("同一オリジンの相対パス %s へ戻る", async (path) => {
    openLoginWith(path);
    expect(await loginWithEmail()).toBe(path);
  });

  it.each(UNSAFE)("%s は使わず /ja", async (_label, value) => {
    openLoginWith(value);
    expect(await loginWithEmail()).toBe("/ja");
  });
});

describe("Google / Apple ログインの redirectTo (redirect_to を callback に載せる)", () => {
  it("redirect_to が無いときは従来の URL のまま (redirect_to を足さない)", async () => {
    openLoginWith(null);
    const url = await oauthRedirectTo("google-signin-button");
    expect(url.toString()).toBe(`${ORIGIN}/api/auth/callback?login_method=google`);
  });

  it.each([
    ["google-signin-button", "google"],
    ["apple-signin-button", "apple"],
  ] as const)("%s: /ja を callback の redirect_to に載せ、login_method も残す", async (button, method) => {
    openLoginWith("/ja");
    const url = await oauthRedirectTo(button);
    expect(url.origin).toBe(ORIGIN);
    expect(url.pathname).toBe("/api/auth/callback");
    expect(url.searchParams.get("redirect_to")).toBe("/ja");
    expect(url.searchParams.get("login_method")).toBe(method);
  });

  it.each(UNSAFE)("%s は callback に載せない (載せるなら既定の /ja)", async (_label, value) => {
    openLoginWith(value);
    const url = await oauthRedirectTo("google-signin-button");
    expect(url.origin).toBe(ORIGIN);
    expect(url.pathname).toBe("/api/auth/callback");
    const carried = url.searchParams.get("redirect_to");
    expect(carried === null || carried === "/ja").toBe(true);
  });
});
