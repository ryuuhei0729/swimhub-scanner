import React, { useState, useEffect, useCallback, useRef } from "react";
import {
  View,
  Text,
  TouchableOpacity,
  Pressable,
  Image,
  Alert,
  ActionSheetIOS,
  Platform,
  ActivityIndicator,
  ScrollView,
  RefreshControl,
  StyleSheet,
  Modal,
  Dimensions,
  KeyboardAvoidingView,
  AppState,
} from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  withTiming,
} from "react-native-reanimated";
import { Feather, Ionicons } from "@expo/vector-icons";
import { SafeAreaView } from "react-native-safe-area-context";
import { useTranslation } from "react-i18next";
import * as ImagePicker from "expo-image-picker";
import { useRouter } from "expo-router";
import { getUserStatus, scanTimesheet, guestScanTimesheet, ApiError } from "@/lib/api-client";
import { canGuestScanToday, recordGuestScan, getGuestTodayCount } from "@/lib/guest-daily-limit";
import { PLAN_LIMITS, checkIsPremium } from "@swimhub-scanner/shared";
import { useAuth } from "@/contexts/AuthProvider";
import { useScanResultStore } from "@/stores/scanResultStore";
import { shareTimesheetPdf, shareTimesheetImage } from "@/lib/timesheet-print";
import {
  validateImageMimeType,
  validateImageSize,
  estimateBase64Size,
  formatCircleTime,
} from "@swimhub-scanner/shared";
import type { UserStatusResponse } from "@swimhub-scanner/shared";
import { ResultTable } from "@/components/scanner/ResultTable";
import { ExportSheet } from "@/components/scanner/ExportSheet";
import { SendToSwimHub } from "@/components/scanner/SendToSwimHub";
import {
  createInterstitialAdController,
  isAdsConfigured,
  type InterstitialAdController,
} from "@/lib/ads/interstitial-ad";
import { prepareAdsSdk } from "@/lib/ads/ads-sdk";
import { shouldShowAds } from "@/lib/ads/ad-eligibility";
import { AdPrivacyOptionsLink } from "@/components/ads/AdPrivacyOptionsLink";
import { colors, spacing, radius, fontSize } from "@/theme";
import { UsageIndicator } from "@/components/plan/UsageIndicator";

type Step = "idle" | "scanning" | "result";

export default function ScannerScreen() {
  const { t } = useTranslation();
  const { user, isGuest, isAuthenticated, subscription } = useAuth();
  const router = useRouter();

  // ログインから戻って画面が作り直されても (AuthGate の replace など)、store に結果があれば結果画面から始める
  const [step, setStep] = useState<Step>(() =>
    useScanResultStore.getState().menu !== null ? "result" : "idle",
  );
  const [imageUri, setImageUri] = useState<string | null>(null);
  const [imageBase64, setImageBase64] = useState<string | null>(null);
  const [imageMimeType, setImageMimeType] = useState<string>("image/jpeg");
  const [userStatus, setUserStatus] = useState<UserStatusResponse | null>(null);
  const [guestCanScan, setGuestCanScan] = useState<boolean>(true);
  const [guestTodayCount, setGuestTodayCount] = useState<number>(0);
  const [error, setError] = useState<string | null>(null);
  const [statusLoading, setStatusLoading] = useState(true);
  const [statusError, setStatusError] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [templatePreviewVisible, setTemplatePreviewVisible] = useState(false);
  const [templateSectionOpen, setTemplateSectionOpen] = useState(false);

  // --- Pinch zoom state for template preview modal ---
  const scale = useSharedValue(1);
  const savedScale = useSharedValue(1);
  const translateX = useSharedValue(0);
  const translateY = useSharedValue(0);
  const savedTranslateX = useSharedValue(0);
  const savedTranslateY = useSharedValue(0);

  // --- Ad state ---
  const adControllerRef = useRef<InterstitialAdController | null>(null);
  // 同意取得・SDK 初期化が済み、広告コントローラーが使える状態か
  const [adsReady, setAdsReady] = useState(false);
  // 同意取得・初期化の再試行用（初回起動がオフラインだった場合などに、画像選択を契機にやり直す）
  const [adsInitAttempt, setAdsInitAttempt] = useState(0);
  // 解析中にアプリがバックグラウンド等へ移ったか（復帰直後に突然広告を出さないため）
  const leftAppDuringScanRef = useRef(false);

  const { menu, swimmers, setResult, reset: resetResult } = useScanResultStore();

  // Premium ユーザーかどうか（広告制御で使うため早めに定義）
  const isPremium = checkIsPremium(subscription);

  const fetchStatus = useCallback(async () => {
    setStatusLoading(true);
    setStatusError(false);
    try {
      if (isGuest) {
        const canScan = await canGuestScanToday();
        const todayCount = await getGuestTodayCount();
        setGuestCanScan(canScan);
        setGuestTodayCount(todayCount);
        setUserStatus(null);
      } else if (isAuthenticated) {
        const status = await getUserStatus();
        setUserStatus(status);
        setGuestCanScan(true);
        setGuestTodayCount(0);
      } else {
        setUserStatus(null);
        setGuestCanScan(true);
        setGuestTodayCount(0);
      }
    } catch (err) {
      console.error("ステータスの取得に失敗:", err);
      // 取得失敗を「上限到達」と混同しないよう区別する（誤って上限バナーを出さない）
      setStatusError(true);
    } finally {
      setStatusLoading(false);
    }
  }, [isGuest, isAuthenticated]);

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    await fetchStatus();
    setRefreshing(false);
  }, [fetchStatus]);

  useEffect(() => {
    fetchStatus();
  }, [fetchStatus]);

  // 広告を出してよいユーザーか（プランが確定していない間は出さない）
  const showAds = shouldShowAds({ isPremium, isGuest, isAuthenticated, userStatus });

  // 広告対象ユーザーの場合のみ、同意取得 (UMP) → SDK 初期化 → コントローラー生成を行う。
  // 画面表示時に行うことで、EEA 等の同意フォームが「画像選択の途中」に割り込まないようにする。
  useEffect(() => {
    if (!showAds || !isAdsConfigured()) return;
    let cancelled = false;
    prepareAdsSdk().then((ok) => {
      if (cancelled || !ok) return;
      const controller = createInterstitialAdController();
      if (!controller) return;
      adControllerRef.current = controller;
      setAdsReady(true);
    });
    return () => {
      cancelled = true;
      adControllerRef.current?.dispose();
      adControllerRef.current = null;
      setAdsReady(false);
    };
  }, [showAds, adsInitAttempt]);

  // 解析中にアプリを離れたかを記録する
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (nextState) => {
      if (nextState !== "active") leftAppDuringScanRef.current = true;
    });
    return () => subscription.remove();
  }, []);

  // Reset zoom when modal closes (JS thread)
  useEffect(() => {
    if (!templatePreviewVisible) {
      scale.value = withTiming(1);
      translateX.value = withTiming(0);
      translateY.value = withTiming(0);
      savedScale.value = 1;
      savedTranslateX.value = 0;
      savedTranslateY.value = 0;
    }
  }, [templatePreviewVisible, scale, savedScale, translateX, translateY, savedTranslateX, savedTranslateY]);

  const pinchGesture = Gesture.Pinch()
    .onUpdate((e) => {
      "worklet";
      scale.value = Math.min(Math.max(savedScale.value * e.scale, 1), 4);
    })
    .onEnd(() => {
      "worklet";
      savedScale.value = scale.value;
      if (scale.value <= 1) {
        scale.value = withTiming(1);
        translateX.value = withTiming(0);
        translateY.value = withTiming(0);
        savedScale.value = 1;
        savedTranslateX.value = 0;
        savedTranslateY.value = 0;
      }
    });

  const panGesture = Gesture.Pan()
    .onUpdate((e) => {
      "worklet";
      if (scale.value > 1) {
        translateX.value = savedTranslateX.value + e.translationX;
        translateY.value = savedTranslateY.value + e.translationY;
      }
    })
    .onEnd(() => {
      "worklet";
      savedTranslateX.value = translateX.value;
      savedTranslateY.value = translateY.value;
    });

  const doubleTap = Gesture.Tap()
    .numberOfTaps(2)
    .onEnd(() => {
      "worklet";
      scale.value = withTiming(1);
      translateX.value = withTiming(0);
      translateY.value = withTiming(0);
      savedScale.value = 1;
      savedTranslateX.value = 0;
      savedTranslateY.value = 0;
    });

  const composedGesture = Gesture.Simultaneous(pinchGesture, panGesture, doubleTap);

  const animatedImageStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: translateX.value },
      { translateY: translateY.value },
      { scale: scale.value },
    ],
  }));

  const pickImage = async (useCamera: boolean) => {
    setError(null);

    const options: ImagePicker.ImagePickerOptions = {
      mediaTypes: ["images"],
      quality: 0.8,
      base64: true,
    };

    let result: ImagePicker.ImagePickerResult;

    if (useCamera) {
      const permission = await ImagePicker.requestCameraPermissionsAsync();
      if (!permission.granted) {
        Alert.alert(t("scanner.cameraPermissionTitle"), t("scanner.cameraPermissionError"));
        return;
      }
      result = await ImagePicker.launchCameraAsync(options);
    } else {
      result = await ImagePicker.launchImageLibraryAsync(options);
    }

    if (result.canceled || !result.assets?.[0]) return;

    const asset = result.assets[0];
    const mimeType = asset.mimeType || "image/jpeg";

    // バリデーション
    const mimeCheck = validateImageMimeType(mimeType);
    if (!mimeCheck.valid) {
      setError(t("uploader.invalidFormat"));
      return;
    }

    if (asset.base64) {
      const size = estimateBase64Size(asset.base64);
      const sizeCheck = validateImageSize(size);
      if (!sizeCheck.valid) {
        setError(t("uploader.tooLarge"));
        return;
      }
    }

    setImageUri(asset.uri);
    setImageBase64(asset.base64 || null);
    setImageMimeType(mimeType);
  };

  const startScan = async () => {
    if (!imageBase64) return;

    // 権限チェック: トークン不足の場合はペイウォールに遷移
    if (!canScan) {
      if (isGuest) {
        router.push("/(auth)/get-started");
      } else if (isAuthenticated) {
        router.push("/(app)/paywall");
      }
      return;
    }

    setStep("scanning");
    setError(null);
    leftAppDuringScanRef.current = false;

    // --- Start API scan (広告は解析成功後に表示) ---
    try {
      const request = {
        image: imageBase64,
        mimeType: imageMimeType as "image/jpeg" | "image/png",
      };
      const response = isGuest ? await guestScanTimesheet(request) : await scanTimesheet(request);
      // ゲスト: 解析成功時のみ日次利用を記録
      if (isGuest) {
        await recordGuestScan();
      }

      // --- 解析成功: 結果の上にインタースティシャル広告を表示（premium は広告なし） ---
      // - 読み込みが間に合っていなければ待たずに結果へ進む
      // - 解析中にアプリを離れていた場合は出さない（復帰直後の予期しない全画面広告は
      //   AdMob ポリシー上 NG。Android 10+ ではバックグラウンドからの表示自体も制限される）
      // show() は広告が画面に出た時点で解決するため、結果画面は広告の裏で描画され、
      // 広告を閉じるとすぐに結果が見える。
      const controller = adControllerRef.current;
      if (
        showAds &&
        controller?.isReady() &&
        !leftAppDuringScanRef.current &&
        AppState.currentState === "active"
      ) {
        await controller.show();
      }

      setResult(response);
      setStep("result");
      // 利用状況を再取得
      fetchStatus();
    } catch (err) {
      setStep("idle");
      // ゲストでAPIエラーの場合、消費したトークンは戻さない（不正防止）
      if (err instanceof ApiError) {
        switch (err.code) {
          case "DAILY_LIMIT_EXCEEDED":
          case "TOKEN_EXHAUSTED":
            setError(t("scanner.dailyLimitReached"));
            break;
          case "SWIMMER_LIMIT_EXCEEDED":
            setError(t("scanner.swimmerLimitScan"));
            break;
          case "PARSE_ERROR":
            setError(t("scanner.parseError"));
            break;
          case "API_ERROR":
            setError(t("scanner.apiError"));
            break;
          case "IMAGE_ERROR":
            setError(err.message);
            break;
          default:
            setError(t("scanner.scanError"));
        }
      } else {
        const isNetworkError = err instanceof TypeError && err.message?.includes("Network");
        setError(
          isNetworkError
            ? t("scanner.networkError")
            : t("scanner.scanFailed"),
        );
      }
    }
  };

  const handleReset = () => {
    Alert.alert(
      t("scanner.discardTitle"),
      t("scanner.discardMessage"),
      [
        { text: t("common.cancel"), style: "cancel" },
        {
          text: t("scanner.discardConfirm"),
          style: "destructive",
          onPress: () => {
            setStep("idle");
            setImageUri(null);
            setImageBase64(null);
            setError(null);
            resetResult();
          },
        },
      ],
    );
  };

  const showImagePickerOptions = () => {
    if (Platform.OS === "ios") {
      ActionSheetIOS.showActionSheetWithOptions(
        {
          options: [t("common.cancel"), t("scanner.takePhoto"), t("scanner.chooseFromLibrary")],
          cancelButtonIndex: 0,
        },
        (buttonIndex) => {
          if (buttonIndex === 1) pickImage(true);
          else if (buttonIndex === 2) pickImage(false);
        },
      );
    } else {
      Alert.alert(t("scanner.selectImage"), "", [
        { text: t("scanner.takePhoto"), onPress: () => pickImage(true) },
        { text: t("scanner.chooseFromLibrary"), onPress: () => pickImage(false) },
        { text: t("common.cancel"), style: "cancel" },
      ]);
    }
  };

  // canScan の判定（サーバーの canScan を正とする。tokensRemaining は表示専用）
  const canScan = (() => {
    // Premium（active / trialing）は常にOK
    if (isPremium) return true;
    if (isGuest) {
      return guestCanScan;
    }
    if (userStatus) {
      return userStatus.canScan;
    }
    return false;
  })();

  // 画像を選んだら広告を先読みする。読み込み済みなら再リクエストしない（選び直し対策）。
  // 解析できない状態（上限到達など）では広告を出す機会が無いため読み込まない。
  useEffect(() => {
    if (!showAds || !imageBase64 || !canScan) return;
    if (!adsReady) {
      // 準備に失敗していた（同意情報を取得できなかった等）場合はここで再試行する。
      // prepareAdsSdk はメモ化されているため、準備中であれば同じ処理を待つだけになる。
      setAdsInitAttempt((n) => n + 1);
      return;
    }
    adControllerRef.current?.ensureLoaded();
  }, [showAds, adsReady, imageBase64, canScan]);

  // 表示用の残り回数
  const dailyLimit = PLAN_LIMITS.guest.dailyScanLimit ?? 1;
  const guestRemaining = Math.max(0, dailyLimit - guestTodayCount);
  const displayTokens = (() => {
    if (isPremium) return null; // Premium は無制限
    if (isGuest) return guestRemaining;
    if (userStatus?.tokensRemaining !== undefined) return userStatus.tokensRemaining;
    return null;
  })();

  // Step 2: 解析中
  if (step === "scanning") {
    return (
      <SafeAreaView style={styles.container}>
        <View style={styles.resultHeader}>
          <Text style={styles.resultHeaderTitle}>{t("scanner.scanningHeader")}</Text>
        </View>
        <View style={styles.scanningContainer}>
          <ActivityIndicator size="large" color={colors.primary} />
          <Text style={styles.scanningText}>{t("scanner.scanning")}</Text>
          <Text style={styles.scanningSubtext}>{t("scanner.scanningWait")}</Text>
        </View>
      </SafeAreaView>
    );
  }

  // Step 3: 結果確認
  if (step === "result" && menu) {
    return (
      <SafeAreaView style={styles.container}>
        <View style={styles.resultHeader}>
          <Text style={styles.resultHeaderTitle}>{t("scanner.resultHeader")}</Text>
        </View>
        <KeyboardAvoidingView
          style={styles.keyboardView}
          behavior={Platform.OS === "ios" ? "padding" : "height"}
        >
        <ScrollView
          style={styles.resultContainer}
          keyboardShouldPersistTaps="handled"
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={handleRefresh} />}
        >
          <View style={styles.menuInfo}>
            <Text style={styles.menuTitle}>{t("scanner.menuInfo")}</Text>
            <Text style={styles.menuDescription}>{menu.description}</Text>
            <View style={styles.menuDetails}>
              <Text style={styles.menuDetail}>{t("result.distance")}: {menu.distance}m</Text>
              <Text style={styles.menuDetail}>{t("result.repCount")}: {menu.repCount}{t("result.repShort")}</Text>
              <Text style={styles.menuDetail}>{t("result.setCount")}: {menu.setCount}{t("result.set")}</Text>
              {menu.circle && (
                <Text style={styles.menuDetail}>
                  {t("result.circle")}: {formatCircleTime(menu.circle)}
                </Text>
              )}
            </View>
          </View>

          {swimmers.length > 0 ? (
            <>
              <ResultTable />
              <SendToSwimHub />
              <ExportSheet />
            </>
          ) : (
            <View style={styles.emptyResultContainer}>
              <Feather name="users" size={36} color={colors.mutedLight} />
              <Text style={styles.emptyResultTitle}>{t("scanner.noSwimmersTitle")}</Text>
              <Text style={styles.emptyResultMessage}>{t("scanner.noSwimmersMessage")}</Text>
            </View>
          )}

          <TouchableOpacity style={styles.resetButton} onPress={handleReset}>
            <Text style={styles.resetButtonText}>{t("scanner.newScanReset")}</Text>
          </TouchableOpacity>

          {isGuest && (
            <TouchableOpacity
              style={styles.signupPromptButton}
              onPress={() => router.push("/(auth)/get-started")}
            >
              <Text style={styles.signupPromptText}>{t("scanner.registerForMore")}</Text>
            </TouchableOpacity>
          )}

          <View style={{ height: spacing.xxl }} />
        </ScrollView>
        </KeyboardAvoidingView>
      </SafeAreaView>
    );
  }

  // Step 1 step flow data
  const stepFlow: Array<{ icon: React.ComponentProps<typeof Feather>["name"]; label: string }> = [
    { icon: "camera", label: t("scanner.step1Short") },
    { icon: "cpu", label: t("scanner.step2Short") },
    { icon: "download-cloud", label: t("scanner.step3Short") },
  ];

  // Step 1: 画像選択
  return (
    <SafeAreaView style={styles.container}>
      <ScrollView
        contentContainerStyle={styles.idleScrollContent}
        showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={handleRefresh} />}
      >
        {/* Top bar: auth chip */}
        <View style={styles.topBar}>
          {isAuthenticated ? (
            <Pressable
              testID="home-account-chip"
              style={styles.accountChip}
              onPress={() => router.push("/(app)/account")}
            >
              <Ionicons name="person-circle" size={18} color={colors.primary} />
              <Text style={styles.accountChipText} numberOfLines={1}>
                {user?.user_metadata?.name || user?.email || t("scanner.account")}
              </Text>
            </Pressable>
          ) : (
            <View style={styles.guestBar}>
              <Text style={styles.guestLabel}>{t("scanner.guestMode")}</Text>
              <Pressable
                testID="home-login-chip"
                style={styles.loginChip}
                onPress={() => router.push("/(app)/login-method")}
              >
                <Text style={styles.loginChipText}>{t("common.login")}</Text>
                <Ionicons name="arrow-forward" size={14} color={colors.white} />
              </Pressable>
            </View>
          )}
        </View>

        {/* Hero message */}
        <View style={styles.heroSection}>
          <Text style={styles.heroMessage}>{t("scanner.heroMessage")}</Text>
        </View>

        {/* Visual step flow */}
        <View style={styles.stepFlow}>
          {stepFlow.map((item, i) => (
            <React.Fragment key={item.label}>
              <View style={styles.stepCard}>
                <View style={styles.stepCardIcon}>
                  <Feather name={item.icon} size={20} color={colors.primary} />
                </View>
                <Text style={styles.stepCardLabel}>{item.label}</Text>
              </View>
              {i < stepFlow.length - 1 && (
                <Feather name="arrow-right" size={14} color={colors.mutedLight} style={styles.stepArrow} />
              )}
            </React.Fragment>
          ))}
        </View>

        {/* Main CTA card */}
        <View style={styles.ctaCard}>
          {/* Usage indicator inside card */}
          {!statusLoading && (
            <UsageIndicator
              plan={isPremium ? "premium" : isGuest ? "guest" : "free"}
              remaining={displayTokens}
              dailyLimit={isPremium ? null : (PLAN_LIMITS[isGuest ? "guest" : "free"].dailyScanLimit ?? 1)}
              onUpsellPress={() => {
                if (isGuest) {
                  router.push("/(auth)/get-started");
                } else {
                  router.push("/(app)/paywall");
                }
              }}
            />
          )}

          {imageUri ? (
            <>
              <TouchableOpacity
                style={styles.previewContainer}
                onPress={showImagePickerOptions}
                activeOpacity={0.8}
              >
                <Image source={{ uri: imageUri }} style={styles.previewImage} resizeMode="contain" />
                <TouchableOpacity
                  style={styles.removeImageButton}
                  onPress={() => {
                    setImageUri(null);
                    setImageBase64(null);
                    setImageMimeType("image/jpeg");
                    setError(null);
                  }}
                >
                  <Feather name="x" size={16} color={colors.white} />
                </TouchableOpacity>
                <View style={styles.changeImageHint}>
                  <Feather name="refresh-cw" size={14} color={colors.white} />
                  <Text style={styles.changeImageHintText}>{t("scanner.changeImageHint")}</Text>
                </View>
              </TouchableOpacity>

              <Pressable
                style={({ pressed }) => [
                  styles.primaryButton,
                  pressed && styles.buttonPressed,
                  !canScan && styles.buttonDisabled,
                ]}
                onPress={startScan}
                disabled={!canScan}
              >
                <Text style={styles.primaryButtonText}>{t("scanner.scan")}</Text>
              </Pressable>
            </>
          ) : (
            <Pressable
              style={({ pressed }) => [
                styles.ctaTouchTarget,
                pressed && styles.ctaTouchTargetPressed,
              ]}
              onPress={showImagePickerOptions}
            >
              <View style={styles.ctaIconCircle}>
                <Feather name="camera" size={36} color={colors.primary} />
              </View>
              <Text style={styles.ctaTitle}>{t("scanner.selectImage")}</Text>
              <Text style={styles.ctaDescription}>{t("scanner.selectImageDesc")}</Text>
            </Pressable>
          )}

          {/* Error */}
          {error && (
            <View style={styles.errorContainer}>
              <Text style={styles.errorText}>{error}</Text>
            </View>
          )}

          {/* Limit warning / ステータス取得エラー */}
          {!canScan && statusError ? (
            <Pressable style={styles.limitBanner} onPress={fetchStatus}>
              <Text style={styles.limitBannerText}>{t("scanner.statusFetchError")}</Text>
              <Text style={styles.limitBannerLink}>{t("scanner.statusFetchRetry")}</Text>
            </Pressable>
          ) : (
            // ステータス取得中は userStatus が null で canScan=false になるため、
            // ロード完了までは「上限到達」バナーを出さない（誤表示防止）
            !canScan && !statusLoading && (
              <Pressable
                style={styles.limitBanner}
                onPress={() => {
                  if (isGuest) {
                    router.push("/(auth)/get-started");
                  } else {
                    router.push("/(app)/paywall");
                  }
                }}
              >
                <Text style={styles.limitBannerText}>
                  {t("scanner.dailyLimitReached")}
                </Text>
                <Text style={styles.limitBannerLink}>
                  {isGuest ? t("scanner.dailyLimitRegisterLink") : t("scanner.dailyLimitUpgradeLink")}
                </Text>
              </Pressable>
            )
          )}
        </View>

        {/* Guest hint below card */}
        {!isAuthenticated && (
          <View style={styles.guestHintRow}>
            <Text style={styles.guestHintText}>{t("scanner.guestLimitHint")}</Text>
            <Text style={styles.guestHintSub}>{t("scanner.registerUnlockHint")}</Text>
          </View>
        )}

        {/* 広告のプライバシー設定（EEA 等で必要な場合のみ表示。ログインユーザーはアカウント画面から） */}
        {isGuest && (
          <AdPrivacyOptionsLink containerStyle={styles.guestHintRow} style={styles.guestHintSub} />
        )}

        {/* Collapsible template section */}
        <View style={styles.templateSection}>
          <Pressable
            testID="home-template-toggle"
            style={({ pressed }) => [
              styles.templateToggleRow,
              pressed && styles.templateTogglePressed,
            ]}
            onPress={() => setTemplateSectionOpen((v) => !v)}
          >
            <Feather name="file-text" size={18} color={colors.primary} />
            <Text style={styles.templateToggleText}>{t("scanner.templateToggle")}</Text>
            <Feather
              name={templateSectionOpen ? "chevron-down" : "chevron-right"}
              size={18}
              color={colors.primary}
              style={styles.templateToggleChevron}
            />
          </Pressable>

          {templateSectionOpen && (
            <View style={styles.templateButtonRow}>
              <TouchableOpacity
                style={styles.templateButton}
                onPress={shareTimesheetPdf}
                activeOpacity={0.7}
              >
                <Feather name="file-text" size={14} color={colors.primary} />
                <Text style={styles.templateButtonText}>PDF</Text>
              </TouchableOpacity>
              <TouchableOpacity
                testID="home-template-image-button"
                style={styles.templateButton}
                onPress={() => setTemplatePreviewVisible(true)}
                activeOpacity={0.7}
              >
                <Feather name="image" size={14} color={colors.primary} />
                <Text style={styles.templateButtonText}>{t("scanner.templateImage")}</Text>
              </TouchableOpacity>
            </View>
          )}
        </View>

        <View style={{ height: spacing.xl }} />
      </ScrollView>

      {/* テンプレート画像プレビューモーダル */}
      <Modal
        visible={templatePreviewVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setTemplatePreviewVisible(false)}
      >
        <TouchableOpacity
          style={styles.modalOverlay}
          activeOpacity={1}
          onPress={() => setTemplatePreviewVisible(false)}
        >
          <SafeAreaView style={styles.modalContent} pointerEvents="box-none">
            <View style={styles.modalImageContainer}>
              <GestureDetector gesture={composedGesture}>
                <Animated.Image
                  source={require("../../assets/timesheet-template.png")}
                  style={[styles.modalImage, animatedImageStyle]}
                  resizeMode="contain"
                />
              </GestureDetector>
            </View>
            <View style={styles.modalFooter}>
              <TouchableOpacity
                style={styles.modalCloseButton}
                onPress={() => setTemplatePreviewVisible(false)}
              >
                <Text style={styles.modalCloseText}>{t("common.close")}</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.modalSaveButton} onPress={shareTimesheetImage}>
                <Text style={styles.modalSaveText}>{t("common.save")}</Text>
              </TouchableOpacity>
            </View>
          </SafeAreaView>
        </TouchableOpacity>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.background,
  },
  keyboardView: {
    flex: 1,
  },
  // Step 1: Idle - scroll wrapper
  idleScrollContent: {
    flexGrow: 1,
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.md,
  },
  // Top bar
  topBar: {
    flexDirection: "row",
    justifyContent: "flex-end",
    alignItems: "center",
    marginBottom: spacing.xl,
  },
  accountChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: colors.background,
    borderRadius: radius.xxl,
    paddingVertical: spacing.sm,
    paddingHorizontal: 14,
    borderWidth: 1,
    borderColor: colors.primaryBorder,
  },
  accountChipText: {
    fontSize: fontSize.md,
    fontWeight: "600",
    color: colors.primary,
    flexShrink: 1,
  },
  guestBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
  },
  guestLabel: {
    fontSize: fontSize.sm,
    color: colors.mutedLight,
    fontWeight: "500",
  },
  loginChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
    backgroundColor: colors.primary,
    borderRadius: radius.xxl,
    paddingVertical: spacing.sm,
    paddingHorizontal: 14,
  },
  loginChipText: {
    fontSize: fontSize.md,
    fontWeight: "600",
    color: colors.white,
  },
  // Hero message
  heroSection: {
    marginBottom: spacing.xl,
  },
  heroMessage: {
    fontSize: fontSize["3xl"],
    fontWeight: "800",
    color: colors.text,
    lineHeight: 34,
    letterSpacing: -0.3,
  },
  // Visual step flow
  stepFlow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: spacing.xl,
    gap: spacing.xs,
  },
  stepCard: {
    alignItems: "center",
    gap: spacing.xs,
    flex: 1,
  },
  stepCardIcon: {
    width: 44,
    height: 44,
    borderRadius: radius.md,
    backgroundColor: colors.primaryLight,
    alignItems: "center",
    justifyContent: "center",
  },
  stepCardLabel: {
    fontSize: fontSize.xs,
    fontWeight: "600",
    color: colors.textSecondary,
    textAlign: "center",
  },
  stepArrow: {
    marginBottom: 20,
  },
  // Main CTA card
  ctaCard: {
    backgroundColor: colors.surface,
    borderRadius: radius.xxl,
    padding: spacing.xl,
    width: "100%",
    alignItems: "center",
    gap: spacing.md,
    shadowColor: colors.shadow,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.08,
    shadowRadius: 8,
    elevation: 3,
    marginBottom: spacing.md,
  },
  ctaTouchTarget: {
    width: "100%",
    alignItems: "center",
    paddingVertical: spacing.xl,
    gap: spacing.md,
    borderWidth: 2,
    borderColor: colors.primaryBorder,
    borderStyle: "dashed",
    borderRadius: radius.xl,
  },
  ctaTouchTargetPressed: {
    backgroundColor: colors.primaryLight,
    borderColor: colors.primary,
  },
  ctaIconCircle: {
    width: 72,
    height: 72,
    borderRadius: radius.xxl,
    backgroundColor: colors.primaryLight,
    alignItems: "center",
    justifyContent: "center",
  },
  ctaTitle: {
    fontSize: fontSize.xxl,
    fontWeight: "700",
    color: colors.text,
  },
  ctaDescription: {
    fontSize: fontSize.sm,
    color: colors.muted,
    textAlign: "center",
    lineHeight: 18,
  },
  primaryButton: {
    backgroundColor: colors.primary,
    borderRadius: radius.md,
    paddingVertical: 14,
    paddingHorizontal: spacing.xl,
    width: "100%",
    alignItems: "center",
  },
  buttonPressed: {
    opacity: 0.85,
  },
  buttonDisabled: {
    opacity: 0.5,
  },
  primaryButtonText: {
    color: colors.white,
    fontSize: fontSize.base,
    fontWeight: "600",
  },
  errorContainer: {
    backgroundColor: colors.errorBackground,
    borderRadius: radius.md,
    padding: 10,
    width: "100%",
  },
  errorText: {
    color: colors.destructive,
    fontSize: fontSize.sm,
    textAlign: "center",
  },
  previewContainer: {
    position: "relative",
    backgroundColor: colors.surfaceRaised,
    borderRadius: radius.lg,
    overflow: "hidden",
    width: "100%",
  },
  previewImage: {
    width: "100%",
    height: 200,
  },
  removeImageButton: {
    position: "absolute",
    top: spacing.sm,
    right: spacing.sm,
    backgroundColor: "rgba(0,0,0,0.5)",
    borderRadius: 14,
    width: 28,
    height: 28,
    justifyContent: "center",
    alignItems: "center",
  },
  changeImageHint: {
    position: "absolute",
    bottom: spacing.sm,
    right: spacing.sm,
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "rgba(0,0,0,0.5)",
    borderRadius: radius.lg,
    paddingHorizontal: 10,
    paddingVertical: spacing.xs,
    gap: spacing.xs,
  },
  changeImageHintText: {
    color: colors.white,
    fontSize: fontSize.sm,
    fontWeight: "500",
  },
  limitBanner: {
    backgroundColor: colors.warningBackground,
    borderWidth: 1,
    borderColor: colors.warningBorder,
    borderRadius: radius.sm,
    padding: spacing.sm,
    width: "100%",
  },
  limitBannerText: {
    fontSize: fontSize.xs,
    color: colors.amber,
    lineHeight: 16,
  },
  limitBannerLink: {
    fontSize: fontSize.xs,
    color: colors.warningText,
    fontWeight: "600",
    lineHeight: 16,
    marginTop: spacing.xs,
    textDecorationLine: "underline",
  },
  // Guest hint row
  guestHintRow: {
    alignItems: "center",
    gap: 2,
    marginBottom: spacing.md,
  },
  guestHintText: {
    fontSize: fontSize.xs,
    color: colors.muted,
    textAlign: "center",
  },
  guestHintSub: {
    fontSize: fontSize.xs,
    color: colors.primary,
    fontWeight: "500",
  },
  // Collapsible template section
  templateSection: {
    alignItems: "stretch",
    width: "100%",
    marginTop: spacing.md,
  },
  templateToggleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.lg,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.primaryBorder,
    backgroundColor: colors.primaryLight,
  },
  templateTogglePressed: {
    opacity: 0.7,
  },
  templateToggleText: {
    flex: 1,
    fontSize: fontSize.base,
    color: colors.primaryDark,
    fontWeight: "600",
  },
  templateToggleChevron: {
    marginLeft: "auto",
  },
  templateButtonRow: {
    flexDirection: "row",
    gap: spacing.sm,
    marginTop: spacing.xs,
  },
  templateButton: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 6,
    paddingHorizontal: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.borderLight,
    backgroundColor: colors.surface,
    gap: spacing.xs,
  },
  templateButtonText: {
    color: colors.primary,
    fontSize: fontSize.sm,
    fontWeight: "600",
  },
  signupPromptButton: {
    marginTop: spacing.md,
    backgroundColor: colors.background,
    borderRadius: radius.md,
    paddingVertical: spacing.md,
    alignItems: "center",
    borderWidth: 1,
    borderColor: colors.primaryBorder,
  },
  signupPromptText: {
    color: colors.primary,
    fontSize: fontSize.md,
    fontWeight: "600",
  },
  // Result header
  resultHeader: {
    backgroundColor: colors.surface,
    paddingVertical: 14,
    paddingHorizontal: spacing.lg,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
    alignItems: "center",
  },
  resultHeaderTitle: {
    fontSize: fontSize.xl,
    fontWeight: "600",
    color: colors.text,
  },
  // Step 2: Scanning
  scanningContainer: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
  },
  scanningText: {
    marginTop: spacing.lg,
    fontSize: fontSize.xxl,
    fontWeight: "600",
    color: colors.textSecondary,
  },
  scanningSubtext: {
    marginTop: spacing.sm,
    fontSize: fontSize.md,
    color: colors.muted,
  },
  // Step 3: Result
  resultContainer: {
    flex: 1,
    padding: spacing.lg,
  },
  menuInfo: {
    backgroundColor: colors.background,
    borderRadius: radius.lg,
    padding: spacing.lg,
    marginBottom: spacing.lg,
  },
  menuTitle: {
    fontSize: fontSize.lg,
    fontWeight: "bold",
    color: colors.primaryDarkest,
    marginBottom: spacing.xs,
  },
  menuDescription: {
    fontSize: fontSize.md,
    color: colors.textSecondary,
    marginBottom: spacing.sm,
  },
  menuDetails: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: spacing.sm,
  },
  menuDetail: {
    fontSize: 13,
    color: colors.muted,
    backgroundColor: colors.primaryLight,
    borderRadius: radius.xs,
    paddingHorizontal: spacing.sm,
    paddingVertical: 2,
  },
  // Result: empty state (全選手削除後)
  emptyResultContainer: {
    alignItems: "center",
    gap: spacing.sm,
    paddingVertical: spacing.xxl,
  },
  emptyResultTitle: {
    fontSize: fontSize.lg,
    fontWeight: "600",
    color: colors.textSecondary,
  },
  emptyResultMessage: {
    fontSize: fontSize.sm,
    color: colors.muted,
    textAlign: "center",
    paddingHorizontal: spacing.xl,
  },
  resetButton: {
    backgroundColor: colors.surfaceRaised,
    height: 48,
    borderRadius: radius.lg,
    justifyContent: "center",
    alignItems: "center",
    marginTop: spacing.lg,
    borderWidth: 1,
    borderColor: colors.borderLight,
  },
  resetButtonText: {
    color: colors.textSecondary,
    fontSize: fontSize.base,
    fontWeight: "600",
  },
  // Modal
  modalOverlay: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.8)",
  },
  modalContent: {
    flex: 1,
  },
  modalImageContainer: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    padding: spacing.lg,
    overflow: "hidden",
  },
  modalImage: {
    width: Dimensions.get("window").width - spacing.xxl,
    height: Dimensions.get("window").height * 0.7,
  },
  modalFooter: {
    flexDirection: "row",
    justifyContent: "space-between",
    paddingHorizontal: spacing.xl,
    paddingBottom: spacing.xl,
    paddingTop: spacing.md,
    gap: spacing.md,
  },
  modalSaveButton: {
    flex: 1,
    backgroundColor: colors.primary,
    borderRadius: radius.md,
    paddingVertical: 12,
    paddingHorizontal: spacing.xl,
    alignItems: "center",
  },
  modalSaveText: {
    color: colors.white,
    fontSize: fontSize.base,
    fontWeight: "600",
  },
  modalCloseButton: {
    flex: 1,
    backgroundColor: "transparent",
    borderWidth: 1,
    borderColor: colors.white,
    borderRadius: radius.md,
    paddingVertical: 12,
    paddingHorizontal: spacing.xl,
    alignItems: "center",
  },
  modalCloseText: {
    color: colors.white,
    fontSize: fontSize.base,
    fontWeight: "600",
  },
});
