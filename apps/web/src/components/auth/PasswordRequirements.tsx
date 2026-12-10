"use client";

import { CheckCircle2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { PasswordChecks } from "@/lib/passwordValidator";

/** 条件を満たしていないときのエラー文言のキー。満たしていれば null */
export function getPasswordErrorKey(
  checks: PasswordChecks,
):
  | "auth.emailSignupScreen.passwordTooShort"
  | "auth.passwordMissingLowercase"
  | "auth.passwordMissingUppercase"
  | "auth.passwordMissingDigit"
  | "auth.passwordMissingSymbol"
  | null {
  if (!checks.minLength) return "auth.emailSignupScreen.passwordTooShort";
  if (!checks.lowercase) return "auth.passwordMissingLowercase";
  if (!checks.uppercase) return "auth.passwordMissingUppercase";
  if (!checks.digit) return "auth.passwordMissingDigit";
  if (!checks.symbol) return "auth.passwordMissingSymbol";
  return null;
}

export function PasswordRequirementsList({ checks }: { checks: PasswordChecks }) {
  const { t } = useTranslation();
  const items: { key: keyof PasswordChecks; label: string }[] = [
    { key: "minLength", label: t("auth.passwordRequirements.minLength") },
    { key: "lowercase", label: t("auth.passwordRequirements.lowercase") },
    { key: "uppercase", label: t("auth.passwordRequirements.uppercase") },
    { key: "digit", label: t("auth.passwordRequirements.digit") },
    { key: "symbol", label: t("auth.passwordRequirements.symbol") },
  ];
  return (
    <div className="space-y-1 rounded-lg border border-gray-200 bg-gray-50 p-3">
      <p className="text-xs font-medium text-gray-600">{t("auth.passwordRequirements.title")}</p>
      <ul className="space-y-1">
        {items.map(({ key, label }) => {
          const met = checks[key];
          return (
            <li
              key={key}
              className={`flex items-center gap-2 text-xs ${
                met ? "text-emerald-600" : "text-gray-500"
              }`}
            >
              {met ? (
                <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
              ) : (
                <span
                  aria-hidden="true"
                  className="h-4 w-4 shrink-0 rounded-full border border-gray-300"
                />
              )}
              <span>{label}</span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
