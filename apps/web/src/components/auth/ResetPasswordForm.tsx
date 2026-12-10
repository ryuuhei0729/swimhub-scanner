"use client";

import { useState } from "react";
import { useSearchParams, useParams } from "next/navigation";
import Link from "next/link";
import { useTranslation } from "react-i18next";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { AuthErrorAlert } from "./AuthErrorAlert";

export function ResetPasswordForm() {
  const { t } = useTranslation();
  const searchParams = useSearchParams();
  const params = useParams();
  const locale = (params.locale as string) || "ja";
  const [email, setEmail] = useState(() => searchParams.get("email") ?? "");
  const [loading, setLoading] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      setLoading(true);
      setError(null);
      const supabase = getSupabaseBrowserClient();
      if (!supabase) throw new Error("Supabase client is not available");
      // メールテンプレートが {{ .RedirectTo }}?token_hash=...&type=recovery を組み立てるので、
      // クエリ付きの URL は渡さない
      const { error: resetError } = await supabase.auth.resetPasswordForEmail(email, {
        redirectTo: `${window.location.origin}/api/auth/callback`,
      });
      if (resetError) throw resetError;
      setSent(true);
    } catch (err) {
      setError(t("auth.emailLoginScreen.resetFailed"));
      if (process.env.NODE_ENV !== "production") {
        console.error("Password reset error:", err);
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="max-w-md w-full space-y-6 bg-white p-6 sm:p-8 md:p-10 rounded-2xl shadow-xl animate-fade-in">
      <div className="text-center">
        <h1 className="text-xl sm:text-2xl md:text-3xl font-extrabold text-gray-900 mb-2">
          {t("auth.resetPassword.title")}
        </h1>
        <p className="text-xs sm:text-sm text-gray-600">{t("auth.resetPassword.subtitle")}</p>
      </div>

      {error && <AuthErrorAlert message={error} />}

      {sent ? (
        <div
          data-testid="reset-password-sent"
          className="p-4 bg-green-50 border border-green-200 text-green-700 rounded-lg"
        >
          <p className="font-medium">{t("auth.emailLoginScreen.resetSuccessTitle")}</p>
          <p className="mt-1 text-sm">{t("auth.emailLoginScreen.resetSuccessMessage")}</p>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label htmlFor="email" className="block text-sm font-medium text-gray-700 mb-1">
              {t("auth.emailLabel")}
            </label>
            <input
              id="email"
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="block w-full rounded-lg border border-gray-300 shadow-sm focus:border-blue-500 focus:ring-blue-500 sm:text-sm py-3 px-3 transition duration-150 ease-in-out"
              placeholder="example@email.com"
              disabled={loading}
            />
          </div>
          <button
            type="submit"
            disabled={loading}
            className="w-full flex justify-center py-3 px-4 border border-transparent text-sm font-medium rounded-lg text-white bg-blue-600 hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-blue-500 disabled:opacity-50 disabled:cursor-not-allowed transform transition duration-150 ease-in-out hover:scale-[1.02] shadow-md"
          >
            {loading ? t("common.processing") : t("auth.resetPassword.submit")}
          </button>
        </form>
      )}

      <div className="text-center">
        <Link
          href={`/${locale}/login/email`}
          data-testid="reset-password-back-link"
          className="text-sm text-blue-600 hover:text-blue-800"
        >
          {t("auth.emailAuth.backToLogin")}
        </Link>
      </div>
    </div>
  );
}
