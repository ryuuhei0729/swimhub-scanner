/**
 * プラン表示のコンポーネント (PlanComparisonTable / UsageIndicator / PlanFeatureList)
 *
 * Sprint Contract「ゲスト廃止とログアウト範囲の変更」(トラック1) 成功条件 12:
 * ゲストが無くなるので、比較表は free と premium の2列。free の日次1回・Premium の無制限は従来どおり。
 * 文言は t のモックでキーをそのまま出す。
 */
import React from "react";
import { fireEvent, render, screen } from "@testing-library/react-native";

jest.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => {
      if (!opts) return key;
      const { defaultValue: _d, ...rest } = opts;
      return Object.keys(rest).length > 0 ? `${key} ${JSON.stringify(rest)}` : key;
    },
  }),
}));

import { PlanComparisonTable } from "../PlanComparisonTable";
import { UsageIndicator } from "../UsageIndicator";
import { PlanFeatureList } from "../PlanFeatureList";

describe("PlanComparisonTable (成功条件 12)", () => {
  it.each(["free", "premium"] as const)("現在のプランが %s のとき、列は free と premium の2つだけ", async (plan) => {
    await render(<PlanComparisonTable currentPlan={plan} />);

    expect(screen.getByText("planComparison.columnFree")).toBeTruthy();
    expect(screen.getByText("planComparison.columnPremium")).toBeTruthy();
    expect(screen.queryByText("planComparison.columnGuest")).toBeNull();
    expect(screen.queryByText(/Guest/)).toBeNull();
  });

  it("各行に free と premium の値が出る (解析回数・選手数・広告)", async () => {
    await render(<PlanComparisonTable currentPlan="free" />);

    expect(screen.getByText("planComparison.scanCountFree")).toBeTruthy();
    expect(screen.getByText("planComparison.scanCountPremium")).toBeTruthy();
    expect(screen.getByText("planComparison.swimmerCountFree")).toBeTruthy();
    expect(screen.getByText("planComparison.swimmerCountPremium")).toBeTruthy();
    expect(screen.getByText("planComparison.featureAds")).toBeTruthy();
    expect(screen.queryByText("planComparison.scanCountGuest")).toBeNull();
    expect(screen.queryByText("planComparison.swimmerCountGuest")).toBeNull();
  });

  it("「現在のプラン」の印は1つだけ付く", async () => {
    await render(<PlanComparisonTable currentPlan="free" />);
    expect(screen.getAllByText("planComparison.current")).toHaveLength(1);
  });
});

describe("UsageIndicator (成功条件 8・12)", () => {
  it("free: 日次1回のうち使った回数を出し、アップグレードの導線は freeUpsell", async () => {
    const onUpsellPress = jest.fn();
    await render(<UsageIndicator plan="free" remaining={1} dailyLimit={1} onUpsellPress={onUpsellPress} />);

    expect(screen.getByText(`usageIndicator.usedOf ${JSON.stringify({ used: 0, limit: 1 })}`)).toBeTruthy();
    expect(screen.queryByText("usageIndicator.limitReached")).toBeNull();
    await fireEvent.press(screen.getByText("usageIndicator.freeUpsell"));
    expect(onUpsellPress).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("usageIndicator.guestUpsell")).toBeNull();
  });

  it("free で使い切ったら「上限に達しました」の印が出る (残り 0)", async () => {
    await render(<UsageIndicator plan="free" remaining={0} dailyLimit={1} onUpsellPress={jest.fn()} />);

    expect(screen.getByText(`usageIndicator.usedOf ${JSON.stringify({ used: 1, limit: 1 })}`)).toBeTruthy();
    expect(screen.getByText("usageIndicator.limitReached")).toBeTruthy();
  });

  it("premium: 無制限と出し、回数とアップグレードの導線は出さない", async () => {
    await render(<UsageIndicator plan="premium" remaining={null} dailyLimit={null} onUpsellPress={jest.fn()} />);

    expect(screen.getByText("usageIndicator.unlimited")).toBeTruthy();
    expect(screen.queryByText(/usageIndicator\.usedOf/)).toBeNull();
    expect(screen.queryByText("usageIndicator.freeUpsell")).toBeNull();
  });
});

describe("PlanFeatureList", () => {
  it("free: 無制限解析と広告なしは Premium で解放と出る。アカウント登録で解放は出さない (全員ログイン済み)", async () => {
    await render(<PlanFeatureList currentPlan="free" />);

    expect(screen.getAllByText("planFeature.unlockWithPremium")).toHaveLength(2);
    expect(screen.queryByText("planFeature.unlockWithAccount")).toBeNull();
  });

  it("premium: 解放条件は何も出ない", async () => {
    await render(<PlanFeatureList currentPlan="premium" />);

    // 空描画で素通りしないよう、リストが出ていることを先に確かめる
    expect(screen.getByText("planFeature.noAds")).toBeTruthy();
    expect(screen.queryByText("planFeature.unlockWithPremium")).toBeNull();
    expect(screen.queryByText("planFeature.unlockWithAccount")).toBeNull();
  });
});
