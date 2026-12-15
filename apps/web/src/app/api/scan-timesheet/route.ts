import { NextResponse, type NextRequest } from "next/server";
import { verifyAuth, ensureUserDocument } from "@/lib/api-helpers";
import { reserveUserScan, releaseUserScan, logTokenConsumption } from "@/lib/supabase/usage";
import { scanTimesheetWithGemini } from "@/lib/gemini/client";
import { validateImageMimeType, validateImageSize, estimateBase64Size } from "@swimhub-scanner/shared/validation/image";
import { validateScanResult } from "@swimhub-scanner/shared/validation/scan-result";
import { PLAN_LIMITS } from "@swimhub-scanner/shared/types/plan";
import type { ScanTimesheetRequest, ScanTimesheetResponse, ApiErrorResponse } from "@swimhub-scanner/shared/types/api";

/**
 * 共通のスキャン処理（画像バリデーション → Gemini → レスポンス）
 */
async function performScan(
  body: ScanTimesheetRequest,
  maxSwimmers: number | null,
): Promise<NextResponse<ScanTimesheetResponse | ApiErrorResponse>> {
  // Validate image
  const mimeCheck = validateImageMimeType(body.mimeType);
  if (!mimeCheck.valid) {
    return NextResponse.json<ApiErrorResponse>(
      { error: mimeCheck.error!, code: "IMAGE_ERROR" },
      { status: 400 },
    );
  }

  const sizeBytes = estimateBase64Size(body.image);
  const sizeCheck = validateImageSize(sizeBytes);
  if (!sizeCheck.valid) {
    return NextResponse.json<ApiErrorResponse>(
      { error: sizeCheck.error!, code: "IMAGE_ERROR" },
      { status: 400 },
    );
  }

  // Call Gemini API (with 1 retry)
  let rawJson: string;
  try {
    rawJson = await scanTimesheetWithGemini({
      imageBase64: body.image,
      mimeType: body.mimeType,
    });
  } catch (firstError) {
    try {
      rawJson = await scanTimesheetWithGemini({
        imageBase64: body.image,
        mimeType: body.mimeType,
      });
    } catch {
      console.error("Gemini API failed after retry:", firstError);
      return NextResponse.json<ApiErrorResponse>(
        { error: "サーバーエラーが発生しました", code: "API_ERROR" },
        { status: 500 },
      );
    }
  }

  // Parse and validate Gemini response
  let parsed: ScanTimesheetResponse;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return NextResponse.json<ApiErrorResponse>(
      { error: "AI解析結果のパースに失敗しました", code: "PARSE_ERROR" },
      { status: 500 },
    );
  }

  if (!validateScanResult(parsed)) {
    return NextResponse.json<ApiErrorResponse>(
      { error: "AI解析結果の形式が不正です", code: "PARSE_ERROR" },
      { status: 500 },
    );
  }

  // Swimmer count check
  if (maxSwimmers !== null && parsed.swimmers.length > maxSwimmers) {
    return NextResponse.json<ApiErrorResponse>(
      {
        error: `無料プランでは${maxSwimmers}名まで解析可能です`,
        code: "SWIMMER_LIMIT_EXCEEDED",
      },
      { status: 400 },
    );
  }

  return NextResponse.json<ScanTimesheetResponse>(parsed);
}

export async function POST(request: NextRequest) {
  // 未認証でゲストとして処理する経路は無い。認証が成立しなかったら 401 を返す。
  // 旧版 mobile は X-Guest-Mode: true を付けて送り、IMAGE_ERROR のときだけ message を表示するため、
  // 未認証の 401 かつ X-Guest-Mode が "true" のときだけ、終了を知らせる IMAGE_ERROR にする。
  // 認証済みなら X-Guest-Mode の値に関わらず、必ずアカウント単位の日次枠を消費する。
  // 保護者の 403・判定エラーの 503 (verifyAuth が返す) は 401 ではないのでそのまま返す。
  const authResult = await verifyAuth(request);

  if ("error" in authResult) {
    if (authResult.error.status === 401 && request.headers.get("X-Guest-Mode") === "true") {
      return NextResponse.json<ApiErrorResponse>(
        { error: "ゲスト利用は終了しました。アプリを更新してログインしてください", code: "IMAGE_ERROR" },
        { status: 401 },
      );
    }
    return authResult.error;
  }

  // === 認証済みユーザー (Bearer/Cookie のいずれで成立した場合も必ずこちら) ===
  const {
    auth: { uid },
    supabase,
  } = authResult.result;

  // Get user document (auto-create on first login)
  const userDoc = await ensureUserDocument(supabase, uid);

  // Parse request body
  let body: ScanTimesheetRequest;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json<ApiErrorResponse>(
      { error: "リクエストの形式が不正です", code: "IMAGE_ERROR" },
      { status: 400 },
    );
  }

  // 無料枠を原子的に予約する (Gemini 呼び出しの前)。
  // C-4: 読み取り→Gemini呼び出し→加算という従来の構造では、読み取りと加算の間の
  // 競合窓で同一ユーザーの同時リクエストが両方「まだ枠がある」と判定できてしまう。
  // reserveUserScan は service_role 限定の RPC 経由で Premium 判定 (関数内部で
  // 導出。checkIsPremium() と同一ロジック) と使用量加算を1トランザクションで
  // 直列化するため、この競合窓が閉じる。失敗時は releaseUserScan で解放する。
  const reserveResult = await reserveUserScan(uid);
  if (!reserveResult.allowed) {
    return NextResponse.json<ApiErrorResponse>(
      { error: "今日の利用回数に達しました", code: "DAILY_LIMIT_EXCEEDED" },
      { status: 429 },
    );
  }

  // Premium は maxSwimmers 制限なし。isPremium は reserveUserScan (checkIsPremium
  // と同一ロジック) の判定結果を単一の情報源として使う。
  const planLimits = PLAN_LIMITS[userDoc.plan];
  const isPremium = reserveResult.isPremium;
  const maxSwimmers = isPremium ? null : planLimits.maxSwimmers;

  // 予約成功後のあらゆる離脱経路 (performScan 失敗・想定外の例外) で、原子的に
  // 予約した枠を解放する。scanSucceeded は成功レスポンスを返す直前にのみ true に
  // するため、finally はそれ以外の全ての return / throw で解放を実行する
  // (supabase/functions/scan-timesheet/index.ts と同じ try/finally パターン)。
  // released フラグで releaseUserScan の呼び出しを高々1回に限定する (二重解放は
  // 実質的な無料枠拡大になるため避ける)。
  let scanSucceeded = false;
  let released = false;
  const releaseReservation = async () => {
    if (released) return;
    released = true;
    await releaseUserScan(uid);
  };

  try {
    const result = await performScan(body, maxSwimmers);

    if (result.status === 200) {
      scanSucceeded = true;
      // Premium 以外はトークン消費ログ (監査用) を記録する。使用量そのものは
      // reserveUserScan が既に記録済みのため、このログ insert が失敗しても
      // クォータ判定には影響しない (握りつぶさずログのみ残す)。
      if (!isPremium) {
        try {
          await logTokenConsumption(supabase, uid, "scanner_scan");
        } catch (logError) {
          console.error("token_consumption_log の記録に失敗しました:", logError);
        }
      }
    }

    return result;
  } finally {
    if (!scanSucceeded) {
      await releaseReservation();
    }
  }
}
