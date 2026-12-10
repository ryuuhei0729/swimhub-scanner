/**
 * get-started 画面
 * - 戻るボタン: 起動直後は AuthGate が router.replace で表示するため戻り先が無く、戻るボタンを出しても
 *   何も起きない。戻り先がある時（push で来た時）だけ表示することを確認する。
 * - ゲスト廃止 (トラック1 成功条件 1・2): ゲストを選ぶボタンが無く、「アカウントをお持ちの方は ログイン」
 *   (testID get-started-login-link) で /(auth)/login-method へ push する。
 *   ログインが必要な理由は出さない (オーナーの決定 3) ことは、キー名を当て推量で否定するテストしか書けないので手動で確かめる。
 */
import { render, screen, fireEvent } from "@testing-library/react-native";
import GetStartedScreen from "../app/(auth)/get-started";

const mockBack = jest.fn();
const mockCanGoBack = jest.fn();
const mockPush = jest.fn();
const mockReplace = jest.fn();

jest.mock("expo-router", () => ({
  useRouter: () => ({
    back: mockBack,
    canGoBack: mockCanGoBack,
    push: mockPush,
    replace: mockReplace,
  }),
}));

jest.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts && Object.keys(opts).length > 0 ? `${key} ${JSON.stringify(opts)}` : key,
  }),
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
    isAvailable: false,
  }),
}));

// ゲスト廃止後の get-started は AuthProvider の操作を使わない想定。import が残っていても落ちないよう空の値を返す
jest.mock("@/contexts/AuthProvider", () => ({
  useAuth: () => ({}),
}));

describe("GetStartedScreen の戻るボタン", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("起動直後（戻り先が無い）は戻るボタンを表示しない", async () => {
    mockCanGoBack.mockReturnValue(false);
    await render(<GetStartedScreen />);

    expect(screen.queryByTestId("get-started-back-button")).toBeNull();
    // 画面自体は表示されている
    expect(screen.getByText("auth.getStarted.title")).toBeTruthy();
  });

  it("他画面から遷移してきた（戻り先がある）場合は表示し、押すと戻る", async () => {
    mockCanGoBack.mockReturnValue(true);
    await render(<GetStartedScreen />);

    fireEvent.press(screen.getByTestId("get-started-back-button"));
    expect(mockBack).toHaveBeenCalledTimes(1);
  });
});

describe("GetStartedScreen — ゲスト廃止 (成功条件 1・2)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockCanGoBack.mockReturnValue(false);
  });

  it("ゲストを選ぶボタンが無い", async () => {
    await render(<GetStartedScreen />);

    expect(screen.queryByTestId("get-started-guest-button")).toBeNull();
    expect(screen.queryByText(/auth\.guestModeWithLimit/)).toBeNull();
    expect(screen.queryByText(/guest/i)).toBeNull();
  });

  it("「アカウントをお持ちの方は」「ログイン」のリンクがある", async () => {
    await render(<GetStartedScreen />);

    const link = screen.getByTestId("get-started-login-link");
    expect(link).toBeTruthy();
    expect(screen.getByText(/auth\.getStarted\.haveAccount/)).toBeTruthy();
    expect(screen.getByText(/auth\.getStarted\.loginLink/)).toBeTruthy();
  });

  it("ログインを押すと /(auth)/login-method へ push する (replace ではない)", async () => {
    await render(<GetStartedScreen />);

    await fireEvent.press(screen.getByTestId("get-started-login-link"));

    expect(mockPush).toHaveBeenCalledTimes(1);
    expect(mockPush).toHaveBeenCalledWith("/(auth)/login-method");
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it("新規登録の Google・メールのボタンは従来どおり (メールは /(auth)/email-signup)", async () => {
    await render(<GetStartedScreen />);

    expect(screen.getByText("auth.getStarted.withGoogle")).toBeTruthy();
    await fireEvent.press(screen.getByLabelText("auth.getStarted.withEmail"));
    expect(mockPush).toHaveBeenCalledWith("/(auth)/email-signup");
  });
});
