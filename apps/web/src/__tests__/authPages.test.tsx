/**
 * scanner web の認証まわりのページ (Sprint Contract swim-hub/docs/specs/auth-entry.md 3・2-3)
 * - /[locale]/login/email・/[locale]/reset-password・/[locale]/update-password が在り、noindex
 * - 各ページが入口・メール画面・再設定の部品を描く (部品の振る舞いは components/auth/__tests__ で見る)
 * - sitemap に載せない (sitemap.test.ts でも見る)
 *
 * metadata はページか、同じ階層の layout のどちらに書いてもよい (S web は layout に書いている)。
 */
import fs from "node:fs";
import path from "node:path";
import type { Metadata } from "next";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import { authState, cleanupLocation, openAt, resetAuthApi } from "@/components/auth/__tests__/authHarness";

const APP_LOCALE_DIR = path.resolve(__dirname, "../app/[locale]");

type SegmentModule = {
  default?: (props: Record<string, unknown>) => unknown;
  metadata?: Metadata;
  generateMetadata?: (props: { params: Promise<{ locale: string }> }) => Promise<Metadata> | Metadata;
};

async function loadSegment(segment: string): Promise<{ page: SegmentModule | null; layout: SegmentModule | null }> {
  const load = async (file: string) => {
    const full = path.join(APP_LOCALE_DIR, segment, file);
    return fs.existsSync(full) ? ((await import(/* @vite-ignore */ full)) as SegmentModule) : null;
  };
  return { page: await load("page.tsx"), layout: await load("layout.tsx") };
}

async function metadataOf(mod: SegmentModule | null, locale: string): Promise<Metadata | null> {
  if (!mod) return null;
  if (mod.generateMetadata) return mod.generateMetadata({ params: Promise.resolve({ locale }) });
  return mod.metadata ?? null;
}

function isNoindex(meta: Metadata | null): boolean {
  const robots = meta?.robots;
  if (!robots) return false;
  if (typeof robots === "string") return /noindex/.test(robots);
  return robots.index === false;
}

beforeEach(() => {
  resetAuthApi();
});
afterEach(() => {
  cleanupLocation();
});

describe.each(["login/email", "reset-password", "update-password"])("/[locale]/%s", (segment) => {
  it("page.tsx が在る", () => {
    expect(fs.existsSync(path.join(APP_LOCALE_DIR, segment, "page.tsx"))).toBe(true);
  });

  it.each(["ja", "en"])("noindex (%s)", async (locale) => {
    const { page, layout } = await loadSegment(segment);
    const metas = [await metadataOf(page, locale), await metadataOf(layout, locale)];
    expect(metas.some(isNoindex)).toBe(true);
  });
});

describe("入口 /[locale]/login は検索に出す (noindex にしない)", () => {
  it("login の page / layout に noindex が無い", async () => {
    const { page, layout } = await loadSegment("login");
    const metas = [await metadataOf(page, "ja"), await metadataOf(layout, "ja")];
    expect(metas.some(isNoindex)).toBe(false);
  });
});

describe("ページが部品を描く", () => {
  async function renderPage(segment: string, url: string) {
    const { page } = await loadSegment(segment);
    expect(page?.default).toBeTypeOf("function");
    const element = await page!.default!({
      params: Promise.resolve({ locale: "ja" }),
      searchParams: Promise.resolve(Object.fromEntries(new URL(url, "http://x").searchParams)),
    });
    await openAt(url, element as ReactElement);
  }

  it("/ja/login は入口 (「SwimHub Scannerへようこそ」と3つのボタン)", async () => {
    await renderPage("login", "/ja/login");
    expect(await screen.findByRole("heading", { name: "SwimHub Scannerへようこそ" })).toBeInTheDocument();
    expect(screen.getByTestId("apple-signin-button")).toBeInTheDocument();
    expect(screen.getByTestId("google-signin-button")).toBeInTheDocument();
    expect(screen.getByTestId("email-continue-button")).toBeInTheDocument();
  });

  it("/ja/login/email はメール画面 (タブとログインの送信ボタン)", async () => {
    await renderPage("login/email", "/ja/login/email");
    expect(await screen.findByRole("heading", { name: "メールアドレスで続ける" })).toBeInTheDocument();
    expect(screen.getAllByRole("tab")).toHaveLength(2);
    expect(screen.getByTestId("email-submit-button")).toBeInTheDocument();
  });

  it("/ja/reset-password は再設定メールのフォーム", async () => {
    await renderPage("reset-password", "/ja/reset-password");
    await waitFor(() => expect(document.querySelector('input[type="email"]')).not.toBeNull());
    expect(document.querySelector('button[type="submit"]')).not.toBeNull();
  });

  it("/ja/update-password はセッションがあれば新しいパスワードのフォーム", async () => {
    authState.user = { id: "user-1", email: "taro@example.com" };
    await renderPage("update-password", "/ja/update-password");
    await waitFor(() => expect(document.querySelector('input[type="password"]')).not.toBeNull());
  });
});
