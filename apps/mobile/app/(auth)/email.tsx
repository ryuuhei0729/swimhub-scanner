import React, { useMemo, useState } from "react";
import {
  View,
  Text,
  TextInput,
  Pressable,
  ActivityIndicator,
  Alert,
  StyleSheet,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  Linking,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Feather, Ionicons } from "@expo/vector-icons";
import { useRouter } from "expo-router";
import { useTranslation } from "react-i18next";
import { useAuth } from "@/contexts/AuthProvider";
import { supabase } from "@/lib/supabase";
import { colors, spacing, radius, fontSize } from "@/theme";
import { validatePassword, type PasswordChecks } from "@/utils/validatePassword";
import { isValidEmail } from "@/utils/validateEmail";

type Mode = "login" | "signup";

export default function EmailAuthScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const { signIn, signUp } = useAuth();

  const [mode, setMode] = useState<Mode>("login");
  const [name, setName] = useState("");
  // メールアドレスはタブを切り替えても残す。パスワードとエラーは切り替えで消す
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmSent, setConfirmSent] = useState(false);

  const passwordValidation = useMemo(() => validatePassword(password), [password]);

  const switchMode = (next: Mode) => {
    if (next === mode) return;
    setMode(next);
    setPassword("");
    setError(null);
  };

  const handleBack = () => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace("/(auth)/get-started");
    }
  };

  const handleBackToLogin = () => {
    setConfirmSent(false);
    setMode("login");
    setPassword("");
    setError(null);
  };

  // ---- ログイン ----

  const validateLogin = (): boolean => {
    if (!email.trim()) {
      setError(t("auth.emailLoginScreen.emailRequired"));
      return false;
    }
    if (!isValidEmail(email)) {
      setError(t("auth.emailLoginScreen.emailInvalid"));
      return false;
    }
    if (!password) {
      setError(t("auth.emailLoginScreen.passwordRequired"));
      return false;
    }
    return true;
  };

  const formatLoginError = (err: unknown): string => {
    const errorObj = err && typeof err === "object" ? (err as Record<string, unknown>) : {};
    const msg = typeof errorObj.message === "string" ? errorObj.message.toLowerCase() : "";

    if (msg.includes("invalid") && (msg.includes("credentials") || msg.includes("email"))) {
      return t("auth.emailLoginScreen.invalidCredentials");
    }
    if (msg.includes("email not confirmed")) {
      return t("auth.emailLoginScreen.emailNotConfirmed");
    }
    if (msg.includes("too many requests") || msg.includes("rate limit")) {
      return t("auth.emailLoginScreen.rateLimited");
    }
    if (msg.includes("network") || msg.includes("connection")) {
      return t("auth.emailLoginScreen.networkError");
    }
    return t("auth.emailLoginScreen.loginFailed");
  };

  const handleLogin = async () => {
    if (!validateLogin()) return;

    setLoading(true);
    setError(null);

    try {
      const { error: authError } = await signIn(email, password);
      if (authError) {
        setError(formatLoginError(authError));
      }
    } catch {
      setError(t("auth.emailLoginScreen.unexpectedError"));
    } finally {
      setLoading(false);
    }
  };

  const handleForgotPassword = async () => {
    const trimmedEmail = email.trim();
    if (!trimmedEmail || !isValidEmail(trimmedEmail)) {
      Alert.alert(
        t("auth.emailLoginScreen.resetEmailRequiredTitle"),
        t("auth.emailLoginScreen.resetEmailRequired"),
      );
      return;
    }

    if (!supabase) {
      Alert.alert(t("common.error"), t("auth.emailLoginScreen.resetFailed"));
      return;
    }

    setResetting(true);
    try {
      // reset-password 画面へ直接戻せるよう、パス付きの redirectTo を指定する
      // (_layout.tsx のグローバル deep link ハンドラがこのパスで recovery と判別する)。
      const { error: resetError } = await supabase.auth.resetPasswordForEmail(trimmedEmail, {
        redirectTo: "swimhub-scanner://reset-password",
      });

      if (resetError) {
        // 存在しないメールアドレスの場合、Supabase はメール列挙対策としてエラーを
        // 返さず成功と同じ扱いにする。ここに来るのはレート制限や設定不備など、
        // 実際にメール送信が行われなかったケースのみなので、失敗として伝える。
        const message = resetError.message?.toLowerCase() ?? "";
        const isRateLimited =
          message.includes("rate limit") || message.includes("too many requests");
        Alert.alert(
          t("common.error"),
          isRateLimited
            ? t("auth.emailLoginScreen.rateLimited")
            : t("auth.emailLoginScreen.resetFailed"),
        );
        return;
      }

      // アカウントの有無に関わらず同じメッセージを表示する（メール列挙対策）
      Alert.alert(
        t("auth.emailLoginScreen.resetSuccessTitle"),
        t("auth.emailLoginScreen.resetSuccessMessage"),
      );
    } catch {
      Alert.alert(t("common.error"), t("auth.emailLoginScreen.resetFailed"));
    } finally {
      setResetting(false);
    }
  };

  // ---- 新規登録 ----

  const validateSignup = (): boolean => {
    if (!name.trim()) {
      setError(t("auth.nameRequired"));
      return false;
    }
    if (!email.trim()) {
      setError(t("auth.emailSignupScreen.emailRequired"));
      return false;
    }
    if (!isValidEmail(email)) {
      setError(t("auth.emailSignupScreen.emailInvalid"));
      return false;
    }
    if (!password) {
      setError(t("auth.emailSignupScreen.passwordRequired"));
      return false;
    }
    const checks = passwordValidation.checks;
    if (!checks.minLength) {
      setError(t("auth.emailSignupScreen.passwordTooShort"));
      return false;
    }
    if (!checks.lowercase) {
      setError(t("auth.passwordMissingLowercase"));
      return false;
    }
    if (!checks.uppercase) {
      setError(t("auth.passwordMissingUppercase"));
      return false;
    }
    if (!checks.digit) {
      setError(t("auth.passwordMissingDigit"));
      return false;
    }
    if (!checks.symbol) {
      setError(t("auth.passwordMissingSymbol"));
      return false;
    }
    return true;
  };

  const formatSignupError = (err: unknown): string => {
    const errorObj = err && typeof err === "object" ? (err as Record<string, unknown>) : {};
    const msg = typeof errorObj.message === "string" ? errorObj.message.toLowerCase() : "";

    if (msg.includes("user already registered")) {
      return t("auth.emailSignupScreen.alreadyRegistered");
    }
    if (msg.includes("too many requests") || msg.includes("rate limit")) {
      return t("auth.emailSignupScreen.rateLimited");
    }
    if (msg.includes("network") || msg.includes("connection")) {
      return t("auth.emailSignupScreen.networkError");
    }
    return t("auth.emailSignupScreen.signupFailed");
  };

  const handleSignup = async () => {
    if (!validateSignup()) return;

    setLoading(true);
    setError(null);

    try {
      const { error: authError } = await signUp(email, password, name.trim());
      if (authError) {
        setError(formatSignupError(authError));
      } else {
        setConfirmSent(true);
      }
    } catch {
      setError(t("auth.emailSignupScreen.unexpectedError"));
    } finally {
      setLoading(false);
    }
  };

  const submitButton = (testID: string, label: string, onPress: () => void) => (
    <Pressable
      testID={testID}
      style={({ pressed }) => [
        styles.submitButton,
        loading && styles.submitButtonDisabled,
        pressed && !loading && styles.submitButtonPressed,
      ]}
      onPress={onPress}
      disabled={loading}
    >
      {loading ? (
        <ActivityIndicator color={colors.white} />
      ) : (
        <Text style={styles.submitButtonText}>{label}</Text>
      )}
    </Pressable>
  );

  return (
    <SafeAreaView style={styles.container} edges={["top", "left", "right", "bottom"]}>
      <View style={styles.header}>
        <Pressable
          testID="email-auth-back-button"
          style={styles.backButton}
          onPress={handleBack}
          accessibilityRole="button"
          accessibilityLabel={t("common.back")}
        >
          <Feather name="arrow-left" size={24} color={colors.text} />
        </Pressable>
      </View>

      <KeyboardAvoidingView
        style={styles.keyboardView}
        behavior={Platform.OS === "ios" ? "padding" : "height"}
      >
        <ScrollView
          contentContainerStyle={styles.scrollContent}
          keyboardShouldPersistTaps="handled"
        >
          <View style={styles.formContainer}>
            <Text style={styles.title}>{t("auth.emailAuth.title")}</Text>

            {confirmSent ? (
              <View testID="signup-confirm-sent" style={styles.confirmSent}>
                <Text style={styles.confirmTitle}>{t("auth.confirmEmailSent")}</Text>
                <Text style={styles.confirmDesc}>{t("auth.confirmEmailDesc")}</Text>
                <Pressable
                  testID="signup-back-to-login-button"
                  style={({ pressed }) => [styles.submitButton, pressed && styles.submitButtonPressed]}
                  onPress={handleBackToLogin}
                  accessibilityRole="button"
                >
                  <Text style={styles.submitButtonText}>{t("auth.emailAuth.backToLogin")}</Text>
                </Pressable>
              </View>
            ) : (
              <>
                <View style={styles.segment} accessibilityRole="tablist">
                  {(["login", "signup"] as const).map((m) => {
                    const selected = mode === m;
                    const label = m === "login" ? t("auth.emailAuth.tabLogin") : t("auth.emailAuth.tabSignup");
                    return (
                      <Pressable
                        key={m}
                        testID={`email-auth-tab-${m}`}
                        style={[styles.segmentItem, selected && styles.segmentItemSelected]}
                        onPress={() => switchMode(m)}
                        accessibilityRole="tab"
                        accessibilityState={{ selected }}
                        accessibilityLabel={label}
                      >
                        <Text style={[styles.segmentText, selected && styles.segmentTextSelected]}>
                          {label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>

                {error && (
                  <View style={styles.errorContainer}>
                    <Text style={styles.errorText}>{error}</Text>
                  </View>
                )}

                {mode === "login" ? (
                  <View style={styles.form}>
                    <View style={styles.inputGroup}>
                      <Text style={styles.label}>{t("auth.emailLabel")}</Text>
                      <TextInput
                        testID="login-email-input"
                        style={styles.input}
                        placeholder="your@email.com"
                        placeholderTextColor={colors.mutedLight}
                        value={email}
                        onChangeText={setEmail}
                        autoCapitalize="none"
                        autoComplete="email"
                        keyboardType="email-address"
                        textContentType="emailAddress"
                        editable={!loading}
                      />
                    </View>

                    <View style={styles.inputGroup}>
                      <Text style={styles.label}>{t("auth.passwordLabel")}</Text>
                      <TextInput
                        testID="login-password-input"
                        style={styles.input}
                        placeholder={t("auth.emailLoginScreen.passwordPlaceholder")}
                        placeholderTextColor={colors.mutedLight}
                        value={password}
                        onChangeText={setPassword}
                        secureTextEntry
                        autoCapitalize="none"
                        autoComplete="password"
                        textContentType="password"
                        editable={!loading}
                      />
                    </View>

                    {submitButton("login-submit-button", t("auth.emailAuth.submitLogin"), handleLogin)}

                    <Pressable
                      testID="login-forgot-password-button"
                      style={styles.forgotPasswordButton}
                      onPress={handleForgotPassword}
                      disabled={resetting}
                    >
                      {resetting ? (
                        <ActivityIndicator color={colors.primary} size="small" />
                      ) : (
                        <Text style={styles.forgotPasswordText}>
                          {t("auth.emailLoginScreen.forgotPassword")}
                        </Text>
                      )}
                    </Pressable>
                  </View>
                ) : (
                  <View style={styles.form}>
                    <View style={styles.inputGroup}>
                      <Text style={styles.label}>{t("auth.nameLabel")}</Text>
                      <TextInput
                        testID="signup-name-input"
                        style={styles.input}
                        placeholder={t("auth.namePlaceholder")}
                        placeholderTextColor={colors.mutedLight}
                        value={name}
                        onChangeText={setName}
                        autoCapitalize="words"
                        textContentType="name"
                        editable={!loading}
                      />
                    </View>

                    <View style={styles.inputGroup}>
                      <Text style={styles.label}>{t("auth.emailLabel")}</Text>
                      <TextInput
                        testID="signup-email-input"
                        style={styles.input}
                        placeholder="your@email.com"
                        placeholderTextColor={colors.mutedLight}
                        value={email}
                        onChangeText={setEmail}
                        autoCapitalize="none"
                        autoComplete="email"
                        keyboardType="email-address"
                        textContentType="emailAddress"
                        editable={!loading}
                      />
                    </View>

                    <View style={styles.inputGroup}>
                      <Text style={styles.label}>{t("auth.passwordLabel")}</Text>
                      <TextInput
                        testID="signup-password-input"
                        style={styles.input}
                        placeholder={t("auth.passwordPlaceholder")}
                        placeholderTextColor={colors.mutedLight}
                        value={password}
                        onChangeText={setPassword}
                        secureTextEntry
                        autoCapitalize="none"
                        autoComplete="password"
                        textContentType="newPassword"
                        editable={!loading}
                      />
                      <PasswordRequirementsList checks={passwordValidation.checks} />
                    </View>

                    {submitButton("signup-submit-button", t("auth.emailAuth.submitSignup"), handleSignup)}
                  </View>
                )}
              </>
            )}
          </View>

          {mode === "signup" && !confirmSent && (
            <View style={styles.legalContainer}>
              <Text style={styles.legalText}>
                {t("auth.termsAgreement")}
                <Text
                  style={styles.legalLink}
                  onPress={() => Linking.openURL("https://scanner.swim-hub.app/terms")}
                >
                  {t("auth.terms")}
                </Text>
                {t("auth.and")}
                <Text
                  style={styles.legalLink}
                  onPress={() => Linking.openURL("https://scanner.swim-hub.app/privacy")}
                >
                  {t("auth.privacy")}
                </Text>
                {t("auth.termsAgreementEnd")}
              </Text>
            </View>
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

function PasswordRequirementsList({ checks }: { checks: PasswordChecks }) {
  const { t } = useTranslation();
  const items: { key: keyof PasswordChecks; label: string }[] = [
    { key: "minLength", label: t("auth.passwordRequirements.minLength") },
    { key: "lowercase", label: t("auth.passwordRequirements.lowercase") },
    { key: "uppercase", label: t("auth.passwordRequirements.uppercase") },
    { key: "digit", label: t("auth.passwordRequirements.digit") },
    { key: "symbol", label: t("auth.passwordRequirements.symbol") },
  ];
  return (
    <View style={styles.requirements}>
      <Text style={styles.requirementsTitle}>{t("auth.passwordRequirements.title")}</Text>
      {items.map(({ key, label }) => {
        const met = checks[key];
        return (
          <View key={key} style={styles.requirementRow}>
            <Ionicons
              name={met ? "checkmark-circle" : "ellipse-outline"}
              size={14}
              color={met ? "#10B981" : colors.mutedLight}
            />
            <Text style={[styles.requirementText, met && styles.requirementTextMet]}>{label}</Text>
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.background,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
  },
  backButton: {
    padding: spacing.sm,
  },
  keyboardView: {
    flex: 1,
  },
  scrollContent: {
    flexGrow: 1,
    paddingHorizontal: spacing.xl,
    paddingBottom: spacing.xl,
  },
  formContainer: {
    width: "100%",
    maxWidth: 400,
    alignSelf: "center",
  },
  title: {
    fontSize: fontSize["3xl"],
    fontWeight: "bold",
    color: colors.text,
    marginBottom: spacing.lg,
  },
  segment: {
    flexDirection: "row",
    backgroundColor: colors.primaryLight,
    borderRadius: radius.lg,
    padding: 3,
    marginBottom: spacing.xl,
  },
  segmentItem: {
    flex: 1,
    alignItems: "center",
    paddingVertical: spacing.sm,
    borderRadius: radius.md,
  },
  segmentItemSelected: {
    backgroundColor: colors.surface,
  },
  segmentText: {
    fontSize: fontSize.md,
    fontWeight: "500",
    color: colors.muted,
  },
  segmentTextSelected: {
    fontWeight: "700",
    color: colors.primary,
  },
  errorContainer: {
    backgroundColor: colors.errorBackground,
    borderColor: colors.errorBorder,
    borderWidth: 1,
    borderRadius: radius.md,
    padding: spacing.md,
    marginBottom: spacing.lg,
  },
  errorText: {
    color: colors.destructive,
    fontSize: fontSize.md,
    lineHeight: 20,
  },
  form: {
    gap: spacing.lg,
  },
  inputGroup: {
    gap: spacing.sm,
  },
  label: {
    fontSize: fontSize.md,
    fontWeight: "500",
    color: colors.textSecondary,
  },
  input: {
    borderWidth: 1,
    borderColor: colors.borderLight,
    borderRadius: radius.md,
    padding: spacing.md,
    fontSize: fontSize.lg,
    color: colors.text,
    backgroundColor: colors.surface,
  },
  submitButton: {
    backgroundColor: colors.primary,
    borderRadius: radius.md,
    padding: 14,
    alignItems: "center",
    justifyContent: "center",
    marginTop: spacing.sm,
  },
  submitButtonDisabled: {
    opacity: 0.5,
  },
  submitButtonPressed: {
    backgroundColor: colors.primaryDark,
  },
  submitButtonText: {
    color: colors.white,
    fontSize: fontSize.lg,
    fontWeight: "600",
  },
  forgotPasswordButton: {
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: spacing.sm,
  },
  forgotPasswordText: {
    color: colors.primary,
    fontSize: fontSize.md,
    fontWeight: "500",
  },
  confirmSent: {
    gap: spacing.md,
  },
  confirmTitle: {
    fontSize: fontSize.xl,
    fontWeight: "600",
    color: colors.text,
  },
  confirmDesc: {
    fontSize: fontSize.md,
    color: colors.textSecondary,
    lineHeight: 20,
  },
  legalContainer: {
    paddingVertical: spacing.xl,
    paddingHorizontal: spacing.sm,
    alignItems: "center",
  },
  legalText: {
    fontSize: fontSize.sm,
    color: colors.mutedLight,
    textAlign: "center",
    lineHeight: 18,
  },
  legalLink: {
    color: colors.primary,
    fontWeight: "500",
  },
  requirements: {
    marginTop: spacing.xs,
    gap: 4,
  },
  requirementsTitle: {
    fontSize: fontSize.sm,
    color: colors.textSecondary,
    fontWeight: "500",
    marginBottom: 2,
  },
  requirementRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  requirementText: {
    fontSize: fontSize.sm,
    color: colors.mutedLight,
  },
  requirementTextMet: {
    color: "#10B981",
  },
});
