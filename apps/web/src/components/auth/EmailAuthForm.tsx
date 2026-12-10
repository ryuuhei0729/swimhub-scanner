"use client";

import { useMemo, useState } from "react";
import { useRouter, useSearchParams, useParams } from "next/navigation";
import Link from "next/link";
import { useTranslation } from "react-i18next";
import { useAuth } from "@/hooks/useAuth";
import { validatePassword } from "@/lib/passwordValidator";
import { getSafeRedirectPath, REDIRECT_TO_QUERY_PARAM } from "@/lib/redirectTo";
import { AuthErrorAlert } from "./AuthErrorAlert";
import { getPasswordErrorKey, PasswordRequirementsList } from "./PasswordRequirements";

type Mode = "login" | "signup";

const INPUT_CLASS =
  "pl-10 block w-full rounded-lg border border-gray-300 shadow-sm focus:border-blue-500 focus:ring-blue-500 sm:text-sm py-3 pr-3 transition duration-150 ease-in-out";

export function EmailAuthForm() {
  const { signInWithEmail, signUpWithEmail } = useAuth();
  const { t } = useTranslation();
  const router = useRouter();
  const searchParams = useSearchParams();
  const params = useParams();
  const locale = (params.locale as string) || "ja";
  const redirectTo = getSafeRedirectPath(searchParams.get(REDIRECT_TO_QUERY_PARAM));
  const [mode, setMode] = useState<Mode>("login");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [emailSent, setEmailSent] = useState(false);

  const isSignUp = mode === "signup";
  const passwordValidation = useMemo(() => validatePassword(password), [password]);

  const backToEntryQuery = redirectTo ? `?${REDIRECT_TO_QUERY_PARAM}=${encodeURIComponent(redirectTo)}` : "";
  const forgotPasswordQuery = email ? `?email=${encodeURIComponent(email)}` : "";

  // メールアドレスは残し、パスワードとエラーは消す
  const switchMode = (next: Mode) => {
    if (next === mode) return;
    setMode(next);
    setPassword("");
    setError(null);
    setEmailSent(false);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSignUp) {
      if (!name.trim()) {
        setError(t("auth.nameRequired"));
        return;
      }
      const errorKey = getPasswordErrorKey(passwordValidation.checks);
      if (errorKey) {
        setError(t(errorKey));
        return;
      }
    }
    try {
      setLoading(true);
      setError(null);
      if (isSignUp) {
        await signUpWithEmail(email, password, name.trim());
        setEmailSent(true);
      } else {
        await signInWithEmail(email, password);
        // redirect_to (同一オリジンの相対パスだけ) があれば元の画面へ戻る
        router.push(redirectTo ?? `/${locale}`);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : "";
      if (message.includes("Invalid login credentials")) {
        setError(t("auth.invalidCredentials"));
      } else if (message.includes("already registered")) {
        setError(t("auth.alreadyRegistered"));
      } else {
        setError(isSignUp ? t("auth.signUpFailed") : t("auth.emailLoginFailed"));
      }
      if (process.env.NODE_ENV !== "production") {
        console.error("Email auth error:", err);
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="max-w-md w-full space-y-6 bg-white p-6 sm:p-8 md:p-10 rounded-2xl shadow-xl animate-fade-in">
      <div>
        <Link
          href={`/${locale}/login${backToEntryQuery}`}
          data-testid="email-auth-back-button"
          className="text-sm text-blue-600 hover:text-blue-800"
        >
          ← {t("common.back")}
        </Link>
        <h1 className="mt-3 text-center text-xl sm:text-2xl md:text-3xl font-extrabold text-gray-900">
          {t("auth.emailAuth.title")}
        </h1>
      </div>

      <div role="tablist" className="flex rounded-lg bg-gray-100 p-1">
        {(["login", "signup"] as const).map((value) => (
          <button
            key={value}
            type="button"
            role="tab"
            aria-selected={mode === value}
            onClick={() => switchMode(value)}
            className={`flex-1 rounded-md py-2 text-sm font-medium transition duration-150 ease-in-out ${
              mode === value ? "bg-white text-gray-900 shadow-sm" : "text-gray-500 hover:text-gray-700"
            }`}
          >
            {value === "login" ? t("auth.emailAuth.tabLogin") : t("auth.emailAuth.tabSignup")}
          </button>
        ))}
      </div>

      {error && <AuthErrorAlert message={error} />}

      {emailSent ? (
        <div
          data-testid="signup-confirm-sent"
          className="p-4 bg-green-50 border border-green-200 text-green-700 rounded-lg"
        >
          <div className="flex items-start">
            <svg
              className="w-5 h-5 text-green-400 mt-0.5 mr-3 shrink-0"
              fill="currentColor"
              viewBox="0 0 20 20"
            >
              <path
                fillRule="evenodd"
                d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z"
                clipRule="evenodd"
              />
            </svg>
            <div>
              <p className="font-medium">{t("auth.confirmEmailSent")}</p>
              <p className="mt-1 text-sm">{t("auth.confirmEmailDesc")}</p>
            </div>
          </div>
          <button
            type="button"
            className="mt-3 text-sm text-blue-600 underline hover:text-blue-800"
            onClick={() => {
              setEmailSent(false);
              setMode("login");
              setPassword("");
            }}
          >
            {t("auth.emailAuth.backToLogin")}
          </button>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-4">
          {isSignUp && (
            <div>
              <label htmlFor="name" className="block text-sm font-medium text-gray-700 mb-1">
                {t("auth.nameLabel")}
              </label>
              <div className="relative">
                <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                  <svg
                    className="h-5 w-5 text-gray-400"
                    xmlns="http://www.w3.org/2000/svg"
                    viewBox="0 0 20 20"
                    fill="currentColor"
                  >
                    <path
                      fillRule="evenodd"
                      d="M10 9a3 3 0 100-6 3 3 0 000 6zm-7 9a7 7 0 1114 0H3z"
                      clipRule="evenodd"
                    />
                  </svg>
                </div>
                <input
                  id="name"
                  type="text"
                  autoComplete="name"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className={INPUT_CLASS}
                  placeholder={t("auth.namePlaceholder")}
                  disabled={loading}
                />
              </div>
            </div>
          )}
          <div>
            <label htmlFor="email" className="block text-sm font-medium text-gray-700 mb-1">
              {t("auth.emailLabel")}
            </label>
            <div className="relative">
              <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                <svg
                  className="h-5 w-5 text-gray-400"
                  xmlns="http://www.w3.org/2000/svg"
                  viewBox="0 0 20 20"
                  fill="currentColor"
                >
                  <path d="M2.003 5.884L10 9.882l7.997-3.998A2 2 0 0016 4H4a2 2 0 00-1.997 1.884z" />
                  <path d="M18 8.118l-8 4-8-4V14a2 2 0 002 2h12a2 2 0 002-2V8.118z" />
                </svg>
              </div>
              <input
                id="email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className={INPUT_CLASS}
                placeholder="example@email.com"
                disabled={loading}
              />
            </div>
          </div>
          <div>
            <label htmlFor="password" className="block text-sm font-medium text-gray-700 mb-1">
              {t("auth.passwordLabel")}
            </label>
            <div className="relative">
              <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                <svg
                  className="h-5 w-5 text-gray-400"
                  xmlns="http://www.w3.org/2000/svg"
                  viewBox="0 0 20 20"
                  fill="currentColor"
                >
                  <path
                    fillRule="evenodd"
                    d="M5 9V7a5 5 0 0110 0v2a2 2 0 012 2v5a2 2 0 01-2 2H5a2 2 0 01-2-2v-5a2 2 0 012-2zm8-2v2H7V7a3 3 0 016 0z"
                    clipRule="evenodd"
                  />
                </svg>
              </div>
              <input
                id="password"
                type="password"
                required
                minLength={6}
                autoComplete={isSignUp ? "new-password" : "current-password"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className={INPUT_CLASS}
                placeholder={t("auth.passwordPlaceholder")}
                disabled={loading}
              />
            </div>
            {isSignUp ? (
              <div className="mt-2">
                <PasswordRequirementsList checks={passwordValidation.checks} />
              </div>
            ) : (
              <div className="mt-2 text-right">
                <Link
                  href={`/${locale}/reset-password${forgotPasswordQuery}`}
                  data-testid="forgot-password-link"
                  className="text-sm text-blue-600 hover:text-blue-800"
                >
                  {t("auth.emailLoginScreen.forgotPassword")}
                </Link>
              </div>
            )}
          </div>
          <button
            type="submit"
            disabled={loading}
            data-testid="email-submit-button"
            className="w-full flex justify-center py-3 px-4 border border-transparent text-sm font-medium rounded-lg text-white bg-blue-600 hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-blue-500 disabled:opacity-50 disabled:cursor-not-allowed transform transition duration-150 ease-in-out hover:scale-[1.02] shadow-md"
          >
            {loading
              ? t("common.processing")
              : isSignUp
                ? t("auth.emailAuth.submitSignup")
                : t("auth.emailAuth.submitLogin")}
          </button>
        </form>
      )}

      {isSignUp && (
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
      )}
    </div>
  );
}
