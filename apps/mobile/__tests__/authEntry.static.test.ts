/**
 * 入口を1画面にまとめる (Sprint Contract swim-hub/docs/specs/auth-entry.md) の静的な確認。
 * ソース・Maestro・i18n の定義を読むだけで、描画はしない (描画は authEntry.test.tsx と web の components/auth/__tests__)。
 *
 * - 3: (auth)/login-method・email-login・email-signup を消し、(auth)/email を足す。本番コードからの参照を付け替える
 * - 5 の 20: Maestro の login subflow が新しい入口 (get-started-email-button) を通る
 * - 4・5 の 19: 5ロケールに新しいキーがあり訳されている。消したキーへの参照が残っていない
 *   (mobile と web は同じ packages/i18n を使うので、web の参照もここで見る)
 *
 * 見るファイルはすべて git で追跡されている (ローカルだけのファイルに依存しない)。
 */
import fs from "fs";
import path from "path";
import { i18nResources } from "@swimhub-scanner/i18n";

const MOBILE_ROOT = path.resolve(__dirname, "..");
const SHARED_ROOT = path.resolve(MOBILE_ROOT, "../shared");
const WEB_SRC_ROOT = path.resolve(MOBILE_ROOT, "../web/src");
const AUTH_DIR = path.join(MOBILE_ROOT, "app", "(auth)");

const SOURCE_EXT = /\.(ts|tsx|js|jsx)$/;
const SKIP_DIRS = new Set(["node_modules", "__tests__", "__mocks__", ".expo", "ios", "android", "dist", ".next"]);

function listSources(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) walk(path.join(dir, entry.name));
      } else if (SOURCE_EXT.test(entry.name) && !/\.(test|spec)\.[jt]sx?$/.test(entry.name)) {
        out.push(path.join(dir, entry.name));
      }
    }
  };
  walk(root);
  return out;
}

function grep(files: string[], pattern: RegExp): string[] {
  const hits: string[] = [];
  for (const file of files) {
    fs.readFileSync(file, "utf8")
      .split("\n")
      .forEach((line, i) => {
        if (pattern.test(line)) hits.push(`${path.relative(MOBILE_ROOT, file)}:${i + 1}: ${line.trim()}`);
      });
  }
  return hits;
}

const mobileSources = listSources(MOBILE_ROOT);
const sharedSources = listSources(SHARED_ROOT);
const webSources = listSources(WEB_SRC_ROOT);

// ---------------------------------------------------------------------------
// ルート (Contract 3)
// ---------------------------------------------------------------------------

describe("(auth) の画面 (Contract 3)", () => {
  it("走査対象が空でない (何も読まずに 0 件で通らない)", () => {
    expect(mobileSources.some((f) => f.endsWith(path.join("app", "_layout.tsx")))).toBe(true);
    expect(webSources.some((f) => f.endsWith(path.join("components", "auth", "AuthProvider.tsx")))).toBe(true);
  });

  it.each(["get-started.tsx", "email.tsx", "reset-password.tsx", "_layout.tsx"])("app/(auth)/%s が在る", (file) => {
    expect(fs.existsSync(path.join(AUTH_DIR, file))).toBe(true);
  });

  it.each(["login-method.tsx", "email-login.tsx", "email-signup.tsx"])("app/(auth)/%s は消えている", (file) => {
    expect(fs.existsSync(path.join(AUTH_DIR, file))).toBe(false);
  });

  it("(auth)/_layout.tsx に消した画面の Screen 宣言が無い", () => {
    const layout = fs.readFileSync(path.join(AUTH_DIR, "_layout.tsx"), "utf8");
    expect(layout).not.toMatch(/name="(login-method|email-login|email-signup)"/);
  });

  it("本番コードから消した画面へ遷移しない (paywall・reset-password の戻り先などを付け替えた)", () => {
    expect(grep([...mobileSources, ...sharedSources], /\/\((auth|app)\)\/(login-method|email-login|email-signup)\b/)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Maestro (成功条件 20)
// ---------------------------------------------------------------------------

describe("Maestro のログイン subflow (成功条件 20)", () => {
  const maestroRoot = path.join(MOBILE_ROOT, ".maestro");
  const yamlFiles: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.ya?ml$/.test(entry.name)) yamlFiles.push(full);
    }
  };
  walk(maestroRoot);
  const login = fs.readFileSync(path.join(maestroRoot, "subflows", "login.yaml"), "utf8");

  it("入口の「メールアドレスで続ける」(get-started-email-button) からメール画面のログイン側へ進む", () => {
    const order = ["get-started-email-button", "login-email-input", "login-password-input", "login-submit-button"].map((id) =>
      login.indexOf(`id: "${id}"`),
    );
    for (const index of order) expect(index).toBeGreaterThanOrEqual(0);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it("どのフローも消した testID (get-started-login-link・login-email-method-button) を使わない", () => {
    expect(yamlFiles.length).toBeGreaterThan(0);
    expect(grep(yamlFiles, /get-started-login-link|login-email-method-button/)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// i18n (Contract 4・成功条件 19)
// ---------------------------------------------------------------------------

type Tree = { [key: string]: string | Tree };
const LOCALES = ["ja", "en", "de", "ko", "zh"] as const;

function flatten(tree: Tree, prefix = ""): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(tree)) {
    if (typeof v === "string") out[prefix + k] = v;
    else Object.assign(out, flatten(v, `${prefix}${k}.`));
  }
  return out;
}

const flat = Object.fromEntries(
  LOCALES.map((l) => [l, flatten(i18nResources[l].translation as unknown as Tree)]),
) as Record<(typeof LOCALES)[number], Record<string, string>>;

/** Contract 2-1・2-2 の文言 (ja) */
const NEW_KEYS_JA: Record<string, string> = {
  "auth.entry.title": "SwimHub Scanner", // 入口のタイトルはアプリ名だけ (2026-12-11 に「へようこそ」を外した)
  "auth.entry.withApple": "Appleで続ける",
  "auth.entry.withGoogle": "Googleで続ける",
  "auth.entry.withEmail": "メールアドレスで続ける",
  "auth.entry.crossAppNotice": "1つのアカウントで、SwimHub・Scanner・Timer すべてのアプリをご利用いただけます",
  "auth.emailAuth.title": "メールアドレスで続ける",
  "auth.emailAuth.tabLogin": "ログイン",
  "auth.emailAuth.tabSignup": "新規登録",
  "auth.emailAuth.submitLogin": "ログイン",
  "auth.emailAuth.submitSignup": "アカウントを作成",
  "auth.emailAuth.backToLogin": "ログインに戻る",
};

/**
 * 入口・メール画面に置き換わって使わなくなるキー (2026-12-10 に rg で、参照が消す画面・LoginForm の切り替えだけであることを実測)。
 * 「直近で利用」の auth.loginMethod.lastUsed と、reset-password が使う auth.backToLogin は残す
 */
const REMOVED_KEYS = [
  "auth.login",
  "auth.getStarted.title",
  "auth.getStarted.subtitle",
  "auth.getStarted.withApple",
  "auth.getStarted.withGoogle",
  "auth.getStarted.withEmail",
  "auth.getStarted.crossAppNotice",
  "auth.getStarted.haveAccount",
  "auth.getStarted.loginLink",
  "auth.loginMethod.title",
  "auth.loginMethod.subtitle",
  "auth.loginMethod.withApple",
  "auth.loginMethod.withGoogle",
  "auth.loginMethod.withEmail",
  "auth.emailLoginScreen.title",
  "auth.emailLoginScreen.submit",
  "auth.emailSignupScreen.title",
  "auth.emailSignupScreen.submit",
  "auth.hasAccount",
  "auth.noAccount",
  "auth.noAccountSignup",
  "auth.googleLogin",
  "auth.googleSignUp",
  "auth.appleLogin",
  "auth.appleSignUp",
  "auth.emailLogin",
  "auth.signUp",
  "auth.createAccount",
  "auth.tagline",
];

const KEPT_KEYS = ["auth.loginMethod.lastUsed", "auth.backToLogin"];

// かな (「・」U+30FB は ja 以外でも区切りに使いうるので除く)
const KANA = /[\u3040-\u309f\u30a0-\u30fa\u30fc-\u30ff]/;

describe("新しいキー (Contract 4)", () => {
  it.each(Object.entries(NEW_KEYS_JA))("ja の %s は「%s」", (key, value) => {
    expect(flat.ja[key]).toBe(value);
  });

  it.each(LOCALES.filter((l) => l !== "ja"))("%s に新しいキーが訳されて入っている (空でなく、かなが残っていない)", (locale) => {
    const problems = Object.keys(NEW_KEYS_JA).filter((key) => {
      const v = flat[locale][key];
      return typeof v !== "string" || v.trim().length === 0 || KANA.test(v);
    });
    expect(problems).toEqual([]);
  });

  it.each(LOCALES)("%s の auth.entry.title は正式名 (common.appName) そのもので、変数を使わない", (locale) => {
    const title = flat[locale]["auth.entry.title"] ?? "";
    expect(title).toBe(flat[locale]["common.appName"]);
    expect(title).not.toMatch(/\{\{|\{[a-zA-Z]/);
    expect(title).not.toMatch(/SH Scanner/);
  });

  it.each(LOCALES.filter((l) => l !== "ja"))("%s の訳は ja と同じ文字列をそのまま置いていない", (locale) => {
    const copied = Object.keys(NEW_KEYS_JA).filter(
      (key) => flat[locale][key] === flat.ja[key] && KANA.test(flat.ja[key] ?? ""),
    );
    expect(copied).toEqual([]);
  });

  it.each(LOCALES.filter((l) => l !== "ja"))("%s のキー集合が ja と一致する", (locale) => {
    expect(Object.keys(flat[locale]).sort()).toEqual(Object.keys(flat.ja).sort());
  });
});

describe("使わなくなったキー (Contract 4・成功条件 19)", () => {
  it.each(LOCALES)("%s から消えている", (locale) => {
    expect(REMOVED_KEYS.filter((k) => k in flat[locale])).toEqual([]);
  });

  it.each(LOCALES)("%s に残すキーは残っている", (locale) => {
    expect(KEPT_KEYS.filter((k) => !(k in flat[locale]))).toEqual([]);
  });

  it("消したキーを mobile・web・shared のどこからも参照していない", () => {
    const pattern = new RegExp(`["'\`](${REMOVED_KEYS.map((k) => k.replace(/\./g, "\\.")).join("|")})["'\`]`);
    expect(grep([...mobileSources, ...webSources, ...sharedSources], pattern)).toEqual([]);
  });

  it("本番コードの t(\"auth.…\") がすべて ja に在る (消したキーの参照が残っていない)", () => {
    const keys = Object.keys(flat.ja);
    const exists = (key: string) =>
      key in flat.ja ||
      `${key}_one` in flat.ja ||
      `${key}_other` in flat.ja ||
      keys.some((k) => k.startsWith(`${key}.`));
    const missing: string[] = [];
    for (const file of [...mobileSources, ...webSources, ...sharedSources]) {
      const src = fs.readFileSync(file, "utf8");
      for (const m of src.matchAll(/\bt\(\s*["'`](auth\.[A-Za-z0-9_.]+)["'`]/g)) {
        if (!exists(m[1]!)) missing.push(`${path.relative(MOBILE_ROOT, file)}: ${m[1]}`);
      }
    }
    expect(missing).toEqual([]);
  });
});
