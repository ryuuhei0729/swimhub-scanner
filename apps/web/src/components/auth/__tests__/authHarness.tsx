/**
 * 入口・メール画面・パスワード再設定 (Sprint Contract swim-hub/docs/specs/auth-entry.md) の
 * web テストが共通で使う準備。テスト対象を import する前に `import { ... } from "./authHarness";` で読み込む。
 *
 * - next/navigation: `router` (push / replace / back / refresh / prefetch) と、`openAt()` が決める searchParams・locale
 * - next/image: ただの <img>
 * - @swimhub-scanner/shared/hooks の useAuthState: `authState` の user / loading をそのまま返す (既定は未ログイン・読み込み済み)
 * - @/lib/supabase/client: Supabase の auth の各メソッドを `authApi` の vi.fn で持つ。
 *   本物の AuthProvider を通すので、画面が AuthProvider 経由で呼んでもクライアントを直接呼んでも同じ fn に届く。
 *   RPC は `rpc` (既定は is_guardian_account などすべて `{ data: false, error: null }`)
 * - 描画: 本物の AuthProvider と、本物の文言 (@swimhub-scanner/i18n の i18next) で包む。文言の期待値は `ja` から引く
 *
 * このファイルで vi.mock したモジュールを、import する側のファイルで vi.mock し直さない (黙って無効になる)。
 */
import type { ReactElement } from "react";
import { vi } from "vitest";
import { render } from "@testing-library/react";
import i18next, { type i18n as I18n } from "i18next";
import { I18nextProvider } from "react-i18next";
import { getI18nOptions, i18nResources, type SupportedLocale } from "@swimhub-scanner/i18n";

const h = vi.hoisted(() => ({
  router: {
    push: vi.fn(),
    replace: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    refresh: vi.fn(),
    prefetch: vi.fn(),
  },
  nav: { searchParams: new URLSearchParams(), locale: "ja", pathname: "/ja/login" },
  authState: {
    user: null as null | { id: string; email: string },
    loading: false,
  },
  authApi: {
    signInWithOAuth: vi.fn(),
    signInWithPassword: vi.fn(),
    signUp: vi.fn(),
    signOut: vi.fn(),
    resetPasswordForEmail: vi.fn(),
    updateUser: vi.fn(),
    getSession: vi.fn(),
    getUser: vi.fn(),
    onAuthStateChange: vi.fn(),
  },
  rpc: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => h.router,
  useSearchParams: () => h.nav.searchParams,
  useParams: () => ({ locale: h.nav.locale }),
  usePathname: () => h.nav.pathname,
  redirect: vi.fn(),
  notFound: vi.fn(),
}));

vi.mock("next/image", () => ({
  // eslint-disable-next-line @next/next/no-img-element, jsx-a11y/alt-text
  default: (props: Record<string, unknown>) => <img {...props} />,
}));

vi.mock("@swimhub-scanner/shared/hooks", () => ({
  useAuthState: () => ({
    user: h.authState.user,
    session: h.authState.user ? { access_token: "t", user: h.authState.user } : null,
    loading: h.authState.loading,
  }),
}));

vi.mock("@/lib/supabase/client", () => {
  const client = {
    auth: h.authApi,
    rpc: h.rpc,
    from: () => ({
      select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: null, error: null }) }) }),
    }),
  };
  return { getSupabaseBrowserClient: () => client, supabase: client };
});

export const router = h.router;
export const authState = h.authState;
export const authApi = h.authApi;
export const rpc = h.rpc;

export const ORIGIN = window.location.origin;

/** 本物の ja の文言 (期待値はここから引く。手書きの訳文を持たない) */
export const ja = i18nResources.ja.translation;

const i18nCache = new Map<SupportedLocale, I18n>();
function i18nFor(locale: SupportedLocale): I18n {
  let instance = i18nCache.get(locale);
  if (!instance) {
    instance = i18next.createInstance();
    void instance.init({ ...getI18nOptions(locale), initAsync: false });
    i18nCache.set(locale, instance);
  }
  return instance;
}

/** Supabase の auth の既定の応答 (未ログイン・成功)。各テストの beforeEach で呼ぶ */
export function resetAuthApi() {
  authState.user = null;
  authState.loading = false;
  authApi.signInWithOAuth.mockResolvedValue({ data: {}, error: null });
  authApi.signInWithPassword.mockResolvedValue({ data: {}, error: null });
  authApi.signUp.mockResolvedValue({
    data: { user: { id: "new-user", identities: [{ id: "identity-1" }] }, session: null },
    error: null,
  });
  authApi.signOut.mockResolvedValue({ error: null });
  authApi.resetPasswordForEmail.mockResolvedValue({ data: {}, error: null });
  authApi.updateUser.mockResolvedValue({ data: { user: { id: "user-1" } }, error: null });
  authApi.getSession.mockImplementation(() =>
    Promise.resolve({
      data: { session: authState.user ? { access_token: "t", user: authState.user } : null },
      error: null,
    }),
  );
  authApi.getUser.mockImplementation(() =>
    Promise.resolve({ data: { user: authState.user }, error: null }),
  );
  authApi.onAuthStateChange.mockReturnValue({ data: { subscription: { unsubscribe: vi.fn() } } });
  rpc.mockResolvedValue({ data: false, error: null });
}

/**
 * `path` (例 "/ja/login/email?redirect_to=%2Fja") を開いた状態にして描画する。
 * useSearchParams と window.location の両方に同じ値が見える (AuthProvider は window.location から redirect_to を読む)
 */
export async function openAt(path: string, ui: ReactElement, locale: SupportedLocale = "ja") {
  const url = new URL(path, ORIGIN);
  h.nav.searchParams = new URLSearchParams(url.search);
  h.nav.locale = locale;
  h.nav.pathname = url.pathname;
  window.history.replaceState({}, "", `${url.pathname}${url.search}`);
  const { AuthProvider } = await import("@/components/auth/AuthProvider");
  // 呼ぶたびに新しい element を作る。同じ element 参照で rerender すると React が bailout し、
  // AuthProvider が描き直されず useAuthState のモックの新しい値を読まない
  const makeTree = () => (
    <I18nextProvider i18n={i18nFor(locale)}>
      <AuthProvider>{ui}</AuthProvider>
    </I18nextProvider>
  );
  const utils = render(makeTree());
  /** `authState` を書き換えた後に同じ構成の木で描き直す (ログイン・ユーザーの切り替えを再現する) */
  const rerenderSame = () => utils.rerender(makeTree());
  return { ...utils, rerenderSame };
}

/** 後片付け (afterEach で呼ぶ) */
export function cleanupLocation() {
  window.history.replaceState({}, "", "/");
  document.cookie = "swimhub_last_login_method=; Path=/; Max-Age=0";
}

/**
 * 画面遷移の行き先。リンク (<a href>) なら href を、ボタンなら押して router.push の引数を返す。
 * どちらでも「戻るで元の画面に戻れる」遷移なので router.replace は使っていないことも確かめる
 */
export function destinationOf(el: HTMLElement, click: (el: HTMLElement) => void): string {
  const anchor = el.closest("a");
  if (anchor?.getAttribute("href")) return anchor.getAttribute("href")!;
  click(el);
  if (router.replace.mock.calls.length > 0) {
    throw new Error(`replace で遷移している: ${String(router.replace.mock.calls[0]?.[0])}`);
  }
  const last = router.push.mock.calls.at(-1)?.[0];
  if (last === undefined) throw new Error("遷移していない (href も router.push も無い)");
  return String(last);
}

/** 押せない状態か (button の disabled、またはリンクの aria-disabled) */
export function isInert(el: HTMLElement): boolean {
  const target = (el.closest("a,button") as HTMLElement | null) ?? el;
  return target.hasAttribute("disabled") || target.getAttribute("aria-disabled") === "true";
}

/** 同一オリジンの相対パスでないもの (旧 LoginForm.redirectTo.test.tsx から引き継いだ並び) */
export const UNSAFE_REDIRECTS: Array<[string, string]> = [
  ["プロトコル相対 //evil.com", "//evil.com"],
  ["バックスラッシュ /\\evil.com", "/\\evil.com"],
  ["エンコードで回避 /%2F%2Fevil.com", "/%2F%2Fevil.com"],
  ["絶対 URL", "https://evil.com/phish"],
  ["javascript:", "javascript:alert(1)"],
  [".. を含む", "/ja/../../evil"],
  ["/ で始まらない", "evil.com"],
  ["改行を含む", "/ja\r\nSet-Cookie: x=1"],
  ["エンコードしたバックスラッシュ /%5Cevil.com", "/%5Cevil.com"],
  ["エンコードした .. /ja/%2e%2e/evil", "/ja/%2e%2e/evil"],
];
