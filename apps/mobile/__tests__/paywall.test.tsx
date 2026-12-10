/**
 * scanner mobile の paywall (app/(app)/paywall.tsx)
 *
 * Sprint Contract「ゲスト廃止とログアウト範囲の変更」(トラック1) 成功条件 12:
 * ゲストが無くなり (app) にはログイン済みしか入れないので、paywall はログイン済みの free / premium だけを考える。
 * 購入・復元・Premium 表示が従来どおりで、プラン比較表は free と premium の2列。
 *
 * 以前このファイルにあった「ゲストガード」の it.todo (V-01〜V-08) は、ゲスト廃止で前提が無くなったので消した。
 * 未ログインで paywall に来たときの扱い (セッション切れ) は AuthGate が get-started へ送る
 * (__tests__/authDeepLinkTokenHash.test.tsx の AuthGate の describe)。
 */
import React from "react";
import { Alert } from "react-native";
import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import type { SubscriptionInfo } from "@swimhub-scanner/shared";

const mockPush = jest.fn();
const mockBack = jest.fn();
jest.mock("expo-router", () => ({
  useRouter: () => ({ push: mockPush, back: mockBack, replace: jest.fn() }),
}));

jest.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => {
      if (!opts) return key;
      const { defaultValue: _d, ...rest } = opts;
      return Object.keys(rest).length > 0 ? `${key} ${JSON.stringify(rest)}` : key;
    },
  }),
}));

type Pkg = { identifier: string; product: { price: number; priceString: string; pricePerMonthString?: string } };
const MONTHLY: Pkg = { identifier: "$rc_monthly", product: { price: 500, priceString: "¥500" } };
const ANNUAL: Pkg = {
  identifier: "$rc_annual",
  product: { price: 4800, priceString: "¥4,800", pricePerMonthString: "¥400" },
};
const PREMIUM_INFO = { entitlements: { active: { premium: { identifier: "premium" } } } };
const EMPTY_INFO = { entitlements: { active: {} } };

const mockGetOfferings = jest.fn();
const mockPurchasePackage = jest.fn();
const mockRestorePurchases = jest.fn();
jest.mock("@/lib/revenucat", () => {
  class RevenueCatNotInitializedError extends Error {}
  return {
    getOfferings: () => mockGetOfferings(),
    purchasePackage: (pkg: unknown) => mockPurchasePackage(pkg),
    restorePurchases: () => mockRestorePurchases(),
    RevenueCatNotInitializedError,
    PREMIUM_ENTITLEMENT_ID: "premium",
  };
});

type MockAuth = {
  user: { id: string; email: string } | null;
  isAuthenticated: boolean;
  subscription: SubscriptionInfo | null;
  applyCustomerInfo: jest.Mock;
};
let mockAuth: MockAuth;
jest.mock("@/contexts/AuthProvider", () => ({
  useAuth: () => mockAuth,
}));

import PaywallScreen from "../app/(app)/paywall";

const FREE: SubscriptionInfo = {
  plan: "free",
  status: null,
  cancelAtPeriodEnd: false,
  premiumExpiresAt: null,
  trialEnd: null,
};
const PREMIUM: SubscriptionInfo = { ...FREE, plan: "premium", status: "active" };

function loggedIn(subscription: SubscriptionInfo | null = FREE): MockAuth {
  return {
    user: { id: "user-1", email: "taro@example.com" },
    isAuthenticated: true,
    subscription,
    applyCustomerInfo: jest.fn(),
  };
}

let alertSpy: jest.SpyInstance;
let consoleErrorSpy: jest.SpyInstance;

beforeEach(() => {
  jest.clearAllMocks();
  mockAuth = loggedIn();
  mockGetOfferings.mockResolvedValue({ current: { monthly: MONTHLY, annual: ANNUAL } });
  mockPurchasePackage.mockResolvedValue(PREMIUM_INFO);
  mockRestorePurchases.mockResolvedValue(PREMIUM_INFO);
  alertSpy = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  consoleErrorSpy = jest.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  alertSpy.mockRestore();
  consoleErrorSpy.mockRestore();
});

async function renderLoaded() {
  await render(<PaywallScreen />);
  await waitFor(() => expect(mockGetOfferings).toHaveBeenCalled());
  await screen.findByText("paywall.title");
}

function alertTitles(): string[] {
  return alertSpy.mock.calls.map((c) => String(c[0]));
}

describe("paywall: ログイン済み free (成功条件 12)", () => {
  it("プラン比較表は free と premium の2列で、ゲストの列が無い", async () => {
    await renderLoaded();

    expect(screen.getByText("planComparison.columnFree")).toBeTruthy();
    expect(screen.getByText("planComparison.columnPremium")).toBeTruthy();
    expect(screen.queryByText("planComparison.columnGuest")).toBeNull();
  });

  it("購入ボタン・トライアルの注記・復元が出て、ログインを促す導線は出ない", async () => {
    await renderLoaded();

    expect(screen.getByText("paywall.startTrial")).toBeTruthy();
    expect(screen.getByText("paywall.trialNote")).toBeTruthy();
    expect(screen.getByText("paywall.restore")).toBeTruthy();
    expect(screen.queryByText("paywall.loginToUpgrade")).toBeNull();
  });

  it("購入は選んだ年額プランで purchasePackage を呼び、CustomerInfo を即時反映する", async () => {
    await renderLoaded();

    await fireEvent.press(screen.getByText("paywall.startTrial"));

    await waitFor(() => expect(mockPurchasePackage).toHaveBeenCalledTimes(1));
    expect(mockPurchasePackage).toHaveBeenCalledWith(ANNUAL);
    await waitFor(() => expect(mockAuth.applyCustomerInfo).toHaveBeenCalledWith(PREMIUM_INFO));
    expect(alertTitles()).toContain("paywall.purchaseSuccess");
    expect(mockPush).not.toHaveBeenCalledWith("/(auth)/login-method");
  });

  it("月額を選ぶと月額のパッケージで購入する", async () => {
    await renderLoaded();

    await fireEvent.press(screen.getByText("paywall.monthly"));
    await fireEvent.press(screen.getByText("paywall.startTrial"));

    await waitFor(() => expect(mockPurchasePackage).toHaveBeenCalledWith(MONTHLY));
  });

  it("購入をキャンセル (null) したら何も出さない", async () => {
    mockPurchasePackage.mockResolvedValue(null);
    await renderLoaded();

    await fireEvent.press(screen.getByText("paywall.startTrial"));

    await waitFor(() => expect(mockPurchasePackage).toHaveBeenCalledTimes(1));
    expect(mockAuth.applyCustomerInfo).not.toHaveBeenCalled();
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it("購入に失敗したら「購入に失敗しました」", async () => {
    mockPurchasePackage.mockRejectedValue(new Error("store error"));
    await renderLoaded();

    await fireEvent.press(screen.getByText("paywall.startTrial"));

    await waitFor(() => expect(alertSpy).toHaveBeenCalled());
    expect(alertSpy.mock.calls[0]![1]).toBe("paywall.purchaseFailed");
  });

  it("トライアル済みなら「登録する」になり、トライアルの注記は出ない", async () => {
    mockAuth = loggedIn({ ...FREE, trialEnd: "2026-01-01T00:00:00Z" });
    await renderLoaded();

    expect(screen.getByText("paywall.subscribe")).toBeTruthy();
    expect(screen.queryByText("paywall.trialNote")).toBeNull();
  });

  it("復元で Premium が見つかれば即時反映する", async () => {
    await renderLoaded();

    await fireEvent.press(screen.getByText("paywall.restore"));

    await waitFor(() => expect(mockRestorePurchases).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(mockAuth.applyCustomerInfo).toHaveBeenCalledWith(PREMIUM_INFO));
    expect(alertTitles()).toContain("paywall.restoreSuccess");
    expect(mockPush).not.toHaveBeenCalledWith("/(auth)/login-method");
  });

  it("復元で Premium が無ければ「復元できる購入がありません」で、反映しない", async () => {
    mockRestorePurchases.mockResolvedValue(EMPTY_INFO);
    await renderLoaded();

    await fireEvent.press(screen.getByText("paywall.restore"));

    await waitFor(() => expect(alertTitles()).toContain("paywall.restoreEmpty"));
    expect(mockAuth.applyCustomerInfo).not.toHaveBeenCalled();
  });

  it("オファリングが取れなければエラーと再試行を出す", async () => {
    mockGetOfferings.mockRejectedValueOnce(new Error("offline"));
    await renderLoaded();

    expect(screen.getByText("paywall.offeringsError")).toBeTruthy();
    expect(screen.queryByText("paywall.startTrial")).toBeNull();
    await fireEvent.press(screen.getByText("paywall.retry"));
    await waitFor(() => expect(mockGetOfferings).toHaveBeenCalledTimes(2));
  });
});

// auth-entry Contract (swim-hub/docs/specs/auth-entry.md 3): 未ログインの防御ガードの行き先を、消える login-method から入口 get-started へ
describe("paywall: 未ログインの防御ガード (auth-entry)", () => {
  function loggedOut(): MockAuth {
    return { user: null, isAuthenticated: false, subscription: null, applyCustomerInfo: jest.fn() };
  }

  it("未ログインで購入を押すと購入せず、入口 /(auth)/get-started へ push する", async () => {
    mockAuth = loggedOut();
    await renderLoaded();

    await fireEvent.press(screen.getByText("paywall.startTrial"));

    await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/(auth)/get-started"));
    expect(mockPush).not.toHaveBeenCalledWith("/(auth)/login-method");
    expect(mockPurchasePackage).not.toHaveBeenCalled();
  });
});

describe("paywall: Premium (成功条件 12)", () => {
  it("Premium なら「すでに Premium」と出し、購入ボタンは出さない", async () => {
    mockAuth = loggedIn(PREMIUM);
    await render(<PaywallScreen />);

    expect(await screen.findByText("paywall.alreadyPremium")).toBeTruthy();
    expect(screen.queryByText("paywall.startTrial")).toBeNull();
    expect(screen.queryByText("paywall.subscribe")).toBeNull();
  });
});
