/**
 * 2026-12 セキュリティ修正 (SPRINT-CONTRACT.md) の静的な確認。ソースを読むだけで、実行はしない。
 *
 * - F2-4 / 裁定 D6: verify-session ルートとそのテストが無い (呼び出し元が無く、0行更新でも success を返していた)
 * - F3-3: web のソース (テストを除く) に handleGuestScan・reserveGuestScan・rate-limit・client-ip が残っていない
 * - F7-1: auth/callback 以外の全 API ルートが verifyAuth を通る (保護者の 403 / 判定エラーの 503 は
 *   verifyAuth の中で返すので、verifyAuth を通らないルートが増えると保護者が素通りする)。
 *   verifyAuth 自体の挙動は src/lib/__tests__/api-helpers.test.ts
 *
 * 見るファイルはすべて git で追跡されている (ローカルだけのファイルに依存しない)。
 */
import fs from "fs";
import path from "path";
import { describe, expect, it } from "vitest";

const SRC_ROOT = path.resolve(__dirname, "..");
const API_ROOT = path.join(SRC_ROOT, "app", "api");

const SOURCE_EXT = /\.(ts|tsx|js|jsx|mjs)$/;
const TEST_FILE = /\.(test|spec)\.[jt]sx?$/;
const SKIP_DIRS = new Set(["node_modules", "__tests__", "__mocks__", ".next"]);

function listFiles(root: string, { includeTests }: { includeTests: boolean }): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (includeTests || !SKIP_DIRS.has(entry.name)) walk(full);
      } else if (SOURCE_EXT.test(entry.name) && (includeTests || !TEST_FILE.test(entry.name))) {
        out.push(full);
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
        if (pattern.test(line)) hits.push(`${path.relative(SRC_ROOT, file)}:${i + 1}: ${line.trim()}`);
      });
  }
  return hits;
}

const sources = listFiles(SRC_ROOT, { includeTests: false });

describe("F2-4: verify-session ルートが無い", () => {
  it("src/app/api/stripe/verify-session ディレクトリ (route.ts とテスト) が存在しない", () => {
    expect(fs.existsSync(path.join(API_ROOT, "stripe"))).toBe(true); // 親は残る (checkout・portal)
    expect(fs.existsSync(path.join(API_ROOT, "stripe", "verify-session"))).toBe(false);
  });

  it("ソースから /api/stripe/verify-session を呼んでいない", () => {
    expect(grep(sources, /verify-session/)).toEqual([]);
  });
});

describe("F3-3: ゲスト経路の識別子がソースに残っていない", () => {
  it("走査対象が空でない (何も読まずに 0 件で通らない)", () => {
    expect(sources.some((f) => f.endsWith(path.join("app", "api", "scan-timesheet", "route.ts")))).toBe(true);
    expect(sources.some((f) => f.endsWith(path.join("lib", "api-helpers.ts")))).toBe(true);
  });

  it("handleGuestScan・reserveGuestScan・rate-limit・client-ip が 0 件", () => {
    expect(grep(sources, /handleGuestScan|reserveGuestScan|rollbackGuestScanCount|rate-limit|client-ip/)).toEqual([]);
  });

  it("lib/rate-limit.ts と lib/client-ip.ts が無い", () => {
    expect(fs.existsSync(path.join(SRC_ROOT, "lib", "rate-limit.ts"))).toBe(false);
    expect(fs.existsSync(path.join(SRC_ROOT, "lib", "client-ip.ts"))).toBe(false);
  });

  it("ゲスト用 RPC (reserve_guest_scan / release_guest_scan) をソースから呼んでいない", () => {
    expect(grep(sources, /reserve_guest_scan|release_guest_scan/)).toEqual([]);
  });
});

describe("F7-1: auth/callback 以外の全 API ルートが verifyAuth を通る", () => {
  const routes = listFiles(API_ROOT, { includeTests: false }).filter((f) => path.basename(f) === "route.ts");
  const rel = (f: string) => path.relative(API_ROOT, path.dirname(f)).split(path.sep).join("/");

  it("Contract に挙がったルートがすべて見つかる (走査漏れで素通りしない)", () => {
    const found = routes.map(rel);
    for (const expected of [
      "scan-timesheet",
      "user/delete",
      "user/status",
      "stripe/checkout",
      "stripe/portal",
      "subscription/status",
    ]) {
      expect(found).toContain(expected);
    }
  });

  it.each(
    listFiles(API_ROOT, { includeTests: false })
      .filter((f) => path.basename(f) === "route.ts")
      .map((f) => [path.relative(API_ROOT, path.dirname(f)).split(path.sep).join("/"), f] as const)
      .filter(([name]) => name !== "auth/callback"),
  )("%s は @/lib/api-helpers の verifyAuth を呼び、失敗時はその error を返す", (_name, file) => {
    const src = fs.readFileSync(file, "utf8");
    expect(src).toMatch(/import\s*\{[^}]*\bverifyAuth\b[^}]*\}\s*from\s*["']@\/lib\/api-helpers["']/);
    expect(src).toMatch(/\bverifyAuth\(\s*request\s*\)/);
  });
});
