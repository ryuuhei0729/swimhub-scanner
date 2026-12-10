"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter, useParams } from "next/navigation";
import { useTranslation } from "react-i18next";
import { useAuth } from "@/hooks/useAuth";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { validatePassword } from "@/lib/passwordValidator";
import { AuthErrorAlert } from "./AuthErrorAlert";
import { getPasswordErrorKey, PasswordRequirementsList } from "./PasswordRequirements";

export function UpdatePasswordForm() {
  const { user, loading: authLoading } = useAuth();
  const { t } = useTranslation();
  const router = useRouter();
  const params = useParams();
  const locale = (params.locale as string) || "ja";
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const passwordValidation = useMemo(() => validatePassword(password), [password]);

  // recovery のセッションが無い (メールのリンクを経ていない) 人は入口へ
  useEffect(() => {
    if (!authLoading && !user) router.replace(`/${locale}/login`);
  }, [authLoading, user, router, locale]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const errorKey = getPasswordErrorKey(passwordValidation.checks);
    if (errorKey) {
      setError(t(errorKey));
      return;
    }
    try {
      setLoading(true);
      setError(null);
      const supabase = getSupabaseBrowserClient();
      if (!supabase) throw new Error("Supabase client is not available");
      const { error: updateError } = await supabase.auth.updateUser({ password });
      if (updateError) throw updateError;
      router.push(`/${locale}`);
    } catch (err) {
      setError(t("auth.resetPasswordScreen.updateFailed"));
      if (process.env.NODE_ENV !== "production") {
        console.error("Password update error:", err);
      }
    } finally {
      setLoading(false);
    }
  };

  if (authLoading || !user) return null;

  return (
    <div className="max-w-md w-full space-y-6 bg-white p-6 sm:p-8 md:p-10 rounded-2xl shadow-xl animate-fade-in">
      <div className="text-center">
        <h1 className="text-xl sm:text-2xl md:text-3xl font-extrabold text-gray-900 mb-2">
          {t("auth.resetPasswordScreen.title")}
        </h1>
        <p className="text-xs sm:text-sm text-gray-600">{t("auth.resetPasswordScreen.subtitle")}</p>
      </div>

      {error && <AuthErrorAlert message={error} />}

      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label htmlFor="new-password" className="block text-sm font-medium text-gray-700 mb-1">
            {t("auth.resetPasswordScreen.newPasswordLabel")}
          </label>
          <input
            id="new-password"
            type="password"
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="block w-full rounded-lg border border-gray-300 shadow-sm focus:border-blue-500 focus:ring-blue-500 sm:text-sm py-3 px-3 transition duration-150 ease-in-out"
            placeholder={t("auth.passwordPlaceholder")}
            disabled={loading}
          />
          <div className="mt-2">
            <PasswordRequirementsList checks={passwordValidation.checks} />
          </div>
        </div>
        <button
          type="submit"
          disabled={loading}
          className="w-full flex justify-center py-3 px-4 border border-transparent text-sm font-medium rounded-lg text-white bg-blue-600 hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-blue-500 disabled:opacity-50 disabled:cursor-not-allowed transform transition duration-150 ease-in-out hover:scale-[1.02] shadow-md"
        >
          {loading ? t("common.processing") : t("auth.resetPasswordScreen.submit")}
        </button>
      </form>
    </div>
  );
}
