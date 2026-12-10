/**
 * ログイン手法選択画面の「直近で利用」バッジ:
 * 記録された手法のボタンにだけバッジが付き、読み上げラベルに「直近で利用」が含まれる。
 *
 * ゲスト廃止 (トラック1 D2): (app)/login-method・email-login・email-signup の再エクスポートを消すので、
 * ログイン方法の画面からの遷移先は常に (auth) グループ。(app) 側のルートはもう無い。
 */
import React from "react";
import { render, screen } from "@testing-library/react-native";

const mockPush = jest.fn();
let mockSegments: string[] = ["(auth)"];
jest.mock("expo-router", () => ({
  useRouter: () => ({ push: mockPush }),
  useSegments: () => mockSegments,
}));
jest.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
jest.mock("@/hooks/useGoogleAuth", () => ({
  useGoogleAuth: () => ({
    signInWithGoogle: jest.fn(),
    loading: false,
    error: null,
    clearError: jest.fn(),
  }),
}));
jest.mock("@/hooks/useAppleAuth", () => ({
  useAppleAuth: () => ({
    signInWithApple: jest.fn(),
    loading: false,
    error: null,
    clearError: jest.fn(),
    isAvailable: true,
  }),
}));

import { fireEvent } from "@testing-library/react-native";
import { Platform } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import LoginMethodScreen from "../app/(auth)/login-method";

describe("LoginMethodScreen — 直近で利用バッジ", () => {
  const originalOS = Platform.OS;
  beforeAll(() => {
    // AppleLoginButton は iOS 以外では描画しない
    Object.defineProperty(Platform, "OS", { get: () => "ios" });
  });
  afterAll(() => {
    Object.defineProperty(Platform, "OS", { get: () => originalOS });
  });
  beforeEach(async () => {
    await AsyncStorage.clear();
  });

  it("記録が無ければバッジを出さない", async () => {
    await render(<LoginMethodScreen />);
    // 読み込み完了を待つ (Email ボタンは常にある)
    await screen.findByLabelText("auth.loginMethod.withEmail");
    expect(
      screen.queryByText("auth.loginMethod.lastUsed", { includeHiddenElements: true }),
    ).toBeNull();
  });

  it.each([
    ["apple", "auth.loginMethod.withApple", "login-last-used-apple"],
    ["google", "auth.loginMethod.withGoogle", "login-last-used-google"],
    ["email", "auth.loginMethod.withEmail", "login-last-used-email"],
  ])(
    "%s が記録されていれば該当ボタンにバッジが付き、読み上げラベルに含まれる",
    async (method, label, badgeId) => {
      await AsyncStorage.setItem("last-login-method", method);
      await render(<LoginMethodScreen />);
      const hidden = { includeHiddenElements: true };
      expect(await screen.findByTestId(badgeId, hidden)).toBeTruthy();
      expect(screen.getAllByText("auth.loginMethod.lastUsed", hidden)).toHaveLength(1);
      // バッジ自体は読み上げ対象外で、ボタンの読み上げラベルに含まれる
      expect(screen.queryByTestId(badgeId)).toBeNull();
      expect(screen.getByLabelText(`${label}, auth.loginMethod.lastUsed`)).toBeTruthy();
    },
  );
});

describe("LoginMethodScreen — 遷移先は (auth) グループだけ (ゲスト廃止 D2)", () => {
  beforeEach(async () => {
    mockPush.mockClear();
    mockSegments = ["(auth)"];
    await AsyncStorage.clear();
  });

  it("メールでログインは /(auth)/email-login へ push する", async () => {
    await render(<LoginMethodScreen />);
    await fireEvent.press(await screen.findByTestId("login-email-method-button"));
    expect(mockPush).toHaveBeenCalledWith("/(auth)/email-login");
  });

  it("ルートが (app) と報告されても /(app)/email-login (削除されるルート) へは行かない", async () => {
    mockSegments = ["(app)"];
    await render(<LoginMethodScreen />);
    await fireEvent.press(await screen.findByTestId("login-email-method-button"));
    expect(mockPush).toHaveBeenCalledWith("/(auth)/email-login");
    expect(mockPush).not.toHaveBeenCalledWith("/(app)/email-login");
  });

  it("「アカウントをお持ちでない方は 新規登録」は /(auth)/get-started へ push する", async () => {
    await render(<LoginMethodScreen />);
    await fireEvent.press(await screen.findByLabelText("auth.noAccountSignup"));
    expect(mockPush).toHaveBeenCalledWith("/(auth)/get-started");
  });
});
