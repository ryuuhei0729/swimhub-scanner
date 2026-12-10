/**
 * ゲスト廃止 (Sprint Contract トラック1 D2) の静的な確認。ソースと i18n の定義を読むだけで、描画はしない。
 *
 * - 成功条件 4: 本番コード (テストを除く) の mobile と apps/shared に、ゲストの識別子が 0 件
 *   (scanner web のサーバー経路 `apps/web` の X-Guest-Mode・reserveGuestScan は対象外なので読まない)
 * - 成功条件 9: /api/user/migrate-tokens を呼ばない
 * - D2: (app)/login-method・email-login・email-signup の再エクスポートと Screen 宣言を消す
 * - 成功条件 5: 5ロケールのキー集合が一致し、新しいキーがあり、mobile だけが使っていたゲスト用のキーが消える。
 *   web が使うキー (scanner.loginToScan・scannerHandoff.loginRequired/goToLogin/goToSignUp) は残す
 *   (apps/web/src/components/scanner/ScannerFlow.tsx が使っている。2026-12-07 に rg で実測)
 *
 * 見るファイルはすべて git で追跡されている (ローカルだけのファイルに依存しない)。
 */
import fs from "fs";
import path from "path";
import { i18nResources } from "@swimhub-scanner/i18n";

const MOBILE_ROOT = path.resolve(__dirname, "..");
const SHARED_ROOT = path.resolve(MOBILE_ROOT, "../shared");
const WEB_SRC_ROOT = path.resolve(MOBILE_ROOT, "../web/src");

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

const mobileSources = listSources(MOBILE_ROOT).filter((f) => !f.includes(`${path.sep}node_modules${path.sep}`));
const sharedSources = listSources(SHARED_ROOT);

describe("ソースにゲストの識別子が残っていない (成功条件 4・9)", () => {
  it("走査対象が空でない (何も読まずに 0 件で通らない)", () => {
    expect(mobileSources.some((f) => f.endsWith(path.join("contexts", "AuthProvider.tsx")))).toBe(true);
    expect(mobileSources.some((f) => f.endsWith(path.join("app", "_layout.tsx")))).toBe(true);
    expect(sharedSources.some((f) => f.endsWith(path.join("types", "auth.ts")))).toBe(true);
  });

  it("契約の rg パターンが mobile と apps/shared で 0 件", () => {
    const pattern =
      /guestMode|continueAsGuest|isGuest|enterGuestMode|exitGuestMode|guest-daily-limit|GuestExportIndicator|guestApiRequest|guestScanTimesheet|migrate-tokens|returnWithoutLogin/;
    expect(grep([...mobileSources, ...sharedSources], pattern)).toEqual([]);
  });

  it("mobile からゲスト用の解析ヘッダー (X-Guest-Mode) と PLAN_LIMITS.guest を使わない", () => {
    expect(grep(mobileSources, /X-Guest-Mode|PLAN_LIMITS\.guest|PLAN_LIMITS\[\s*["']guest["']\s*\]/)).toEqual([]);
  });

  it("lib/guest-daily-limit.ts が無い", () => {
    expect(fs.existsSync(path.join(MOBILE_ROOT, "lib", "guest-daily-limit.ts"))).toBe(false);
  });
});

describe("(app) 内のログイン画面の再エクスポートが無い (D2)", () => {
  it.each(["login-method.tsx", "email-login.tsx", "email-signup.tsx"])("app/(app)/%s が無い", (file) => {
    expect(fs.existsSync(path.join(MOBILE_ROOT, "app", "(app)", file))).toBe(false);
    // (auth) 側は残る
    expect(fs.existsSync(path.join(MOBILE_ROOT, "app", "(auth)", file))).toBe(true);
  });

  it("(app)/_layout.tsx に login-method・email-login・email-signup の Screen 宣言が無い", () => {
    const layout = fs.readFileSync(path.join(MOBILE_ROOT, "app", "(app)", "_layout.tsx"), "utf8");
    expect(layout).toContain('name="index"');
    expect(layout).not.toMatch(/name="(login-method|email-login|email-signup)"/);
  });

  it("本番コードから (app) のログイン画面へ遷移しない", () => {
    expect(grep(mobileSources, /\/\(app\)\/(login-method|email-login|email-signup)/)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// i18n (成功条件 5)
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

/** mobile だけが使っていたゲスト用のキー (web では未使用。2026-12-07 に rg で実測) */
const REMOVED_KEYS = [
  "auth.guestModeWithLimit",
  "scanner.registerForMore",
  "scanner.createFreeAccount",
  "scanner.registerAccount",
  "scanner.dailyLimitGuest",
  "scanner.dailyLimitRegisterLink",
  "scanner.registerForDaily",
  "scanner.guestMode",
  "scanner.guestLimitHint",
  "scanner.registerUnlockHint",
  "usageIndicator.guestUpsell",
  "planComparison.columnGuest",
  "planComparison.scanCountGuest",
  "planComparison.swimmerCountGuest",
  // ゲスト廃止で表示する場面が無くなったので消した (paywall のログイン導線・PlanFeatureList の「アカウント登録で解放」)
  "paywall.loginToUpgrade",
  "planFeature.unlockWithAccount",
];

/** web が使っているので残すキー */
const KEPT_FOR_WEB = [
  "scanner.loginToScan",
  "scannerHandoff.loginRequired",
  "scannerHandoff.goToLogin",
  "scannerHandoff.goToSignUp",
];

const NEW_KEYS = { "auth.getStarted.haveAccount": "アカウントをお持ちの方は", "auth.getStarted.loginLink": "ログイン" };

describe("i18n (成功条件 5)", () => {
  it.each(LOCALES.filter((l) => l !== "ja"))("%s のキー集合が ja と一致する", (locale) => {
    expect(Object.keys(flat[locale]).sort()).toEqual(Object.keys(flat.ja).sort());
  });

  it.each(Object.entries(NEW_KEYS))("ja の %s は「%s」", (key, value) => {
    expect(flat.ja[key]).toBe(value);
  });

  it.each(LOCALES.filter((l) => l !== "ja"))("%s に新しいキーが訳されて入っている (空でなく、かなが残っていない)", (locale) => {
    for (const key of Object.keys(NEW_KEYS)) {
      const v = flat[locale][key];
      expect(typeof v).toBe("string");
      expect(v!.trim().length).toBeGreaterThan(0);
      expect(v).not.toMatch(/[\u3040-\u30ff]/);
    }
  });

  it.each(LOCALES)("%s からゲスト用のキーが消えている", (locale) => {
    expect(REMOVED_KEYS.filter((k) => k in flat[locale])).toEqual([]);
  });

  it.each(LOCALES)("%s に web が使うキーが残っている", (locale) => {
    expect(KEPT_FOR_WEB.filter((k) => !(k in flat[locale]))).toEqual([]);
  });

  it("消したキーを mobile・web のどこからも参照していない", () => {
    const webSources = listSources(WEB_SRC_ROOT);
    const pattern = new RegExp(`["'\`](${REMOVED_KEYS.map((k) => k.replace(/\./g, "\\.")).join("|")})["'\`]`);
    expect(grep([...mobileSources, ...webSources, ...sharedSources], pattern)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// ストア提出物と E2E フロー (D2)
// ---------------------------------------------------------------------------

describe("release_notes と Maestro のゲスト前提 (D2)", () => {
  const metadataRoot = path.join(MOBILE_ROOT, "fastlane", "metadata");
  const notes = fs
    .readdirSync(metadataRoot)
    .map((locale) => path.join(metadataRoot, locale, "release_notes.txt"))
    .filter((f) => fs.existsSync(f));

  it("release_notes.txt が全ロケール分ある (ja を含む)", () => {
    expect(notes.length).toBeGreaterThanOrEqual(5);
    expect(notes.some((f) => f.includes(`${path.sep}ja${path.sep}`))).toBe(true);
  });

  it("どの release_notes.txt にも「ゲストモード」の行が残っていない", () => {
    const pattern = /ゲスト|guest|Gastmodus|게스트|访客|游客/i;
    expect(grep(notes, pattern)).toEqual([]);
  });

  it("Maestro のログイン subflow が get-started-guest-button を使わない", () => {
    const login = fs.readFileSync(path.join(MOBILE_ROOT, ".maestro", "subflows", "login.yaml"), "utf8");
    expect(login).not.toContain("get-started-guest-button");
    expect(login).not.toContain("home-login-chip");
  });
});
