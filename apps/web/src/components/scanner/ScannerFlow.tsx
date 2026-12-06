"use client";

import { useState, useCallback, useEffect } from "react";
import { useTranslation } from "react-i18next";
import type {
  ScanTimesheetResponse,
  UserStatusResponse,
  ApiErrorResponse,
} from "@swimhub-scanner/shared";
import Image from "next/image";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ImageUploader } from "./ImageUploader";
import { ResultTable } from "./ResultTable";
import { ExportButtons } from "./ExportButtons";
import { Button } from "@/components/ui/Button";
import { LoadingSpinner } from "@/components/ui/LoadingSpinner";
import { PullToRefresh } from "@/components/ui/PullToRefresh";
import { openTimesheetPrintWindow } from "@/lib/timesheet-print";
import { useAuth } from "@/hooks/useAuth";

type Step = "upload" | "scanning" | "result";

export type { Step };

export function ScannerFlow({ onStepChange }: { onStepChange?: (step: Step) => void }) {
  const { t } = useTranslation();
  const { isAuthenticated } = useAuth();
  const params = useParams();
  const locale = (params.locale as string) || "ja";
  const [step, setStep] = useState<Step>("upload");
  const [image, setImage] = useState<{
    base64: string;
    mimeType: "image/jpeg" | "image/png";
  } | null>(null);
  const [result, setResult] = useState<ScanTimesheetResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [userStatus, setUserStatus] = useState<UserStatusResponse | null>(null);
  const [statusLoading, setStatusLoading] = useState(true);

  const fetchStatus = useCallback(async () => {
    setStatusLoading(true);
    try {
      if (isAuthenticated) {
        const res = await fetch("/api/user/status");
        if (res.ok) {
          setUserStatus(await res.json());
        }
      } else {
        setUserStatus(null);
      }
    } catch {
      // Silently fail - status is non-critical
    } finally {
      setStatusLoading(false);
    }
  }, [isAuthenticated]);

  // Notify parent of step changes
  useEffect(() => {
    onStepChange?.(step);
  }, [step, onStepChange]);

  // Fetch user status on mount
  useEffect(() => {
    fetchStatus();
  }, [fetchStatus]);

  const handleRefresh = useCallback(async () => {
    await fetchStatus();
  }, [fetchStatus]);

  const handleImageSelect = useCallback((base64: string, mimeType: "image/jpeg" | "image/png") => {
    setImage({ base64, mimeType });
    setError(null);
  }, []);

  const handleScan = useCallback(async () => {
    // Web はゲスト利用なし。未ログインでは読み取らない (アップロード欄も出さない)
    if (!image || !isAuthenticated) return;

    setStep("scanning");
    setError(null);

    try {
      const res = await fetch("/api/scan-timesheet", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ image: image.base64, mimeType: image.mimeType }),
      });

      if (!res.ok) {
        const errBody: ApiErrorResponse = await res.json();
        switch (errBody.code) {
          case "DAILY_LIMIT_EXCEEDED":
            setError(t("scanner.dailyLimitFree"));
            break;
          case "SWIMMER_LIMIT_EXCEEDED":
            setError(t("scanner.swimmerLimitExceeded"));
            break;
          case "PARSE_ERROR":
            setError(
              t("scanner.parseError"),
            );
            break;
          default:
            setError(errBody.error);
        }
        setStep("upload");
        return;
      }

      const data: ScanTimesheetResponse = await res.json();
      setResult(data);
      setStep("result");

      // Refresh user status after scan
      await fetchStatus();
    } catch {
      setError(t("scanner.networkError"));
      setStep("upload");
    }
  }, [image, isAuthenticated, fetchStatus, t]);

  const handleReset = useCallback(() => {
    setStep("upload");
    setImage(null);
    setResult(null);
    setError(null);
  }, []);

  const canScan = userStatus?.canScan ?? false;

  return (
    <PullToRefresh onRefresh={handleRefresh} disabled={step === "scanning"}>
      <div className={`mx-auto w-full space-y-6 p-4 sm:p-6 ${step === "result" ? "max-w-6xl" : "max-w-xl"}`}>
        {/* Hero */}
        {step === "upload" && (
          <div className="flex flex-col items-center gap-1 text-center">
            <Image src="/icon.png" alt="SwimHub Scanner" width={100} height={100} />
            <h1 className="text-3xl font-bold tracking-tight font-(family-name:--font-chakra-petch)">SwimHub Scanner</h1>
            <p className="text-sm text-muted-foreground">{t("scanner.heroSubtitle")}</p>
          </div>
        )}

        {/* Usage status bar */}
        {!statusLoading && userStatus != null && (
          <div className="flex items-center justify-between rounded-lg border border-border bg-card px-4 py-3">
            <div className="text-sm text-muted-foreground">
              {userStatus.plan === "premium" && (
                <span className="font-medium text-foreground">{t("scanner.unlimited")}</span>
              )}
              {userStatus.plan === "free" && (
                <div className="flex flex-col gap-0.5">
                  <span>
                    {t("scanner.todayRemaining")}{" "}
                    <span className="font-bold text-foreground">
                      {userStatus.remainingScans ?? 0}
                    </span>{" "}
                    {t("scanner.perDay")}
                  </span>
                  <span className="text-xs text-muted-foreground/70">
                    {t("scanner.dailyReset")}
                  </span>
                </div>
              )}
            </div>
          </div>
        )}

        {/* 未ログイン: Web はゲスト利用なし。アップロード欄の代わりにログインへ案内する */}
        {step === "upload" && !isAuthenticated && (
          <div className="flex flex-col items-center gap-4 rounded-lg border border-border bg-card px-4 py-6 text-center">
            <p className="text-sm text-muted-foreground">{t("scanner.loginToScan")}</p>
            <Link href={`/${locale}/login`}>
              <Button size="lg">{t("common.login")}</Button>
            </Link>
          </div>
        )}

        {/* Step 1: Upload */}
        {step === "upload" && isAuthenticated && (
          <div className="space-y-4">
            <h2 className="text-lg font-semibold text-foreground">{t("scanner.step1Title")}</h2>

            {!canScan && !statusLoading && (
              <div
                role="alert"
                className="rounded-md border border-yellow-200 bg-yellow-50 p-4 text-sm text-yellow-800"
              >
                {t("scanner.dailyLimitFree")}
              </div>
            )}

            <ImageUploader onImageSelect={handleImageSelect} disabled={!canScan} />

            {error && (
              <div
                role="alert"
                className="rounded-md border border-red-200 bg-red-50 p-4 text-sm text-red-800"
              >
                {error}
              </div>
            )}

            <div className="flex items-center justify-center gap-3">
              <Button size="lg" onClick={handleScan} disabled={!image || !canScan}>
                {t("scanner.scan")}
              </Button>
              <Button variant="outline" size="lg" onClick={openTimesheetPrintWindow}>
                <svg
                  className="-ml-1 mr-1.5 h-5 w-5"
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                  strokeWidth={1.5}
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M6.72 13.829c-.24.03-.48.062-.72.096m.72-.096a42.415 42.415 0 0110.56 0m-10.56 0L6.34 18m10.94-4.171c.24.03.48.062.72.096m-.72-.096L17.66 18m0 0l.229 2.523a1.125 1.125 0 01-1.12 1.227H7.231c-.662 0-1.18-.568-1.12-1.227L6.34 18m11.318 0h1.091A2.25 2.25 0 0021 15.75V9.456c0-1.081-.768-2.015-1.837-2.175a48.055 48.055 0 00-1.913-.247M6.34 18H5.25A2.25 2.25 0 013 15.75V9.456c0-1.081.768-2.015 1.837-2.175a48.041 48.041 0 011.913-.247m10.5 0a48.536 48.536 0 00-10.5 0m10.5 0V3.375c0-.621-.504-1.125-1.125-1.125h-8.25c-.621 0-1.125.504-1.125 1.125v3.659M18.25 7.034l-.008.001"
                  />
                </svg>
                {t("scanner.printTemplate")}
              </Button>
            </div>
          </div>
        )}

        {/* Step 2: Scanning */}
        {step === "scanning" && (
          <div className="flex flex-col items-center justify-center space-y-4 py-16">
            <LoadingSpinner className="h-12 w-12" />
            <p className="text-lg font-medium text-foreground">{t("scanner.scanning")}</p>
            <p className="text-sm text-muted-foreground">
              {t("scanner.scanningDesc")}
            </p>
          </div>
        )}

        {/* Step 3: Result */}
        {step === "result" && result && (
          <div className="space-y-6">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-semibold text-foreground">{t("scanner.step3Title")}</h2>
              <Button variant="ghost" size="sm" onClick={handleReset}>
                {t("scanner.newScan")}
              </Button>
            </div>

            <ResultTable data={result} onDataChange={setResult} />

            <div className="border-t border-border pt-4">
              <h3 className="mb-3 text-sm font-medium text-muted-foreground">{t("scanner.output")}</h3>
              <ExportButtons data={result} />
            </div>

          </div>
        )}
      </div>
    </PullToRefresh>
  );
}
