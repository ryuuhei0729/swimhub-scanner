import React, { useEffect, useState } from "react";
import { View, Text, Pressable, StyleSheet, Linking, Image, ScrollView } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useRouter } from "expo-router";
import { Feather } from "@expo/vector-icons";
import { useTranslation } from "react-i18next";
import { useGoogleAuth } from "@/hooks/useGoogleAuth";
import { useAppleAuth } from "@/hooks/useAppleAuth";
import { AppleLoginButton } from "@/components/auth/AppleLoginButton";
import { GoogleLoginButton } from "@/components/auth/GoogleLoginButton";
import { LastUsedBadge } from "@/components/auth/LastUsedBadge";
import { loadLastLoginMethod, type LoginMethod } from "@/lib/lastLoginMethod";
import { colors, spacing, radius, fontSize } from "@/theme";

export default function GetStartedScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const {
    signInWithGoogle,
    loading: googleLoading,
    error: googleError,
    clearError: clearGoogleError,
  } = useGoogleAuth();
  const {
    signInWithApple,
    loading: appleLoading,
    error: appleError,
    clearError: clearAppleError,
    isAvailable: isAppleAvailable,
  } = useAppleAuth();
  const [error, setError] = useState<string | null>(null);
  const [lastLoginMethod, setLastLoginMethod] = useState<LoginMethod | null>(null);

  useEffect(() => {
    let cancelled = false;
    loadLastLoginMethod().then((method) => {
      if (!cancelled) setLastLoginMethod(method);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const isLoading = googleLoading || appleLoading;

  // バッジは読み上げ対象外のため、該当ボタンの読み上げラベルに「直近で利用」を含める
  const a11yLabel = (method: LoginMethod, label: string) =>
    lastLoginMethod === method ? `${label}, ${t("auth.loginMethod.lastUsed")}` : label;

  const handleAppleLogin = async () => {
    if (appleLoading) return;
    setError(null);
    clearAppleError();
    await signInWithApple();
  };

  const handleGoogleLogin = async () => {
    if (googleLoading) return;
    setError(null);
    clearGoogleError();
    await signInWithGoogle();
  };

  const displayError = error || googleError || appleError;

  // 起動直後は AuthGate が router.replace でこの画面を表示するため戻り先が無い。
  // その場合に戻るボタンを出すと押しても何も起きないので、戻り先がある時
  // （paywall などから push で来た時）だけ表示する。
  const canGoBack = router.canGoBack();

  return (
    <SafeAreaView style={styles.container} edges={["top", "left", "right", "bottom"]}>
      <View style={styles.header}>
        {canGoBack && (
          <Pressable
            testID="get-started-back-button"
            style={styles.backButton}
            onPress={() => router.back()}
            accessibilityRole="button"
            accessibilityLabel={t("common.back")}
          >
            <Feather name="arrow-left" size={24} color={colors.text} />
          </Pressable>
        )}
      </View>

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.titleContainer}>
          <Image source={require("@/assets/icon.png")} style={styles.appIcon} />
          <Text style={styles.title}>{t("auth.entry.title")}</Text>
        </View>

        <View style={styles.crossAppNotice}>
          <Feather name="info" size={16} color={colors.primary} />
          <Text style={styles.crossAppNoticeText}>{t("auth.entry.crossAppNotice")}</Text>
        </View>

        {displayError && (
          <View style={styles.errorContainer}>
            <Text style={styles.errorText}>{displayError}</Text>
          </View>
        )}

        <View style={styles.buttonGroup}>
          {isAppleAvailable && (
            <View>
              <AppleLoginButton
                onPress={handleAppleLogin}
                loading={appleLoading}
                disabled={isLoading}
                label={t("auth.entry.withApple")}
                accessibilityLabel={a11yLabel("apple", t("auth.entry.withApple"))}
              />
              {lastLoginMethod === "apple" && <LastUsedBadge testID="login-last-used-apple" />}
            </View>
          )}

          <View>
            <GoogleLoginButton
              onPress={handleGoogleLogin}
              loading={googleLoading}
              disabled={isLoading}
              label={t("auth.entry.withGoogle")}
              accessibilityLabel={a11yLabel("google", t("auth.entry.withGoogle"))}
            />
            {lastLoginMethod === "google" && <LastUsedBadge testID="login-last-used-google" />}
          </View>

          <View>
            <Pressable
              testID="get-started-email-button"
              style={({ pressed }) => [
                styles.emailButton,
                isLoading && styles.buttonDisabled,
                pressed && !isLoading && styles.emailButtonPressed,
              ]}
              onPress={() => router.push("/(auth)/email")}
              disabled={isLoading}
              accessibilityRole="button"
              accessibilityLabel={a11yLabel("email", t("auth.entry.withEmail"))}
            >
              <View style={styles.emailButtonContent}>
                <Feather name="mail" size={20} color={colors.textSecondary} />
                <Text style={styles.emailButtonText}>{t("auth.entry.withEmail")}</Text>
              </View>
            </Pressable>
            {lastLoginMethod === "email" && <LastUsedBadge testID="login-last-used-email" />}
          </View>
        </View>
      </ScrollView>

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
    </SafeAreaView>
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
  scroll: {
    flex: 1,
  },
  content: {
    // flexGrow (not flex) keeps the center layout on tall screens while
    // letting short screens scroll to reach the bottom buttons
    flexGrow: 1,
    paddingHorizontal: spacing.xl,
    justifyContent: "center",
  },
  titleContainer: {
    alignItems: "center",
    marginBottom: spacing.xxl,
  },
  appIcon: {
    width: 180,
    height: 180,
  },
  title: {
    fontSize: fontSize["4xl"],
    // ログイン後のヘッダーと同じブランドのフォント (_layout で読み込む)
    fontFamily: "ChakraPetch_700Bold",
    color: colors.text,
    marginBottom: spacing.sm,
  },
  crossAppNotice: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: spacing.sm,
    backgroundColor: colors.primaryMuted,
    borderColor: colors.primaryMutedBorder,
    borderWidth: 1,
    borderRadius: radius.md,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.md,
    marginBottom: spacing.lg,
  },
  crossAppNoticeText: {
    flex: 1,
    fontSize: fontSize.sm,
    color: colors.textSecondary,
    lineHeight: 18,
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
  buttonGroup: {
    gap: spacing.md,
  },
  emailButton: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    paddingVertical: 14,
    paddingHorizontal: spacing.lg,
    borderWidth: 1,
    borderColor: colors.borderLight,
    minHeight: 48,
  },
  emailButtonPressed: {
    backgroundColor: colors.surfaceRaised,
  },
  buttonDisabled: {
    opacity: 0.5,
  },
  emailButtonContent: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
  },
  emailButtonText: {
    fontSize: fontSize.lg,
    fontWeight: "500",
    color: colors.textSecondary,
  },
  legalContainer: {
    paddingHorizontal: spacing.xxl,
    paddingBottom: spacing.lg,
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
});
