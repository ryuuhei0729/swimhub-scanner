"use client";

import { useEffect, useId, useState } from "react";
import { useRouter, useSearchParams, useParams } from "next/navigation";
import Image from "next/image";
import Link from "next/link";
import { useTranslation } from "react-i18next";
import { useAuth } from "@/hooks/useAuth";
import { getSafeRedirectPath, REDIRECT_TO_QUERY_PARAM } from "@/lib/redirectTo";
import { getLastLoginMethod, type LoginMethod } from "@/lib/lastLoginMethod";
import { AuthErrorAlert } from "./AuthErrorAlert";
import { LastUsedBadge } from "./LastUsedBadge";

export function AuthEntry() {
  const { signInWithGoogle, signInWithApple } = useAuth();
  const { t } = useTranslation();
  const router = useRouter();
  const searchParams = useSearchParams();
  const params = useParams();
  const locale = (params.locale as string) || "ja";
  const [error, setError] = useState<string | null>(() => {
    const rawError = searchParams.get("error");
    if (!rawError) return null;
    // メール確認コールバック (token_hash + verifyOtp) の失敗時に返る実エラーコードのみ
    // 意味の通るメッセージに変換する。それ以外は一律 loginFailed を表示する
    if (rawError === "otp_expired") return t("auth.expiredOtp");
    if (rawError === "otp_disabled") return t("auth.invalidOtp");
    if (rawError === "guardian_not_allowed") return t("auth.guardianNotAllowed.description");
    return t("auth.loginFailed");
  });
  const [loading, setLoading] = useState(false);

  // 「直近で利用」ラベル。Cookie はクライアントでしか読めないため、ハイドレーション後に反映する
  const [lastLoginMethod, setLastLoginMethodState] = useState<LoginMethod | null>(null);
  useEffect(() => {
    setLastLoginMethodState(getLastLoginMethod());
  }, []);
  const badgeIdBase = useId();
  const lastUsedBadgeId = (method: LoginMethod) => `${badgeIdBase}-last-used-${method}`;
  const isLastUsed = (method: LoginMethod) => lastLoginMethod === method;

  const handleGoogleSignIn = async () => {
    try {
      setLoading(true);
      setError(null);
      await signInWithGoogle();
    } catch (err) {
      setError(t("auth.googleLoginFailed"));
      if (process.env.NODE_ENV !== "production") {
        console.error("Google sign-in error:", err);
      }
      setLoading(false);
    }
  };

  const handleAppleSignIn = async () => {
    try {
      setLoading(true);
      setError(null);
      await signInWithApple();
    } catch (err) {
      setError(t("auth.appleLoginFailed"));
      if (process.env.NODE_ENV !== "production") {
        console.error("Apple sign-in error:", err);
      }
      setLoading(false);
    }
  };

  const handleEmailContinue = () => {
    const query = new URLSearchParams();
    const redirectTo = getSafeRedirectPath(searchParams.get(REDIRECT_TO_QUERY_PARAM));
    if (redirectTo) query.set(REDIRECT_TO_QUERY_PARAM, redirectTo);
    const qs = query.toString();
    router.push(`/${locale}/login/email${qs ? `?${qs}` : ""}`);
  };

  return (
    <div className="max-w-md w-full space-y-6 bg-white p-6 sm:p-8 md:p-10 rounded-2xl shadow-xl animate-fade-in">
      <div className="text-center">
        <Image
          src="/icon.png"
          alt="SwimHub Scanner"
          width={180}
          height={180}
          className="mx-auto mb-3"
        />
        <h1 className="text-xl sm:text-2xl md:text-3xl font-bold text-gray-900 mb-2 font-(family-name:--font-chakra-petch)">
          {t("auth.entry.title")}
        </h1>
        <p className="text-xs sm:text-sm text-gray-600">{t("auth.entry.crossAppNotice")}</p>
      </div>

      {error && <AuthErrorAlert message={error} />}

      <div className="space-y-3">
        <div className="relative">
          <button
            type="button"
            onClick={handleAppleSignIn}
            disabled={loading}
            data-testid="apple-signin-button"
            aria-describedby={isLastUsed("apple") ? lastUsedBadgeId("apple") : undefined}
            className="w-full flex items-center justify-center gap-3 py-3 px-4 rounded-lg text-sm font-medium text-white bg-black hover:bg-gray-800 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-gray-500 disabled:opacity-50 disabled:cursor-not-allowed transition duration-150 ease-in-out"
          >
            <svg className="h-5 w-5" viewBox="0 0 24 24" fill="currentColor">
              <path d="M17.05 20.28c-.98.95-2.05.88-3.08.4-1.09-.5-2.08-.48-3.24 0-1.44.62-2.2.44-3.06-.4C2.79 15.25 3.51 7.59 9.05 7.31c1.35.07 2.29.74 3.08.8 1.18-.24 2.31-.93 3.57-.84 1.51.12 2.65.72 3.4 1.8-3.12 1.87-2.38 5.98.48 7.13-.57 1.5-1.31 2.99-2.54 4.09zM12.03 7.25c-.15-2.23 1.66-4.07 3.74-4.25.29 2.58-2.34 4.5-3.74 4.25z" />
            </svg>
            {t("auth.entry.withApple")}
          </button>
          {isLastUsed("apple") && (
            <LastUsedBadge id={lastUsedBadgeId("apple")} testId="last-used-badge-apple" />
          )}
        </div>

        <div className="relative">
          <button
            type="button"
            onClick={handleGoogleSignIn}
            disabled={loading}
            data-testid="google-signin-button"
            aria-describedby={isLastUsed("google") ? lastUsedBadgeId("google") : undefined}
            className="w-full flex items-center justify-center gap-3 py-3 px-4 border border-gray-300 rounded-lg text-sm font-medium text-gray-700 bg-white hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-blue-500 disabled:opacity-50 disabled:cursor-not-allowed transition duration-150 ease-in-out"
          >
            <svg className="h-5 w-5" viewBox="0 0 24 24">
              <path
                d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z"
                fill="#4285F4"
              />
              <path
                d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
                fill="#34A853"
              />
              <path
                d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
                fill="#FBBC05"
              />
              <path
                d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
                fill="#EA4335"
              />
            </svg>
            {t("auth.entry.withGoogle")}
          </button>
          {isLastUsed("google") && (
            <LastUsedBadge id={lastUsedBadgeId("google")} testId="last-used-badge-google" />
          )}
        </div>

        <div className="relative">
          <button
            type="button"
            onClick={handleEmailContinue}
            disabled={loading}
            data-testid="email-continue-button"
            aria-describedby={isLastUsed("email") ? lastUsedBadgeId("email") : undefined}
            className="w-full flex justify-center py-3 px-4 border border-transparent text-sm font-medium rounded-lg text-white bg-blue-600 hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-blue-500 disabled:opacity-50 disabled:cursor-not-allowed transition duration-150 ease-in-out shadow-md"
          >
            {t("auth.entry.withEmail")}
          </button>
          {isLastUsed("email") && (
            <LastUsedBadge id={lastUsedBadgeId("email")} testId="last-used-badge-email" />
          )}
        </div>
      </div>

      <p className="text-center text-xs text-gray-500">
        {t("auth.termsAgreement")}
        <Link href={`/${locale}/terms`} className="text-blue-600 underline hover:text-blue-800">
          {t("auth.terms")}
        </Link>
        {t("auth.and")}
        <Link href={`/${locale}/privacy`} className="text-blue-600 underline hover:text-blue-800">
          {t("auth.privacy")}
        </Link>
        {t("auth.termsAgreementEnd")}
      </p>
    </div>
  );
}
