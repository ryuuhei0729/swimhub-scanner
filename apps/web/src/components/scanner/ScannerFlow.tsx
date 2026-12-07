"use client";

import { useState, useCallback, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import {
  buildScannerHandoffPayload,
  checkIsPremium,
  SWIMHUB_FREE_PRACTICE_TIMES_PER_LOG,
  type ScanTimesheetResponse,
  type UserStatusResponse,
  type ApiErrorResponse,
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
import { canGuestUseToday, markGuestUsedToday, getGuestTodayCount } from "@/lib/guest-daily-limit";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";

type Step = "upload" | "scanning" | "result";

export type { Step };

/** ゲストがログインに行く間、解析結果を退避する sessionStorage のキー (同じタブなら OAuth の全画面遷移でも残る) */
const PENDING_STORAGE_KEY = "scannerHandoffPending";
const SWIMHUB_ORIGIN = "https://swim-hub.app";
/** RLS・保護者トリガの拒否 (権限エラー) */
const PG_INSUFFICIENT_PRIVILEGE = "42501";
/** 主キー重複。同じ handoffId の再送なので成功扱い */
const PG_UNIQUE_VIOLATION = "23505";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type SendError = "sendFailed" | "permissionDenied" | "invalidPayload";

/** 退避した解析結果を読み出す。読んだらすぐ消す (1 回限り)。送れる形でなければ捨てる */
function takePendingResult(): { result: ScanTimesheetResponse; handoffId: string } | null {
  let raw: string | null = null;
  try {
    raw = sessionStorage.getItem(PENDING_STORAGE_KEY);
    sessionStorage.removeItem(PENDING_STORAGE_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const saved = JSON.parse(raw) as Partial<ScanTimesheetResponse> & { handoffId?: unknown };
    if (!saved.menu || !Array.isArray(saved.swimmers)) return null;
    if (!buildScannerHandoffPayload(saved.menu, saved.swimmers).ok) return null;
    const handoffId =
      typeof saved.handoffId === "string" && UUID_PATTERN.test(saved.handoffId)
        ? saved.handoffId
        : crypto.randomUUID();
    return { result: { menu: saved.menu, swimmers: saved.swimmers }, handoffId };
  } catch {
    return null;
  }
}

export function ScannerFlow({ onStepChange }: { onStepChange?: (step: Step) => void }) {
  const { t } = useTranslation();
  const { user, isGuest, isAuthenticated, subscription } = useAuth();
  const params = useParams();
  const locale = (params.locale as string) || "ja";
  const [step, setStep] = useState<Step>("upload");
  const [image, setImage] = useState<{
    base64: string;
    mimeType: "image/jpeg" | "image/png";
  } | null>(null);
  const [result, setResultState] = useState<ScanTimesheetResponse | null>(null);
  // 結果ごとの受け渡し ID。結果を編集・作り直すまでは同じ ID で再送する
  const [handoffId, setHandoffId] = useState<string | null>(null);
  // ログインから戻って復元した結果か (ボタンの文言を「送信を続ける」にする)
  const [resumed, setResumed] = useState(false);
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  const [sendError, setSendError] = useState<SendError | null>(null);
  const [sendNotice, setSendNotice] = useState(false);
  // 送信は済んだが新しいタブを開けなかったときの「SwimHub で開く」リンク
  const [openLink, setOpenLink] = useState<string | null>(null);
  const [loginSheetVisible, setLoginSheetVisible] = useState(false);
  const restoredRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [userStatus, setUserStatus] = useState<UserStatusResponse | null>(null);
  const [guestCanUse, setGuestCanUse] = useState<boolean>(true);
  const [guestUsedCount, setGuestUsedCount] = useState<number>(0);
  const [statusLoading, setStatusLoading] = useState(true);

  const fetchStatus = useCallback(async () => {
    setStatusLoading(true);
    try {
      if (isGuest) {
        setGuestCanUse(canGuestUseToday("scanner"));
        setGuestUsedCount(getGuestTodayCount("scanner"));
        setUserStatus(null);
      } else if (isAuthenticated) {
        const res = await fetch("/api/user/status");
        if (res.ok) {
          setUserStatus(await res.json());
        }
        setGuestCanUse(true);
        setGuestUsedCount(0);
      } else {
        setUserStatus(null);
        setGuestCanUse(true);
        setGuestUsedCount(0);
      }
    } catch {
      // Silently fail - status is non-critical
    } finally {
      setStatusLoading(false);
    }
  }, [isGuest, isAuthenticated]);

  /** 結果を (編集・作り直しで) 更新する。受け渡し ID も作り直す */
  const setResult = useCallback((next: ScanTimesheetResponse | null) => {
    setResultState(next);
    setHandoffId(next ? crypto.randomUUID() : null);
    setResumed(false);
    setSendError(null);
    setSendNotice(false);
    setOpenLink(null);
  }, []);

  /** 結果表の編集。値が今と同じ (セルを開いて閉じただけなど) なら ID も表示も変えない */
  const handleDataChange = useCallback(
    (next: ScanTimesheetResponse) => {
      if (result && JSON.stringify(next) === JSON.stringify(result)) return;
      setResult(next);
    },
    [result, setResult],
  );

  // ログインから戻ったとき、退避した解析結果を復元する (自動では送らない)
  useEffect(() => {
    if (restoredRef.current) return;
    restoredRef.current = true;
    const pending = takePendingResult();
    if (!pending) return;
    setResultState(pending.result);
    setHandoffId(pending.handoffId);
    setResumed(true);
    setStep("result");
  }, []);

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
    if (!image) return;

    // ゲスト: 日次制限チェック
    if (isGuest) {
      if (!canGuestUseToday("scanner")) {
        setError(
          t("scanner.dailyLimitGuest"),
        );
        return;
      }
    }

    setStep("scanning");
    setError(null);

    try {
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
      };
      if (isGuest) {
        headers["X-Guest-Mode"] = "true";
      }

      const res = await fetch("/api/scan-timesheet", {
        method: "POST",
        headers,
        body: JSON.stringify({ image: image.base64, mimeType: image.mimeType }),
      });

      if (!res.ok) {
        const errBody: ApiErrorResponse = await res.json();
        switch (errBody.code) {
          case "DAILY_LIMIT_EXCEEDED":
            setError(
              isGuest
                ? t("scanner.dailyLimitGuest")
                : t("scanner.dailyLimitFree"),
            );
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

      // ゲスト: スキャン成功時に日次利用を記録
      if (isGuest) {
        markGuestUsedToday("scanner");
      }

      // Refresh user status after scan
      await fetchStatus();
    } catch {
      setError(t("scanner.networkError"));
      setStep("upload");
    }
  }, [image, isGuest, fetchStatus, t, setResult]);

  const handleReset = useCallback(() => {
    setStep("upload");
    setImage(null);
    setResult(null);
    setError(null);
  }, [setResult]);

  const showFreePlanNote =
    result !== null &&
    !checkIsPremium(subscription) &&
    result.menu.repCount * result.menu.setCount > SWIMHUB_FREE_PRACTICE_TIMES_PER_LOG;

  const needsLogin = isGuest || !user;

  const handleSend = () => {
    if (!result || !handoffId) return;
    // ゲストだけでなく、ログイン済みでもない状態 (ページの読み直しで isGuest が戻った場合など) も
    // anon のまま insert すると 42501 になるので、ログインを促す
    if (needsLogin) {
      setLoginSheetVisible(true);
      return;
    }
    if (sendingRef.current) return;

    setSendError(null);
    setSendNotice(false);
    setOpenLink(null);

    // 組み立てで弾く場合はタブを開かない
    const built = buildScannerHandoffPayload(result.menu, result.swimmers);
    if (!built.ok) {
      setSendError("invalidPayload");
      return;
    }

    sendingRef.current = true;
    setSending(true);
    // ポップアップブロックを避けるため、await より前 (クリックの中) で同期に空のタブを開く。
    // noopener は付けない (付けると戻り値が null になり、後から遷移できない)
    const tab = window.open("about:blank", "_blank");
    if (tab) {
      try {
        tab.opener = null;
      } catch {
        // 設定できなくても送信は続ける
      }
    }
    if (built.droppedTimes) setSendNotice(true);
    void send(tab, handoffId, built.payload);
  };

  const send = async (
    tab: Window | null,
    id: string,
    payload: { menu: unknown; swimmers: unknown },
  ) => {
    const fail = (error: SendError) => {
      tab?.close();
      setSendError(error);
    };
    try {
      const supabase = getSupabaseBrowserClient();
      if (!supabase) {
        fail("sendFailed");
        return;
      }
      // クライアントに Database 型が無く insert の引数が never になるため、列 GRANT の 3 列だけを型にする
      const table = supabase.from("scanner_handoffs") as unknown as {
        insert: (row: { id: string; menu: unknown; swimmers: unknown }) => PromiseLike<{
          error: { code?: string } | null;
        }>;
      };
      const { error } = await table.insert({ id, menu: payload.menu, swimmers: payload.swimmers });
      if (error && error.code !== PG_UNIQUE_VIOLATION) {
        fail(error.code === PG_INSUFFICIENT_PRIVILEGE ? "permissionDenied" : "sendFailed");
        return;
      }
    } catch {
      fail("sendFailed");
      return;
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
    const url = `${SWIMHUB_ORIGIN}/${locale}/scanner-import/${id}`;
    if (tab && !tab.closed) {
      tab.location.href = url;
    } else {
      // ポップアップがブロックされた (または閉じられた)。送信は済んでいるのでリンクで開けるようにする
      setOpenLink(url);
    }
  };

  /** ログインへ行く前に解析結果を退避する (ログイン後に結果画面へ戻って送信を続ける) */
  const stashForLogin = () => {
    if (!result || !handoffId) return;
    try {
      sessionStorage.setItem(PENDING_STORAGE_KEY, JSON.stringify({ ...result, handoffId }));
    } catch {
      // 退避できなくてもログインへは進める (結果は失われる)
    }
  };
  const loginHref = `/${locale}/login?redirect_to=${encodeURIComponent(`/${locale}`)}`;

  // canScan の判定
  const canScan = (() => {
    if (isGuest) {
      return guestCanUse;
    }
    if (userStatus) {
      return userStatus.canScan;
    }
    return false;
  })();

  const guestRemaining = Math.max(0, 1 - guestUsedCount);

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
        {!statusLoading && (isGuest || userStatus != null) && (
          <div className="flex items-center justify-between rounded-lg border border-border bg-card px-4 py-3">
            <div className="text-sm text-muted-foreground">
              {isGuest && (
                <div className="flex flex-col gap-0.5">
                  <span>
                    {t("scanner.todayRemaining")} <span className="font-bold text-foreground">{guestRemaining}</span>{" "}
                    {t("scanner.perDay")}
                  </span>
                  <span className="text-xs text-muted-foreground/70">
                    {t("scanner.registerForDaily")}
                  </span>
                </div>
              )}
              {!isGuest && userStatus?.plan === "premium" && (
                <span className="font-medium text-foreground">{t("scanner.unlimited")}</span>
              )}
              {!isGuest && userStatus?.plan === "free" && (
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
            {isGuest && (
              <Link href={`/${locale}/login`}>
                <Button variant="ghost" size="sm" className="text-blue-600">
                  {t("scanner.registerAccount")}
                </Button>
              </Link>
            )}
          </div>
        )}

        {/* Step 1: Upload */}
        {step === "upload" && (
          <div className="space-y-4">
            <h2 className="text-lg font-semibold text-foreground">{t("scanner.step1Title")}</h2>

            {!canScan && !statusLoading && (
              <div
                role="alert"
                className="rounded-md border border-yellow-200 bg-yellow-50 p-4 text-sm text-yellow-800"
              >
                {isGuest ? (
                  <div className="flex flex-col items-center gap-2">
                    <span>
                      {t("scanner.dailyLimitGuest")}
                    </span>
                    <Link href={`/${locale}/login`}>
                      <Button size="sm">{t("scanner.createFreeAccount")}</Button>
                    </Link>
                  </div>
                ) : (
                  t("scanner.dailyLimitFree")
                )}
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

            <ResultTable data={result} onDataChange={handleDataChange} />

            {result.swimmers.length > 0 && (
              <div className="space-y-2 rounded-lg border border-border bg-card p-4">
                <Button
                  size="lg"
                  className="w-full"
                  onClick={handleSend}
                  disabled={sending}
                >
                  {resumed ? t("scannerHandoff.continueSend") : t("scannerHandoff.send")}
                </Button>
                <p className="text-center text-xs text-muted-foreground">{t("scannerHandoff.sendHintWeb")}</p>
                {!isGuest && user?.email && (
                  <p className="text-center text-xs text-muted-foreground">
                    {t("scannerHandoff.sendingAccount", { email: user.email })}
                  </p>
                )}
                {showFreePlanNote && (
                  <p className="rounded-md border border-yellow-200 bg-yellow-50 p-2 text-xs text-yellow-800">
                    {t("scannerHandoff.freePlanLimitNote")}
                  </p>
                )}
                {sendNotice && (
                  <p role="status" className="rounded-md border border-yellow-200 bg-yellow-50 p-2 text-xs text-yellow-800">
                    {t("scannerHandoff.extraTimesDropped")}
                  </p>
                )}
                {sendError && (
                  <p role="alert" className="rounded-md border border-red-200 bg-red-50 p-2 text-sm text-red-800">
                    {t(`scannerHandoff.${sendError}`)}
                  </p>
                )}
                {openLink && (
                  <p className="text-center text-sm">
                    <a
                      href={openLink}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-blue-600 underline hover:text-blue-800"
                    >
                      {t("scannerHandoff.openInSwimHub")}
                    </a>
                  </p>
                )}
                {needsLogin && loginSheetVisible && (
                  <div role="dialog" className="space-y-3 rounded-lg border border-blue-200 bg-blue-50 p-4 text-center">
                    <p className="text-sm font-medium text-foreground">{t("scannerHandoff.loginRequired")}</p>
                    <div className="flex items-center justify-center gap-2">
                      <Link href={loginHref} onClick={stashForLogin}>
                        <Button size="sm">{t("scannerHandoff.goToLogin")}</Button>
                      </Link>
                      <Link href={loginHref} onClick={stashForLogin}>
                        <Button size="sm" variant="outline">{t("scannerHandoff.goToSignUp")}</Button>
                      </Link>
                      <Button size="sm" variant="ghost" onClick={() => setLoginSheetVisible(false)}>
                        {t("common.close")}
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            )}

            <div className="border-t border-border pt-4">
              <h3 className="mb-3 text-sm font-medium text-muted-foreground">{t("scanner.output")}</h3>
              <ExportButtons data={result} />
            </div>

            {isGuest && (
              <div className="rounded-lg border border-blue-200 bg-blue-50 p-4 text-center">
                <Link href={`/${locale}/login`}>
                  <Button size="sm" variant="outline" className="text-blue-600 border-blue-300">
                    {t("scanner.registerForMore")}
                  </Button>
                </Link>
              </div>
            )}
          </div>
        )}
      </div>
    </PullToRefresh>
  );
}
