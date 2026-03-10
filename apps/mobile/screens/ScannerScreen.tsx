import React, { useState, useEffect, useCallback, useRef } from 'react'
import {
  View,
  Text,
  TouchableOpacity,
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
} from 'react-native'
import { Feather } from '@expo/vector-icons'
import { SafeAreaView } from 'react-native-safe-area-context'
import * as ImagePicker from 'expo-image-picker'
import { useNavigation } from '@react-navigation/native'
import type { NativeStackNavigationProp } from '@react-navigation/native-stack'
import { useTranslation } from 'react-i18next'
import { getUserStatus, scanTimesheet, guestScanTimesheet, ApiError } from '@/lib/api-client'
import { getGuestTokenBalance, consumeGuestToken } from '@/lib/guest-tokens'
import { useAuth } from '@/contexts/AuthProvider'
import { useScanResultStore } from '@/stores/scanResultStore'
import { shareTimesheetPdf, shareTimesheetImage } from '@/lib/timesheet-print'
import { validateImageMimeType, validateImageSize, estimateBase64Size } from '@swimhub-scanner/shared'
import type { UserStatusResponse } from '@swimhub-scanner/shared'
import { ResultTable } from '@/components/scanner/ResultTable'
import { ExportSheet } from '@/components/scanner/ExportSheet'
import {
  createRewardedAdController,
  type AdState,
  type RewardedAdController,
} from '@/lib/ads/rewarded-ad'
import type { MainStackParamList } from '@/navigation/types'

type Step = 'idle' | 'scanning' | 'result'

export const ScannerScreen: React.FC = () => {
  const { t } = useTranslation()
  const { isGuest, isAuthenticated } = useAuth()
  const navigation = useNavigation<NativeStackNavigationProp<MainStackParamList>>()

  const [step, setStep] = useState<Step>('idle')
  const [imageUri, setImageUri] = useState<string | null>(null)
  const [imageBase64, setImageBase64] = useState<string | null>(null)
  const [imageMimeType, setImageMimeType] = useState<string>('image/jpeg')
  const [userStatus, setUserStatus] = useState<UserStatusResponse | null>(null)
  const [guestTokens, setGuestTokens] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [statusLoading, setStatusLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [templatePreviewVisible, setTemplatePreviewVisible] = useState(false)

  // --- Ad state ---
  const adControllerRef = useRef<RewardedAdController | null>(null)
  const [adState, setAdState] = useState<AdState>('idle')
  const [adUnavailable, setAdUnavailable] = useState(false)
  const scanTriggeredRef = useRef(false)

  const { menu, swimmers, setResult, reset: resetResult } = useScanResultStore()

  const fetchStatus = useCallback(async () => {
    setStatusLoading(true)
    try {
      if (isGuest) {
        const balance = await getGuestTokenBalance()
        setGuestTokens(balance)
        setUserStatus(null)
      } else if (isAuthenticated) {
        const status = await getUserStatus()
        setUserStatus(status)
        setGuestTokens(null)
      } else {
        setUserStatus(null)
        setGuestTokens(null)
      }
    } catch (err) {
      console.error('ステータスの取得に失敗:', err)
    } finally {
      setStatusLoading(false)
    }
  }, [isGuest, isAuthenticated])

  const handleRefresh = useCallback(async () => {
    setRefreshing(true)
    await fetchStatus()
    setRefreshing(false)
  }, [fetchStatus])

  useEffect(() => {
    fetchStatus()
  }, [fetchStatus])

  // Preload ad when user selects an image
  useEffect(() => {
    if (!imageBase64) return

    const controller = createRewardedAdController()
    if (!controller) {
      setAdUnavailable(true)
      return
    }
    adControllerRef.current = controller

    const unsubscribe = controller.onStateChange((state) => {
      setAdState(state)
    })

    controller.load()

    return () => {
      unsubscribe()
      controller.dispose()
    }
  }, [imageBase64])

  // If ad loads AFTER scan was triggered, show it automatically
  useEffect(() => {
    if (scanTriggeredRef.current && adState === 'loaded' && !adUnavailable) {
      adControllerRef.current?.show().catch(() => setAdUnavailable(true))
    }
  }, [adState, adUnavailable])

  const pickImage = async (useCamera: boolean) => {
    setError(null)

    const options: ImagePicker.ImagePickerOptions = {
      mediaTypes: ['images'],
      quality: 0.8,
      base64: true,
    }

    let result: ImagePicker.ImagePickerResult

    if (useCamera) {
      const permission = await ImagePicker.requestCameraPermissionsAsync()
      if (!permission.granted) {
        Alert.alert(t('auth.errors.generic'), t('scanner.errors.cameraPermission', 'カメラへのアクセスが許可されていません'))
        return
      }
      result = await ImagePicker.launchCameraAsync(options)
    } else {
      result = await ImagePicker.launchImageLibraryAsync(options)
    }

    if (result.canceled || !result.assets?.[0]) return

    const asset = result.assets[0]
    const mimeType = asset.mimeType || 'image/jpeg'

    // バリデーション
    if (!validateImageMimeType(mimeType)) {
      setError(t('uploader.errors.invalidFormat'))
      return
    }

    if (asset.base64) {
      const size = estimateBase64Size(asset.base64)
      if (!validateImageSize(size)) {
        setError(t('uploader.errors.tooLarge'))
        return
      }
    }

    setImageUri(asset.uri)
    setImageBase64(asset.base64 || null)
    setImageMimeType(mimeType)
  }

  const startScan = async () => {
    if (!imageBase64) return

    // ゲスト: ローカルトークンチェック & 消費
    if (isGuest) {
      const success = await consumeGuestToken()
      if (!success) {
        setError(t('scanner.errors.guestTokenExhausted'))
        return
      }
    }

    setStep('scanning')
    setError(null)
    scanTriggeredRef.current = true

    // --- Show ad (parallel with scanning) ---
    const controller = adControllerRef.current
    if (controller) {
      const currentState = controller.getState()
      if (currentState === 'loaded') {
        controller.show().catch(() => setAdUnavailable(true))
      } else if (currentState !== 'loading') {
        setAdUnavailable(true)
      }
    }

    // --- Start API scan ---
    try {
      const request = {
        image: imageBase64,
        mimeType: imageMimeType as 'image/jpeg' | 'image/png',
      }
      const response = isGuest
        ? await guestScanTimesheet(request)
        : await scanTimesheet(request)
      setResult(response)
      setStep('result')
      // 利用状況を再取得
      fetchStatus()
    } catch (err) {
      setStep('idle')
      // ゲストでAPIエラーの場合、消費したトークンは戻さない（不正防止）
      if (err instanceof ApiError) {
        switch (err.code) {
          case 'DAILY_LIMIT_EXCEEDED':
          case 'TOKEN_EXHAUSTED':
            setError(t('scanner.errors.dailyLimitExceeded'))
            break
          case 'SWIMMER_LIMIT_EXCEEDED':
            setError(t('scanner.errors.swimmerLimitExceeded'))
            break
          case 'PARSE_ERROR':
            setError(t('scanner.errors.parseError'))
            break
          case 'API_ERROR':
            setError(t('scanner.errors.parseError'))
            break
          case 'IMAGE_ERROR':
            setError(err.message)
            break
          default:
            setError(t('auth.errors.generic'))
        }
      } else {
        const isNetworkError = err instanceof TypeError && err.message?.includes('Network')
        setError(
          isNetworkError
            ? t('scanner.errors.networkError')
            : t('auth.errors.generic')
        )
      }
    }
  }

  const handleReset = () => {
    setStep('idle')
    setImageUri(null)
    setImageBase64(null)
    setError(null)
    resetResult()
    scanTriggeredRef.current = false
    setAdState('idle')
    setAdUnavailable(false)
    adControllerRef.current?.dispose()
    adControllerRef.current = null
  }

  const showImagePickerOptions = () => {
    const cameraLabel = t('scanner.upload.camera', '写真を撮る')
    const libraryLabel = t('scanner.upload.library', 'ライブラリから選ぶ')
    if (Platform.OS === 'ios') {
      ActionSheetIOS.showActionSheetWithOptions(
        {
          options: [t('common.cancel'), cameraLabel, libraryLabel],
          cancelButtonIndex: 0,
        },
        (buttonIndex) => {
          if (buttonIndex === 1) pickImage(true)
          else if (buttonIndex === 2) pickImage(false)
        },
      )
    } else {
      Alert.alert(t('uploader.preview', '画像を選択'), '', [
        { text: cameraLabel, onPress: () => pickImage(true) },
        { text: libraryLabel, onPress: () => pickImage(false) },
        { text: t('common.cancel'), style: 'cancel' },
      ])
    }
  }

  // canScan の判定
  const canScan = (() => {
    if (isGuest) {
      return guestTokens !== null && guestTokens > 0
    }
    if (userStatus) {
      if (userStatus.tokenBalance === null) return false
      return userStatus.tokenBalance > 0
    }
    return false
  })()

  // 表示用のトークン残高
  const displayTokens = (() => {
    if (isGuest) return guestTokens
    if (userStatus?.tokenBalance !== undefined) return userStatus.tokenBalance
    return null
  })()

  // Step 2: 解析中
  if (step === 'scanning') {
    return (
      <SafeAreaView style={styles.container} edges={['bottom']}>
        <View style={styles.scanningContainer}>
          <ActivityIndicator size="large" color="#2563EB" />
          <Text style={styles.scanningText}>{t('scanner.scanning.analyzing')}</Text>
          <Text style={styles.scanningSubtext}>{t('scanner.scanning.aiReading')}</Text>
        </View>
      </SafeAreaView>
    )
  }

  // Step 3: 結果確認
  if (step === 'result' && menu && swimmers.length > 0) {
    return (
      <SafeAreaView style={styles.container} edges={['bottom']}>
        <ScrollView
          style={styles.resultContainer}
          refreshControl={
            <RefreshControl refreshing={refreshing} onRefresh={handleRefresh} />
          }
        >
          <View style={styles.menuInfo}>
            <Text style={styles.menuTitle}>{t('result.menu')}</Text>
            <Text style={styles.menuDescription}>{menu.description}</Text>
            <View style={styles.menuDetails}>
              <Text style={styles.menuDetail}>{t('result.distance')}: {menu.distance}m</Text>
              <Text style={styles.menuDetail}>{t('result.repCount')}: {menu.repCount}{t('result.repHeader', { n: '' }).replace('', '').trim().slice(-1) === '目' ? '本' : ''}</Text>
              <Text style={styles.menuDetail}>{t('result.setCount')}: {menu.setCount}{t('result.setHeader', { n: '' }).replace('', '').trim().slice(-1) === '目' ? 'セット' : ''}</Text>
              {menu.circle && (
                <Text style={styles.menuDetail}>
                  {t('result.circle')}: {menu.circle >= 60
                    ? `${Math.floor(menu.circle / 60)}分${menu.circle % 60 > 0 ? `${menu.circle % 60}秒` : ''}`
                    : `${menu.circle}秒`}
                </Text>
              )}
            </View>
          </View>

          <ResultTable />

          <ExportSheet />

          <TouchableOpacity style={styles.resetButton} onPress={handleReset}>
            <Text style={styles.resetButtonText}>{t('scanner.result.newScan')}</Text>
          </TouchableOpacity>

          {isGuest && (
            <TouchableOpacity
              style={styles.signupPromptButton}
              onPress={() => navigation.navigate('GuestSignup')}
            >
              <Text style={styles.signupPromptText}>
                {t('scanner.result.registerMore')}
              </Text>
            </TouchableOpacity>
          )}

          <View style={{ height: 32 }} />
        </ScrollView>
      </SafeAreaView>
    )
  }

  // Step 1: 画像選択
  return (
    <SafeAreaView style={styles.container} edges={['bottom']}>
      <ScrollView
        style={styles.idleContainer}
        contentContainerStyle={styles.idleContent}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={handleRefresh} />
        }
      >
        {/* 利用状況 */}
        {!statusLoading && (
          <View style={styles.statusBar}>
            {isGuest && guestTokens !== null && (
              <Text style={styles.statusText}>
                {t('scanner.status.guestRemaining')} {guestTokens}{t('scanner.status.guestUnit', '回')}
              </Text>
            )}
            {!isGuest && userStatus && displayTokens !== null && (
              <Text style={styles.statusText}>
                {t('scanner.status.dailyRemaining')} {displayTokens}{t('scanner.status.dailyUnit', '回')}
              </Text>
            )}
          </View>
        )}

        {/* エラー表示 */}
        {error && (
          <View style={styles.errorContainer}>
            <Text style={styles.errorText}>{error}</Text>
          </View>
        )}

        {/* 画像選択エリア */}
        <View style={styles.imagePickerSection}>
          {imageUri ? (
            <TouchableOpacity
              style={styles.previewContainer}
              onPress={showImagePickerOptions}
              activeOpacity={0.8}
            >
              <Image source={{ uri: imageUri }} style={styles.previewImage} resizeMode="contain" />
              <TouchableOpacity
                style={styles.removeImageButton}
                onPress={() => { setImageUri(null); setImageBase64(null) }}
              >
                <Feather name="x" size={16} color="#ffffff" />
              </TouchableOpacity>
              <View style={styles.changeImageHint}>
                <Feather name="refresh-cw" size={14} color="#ffffff" />
                <Text style={styles.changeImageHintText}>{t('uploader.change')}</Text>
              </View>
            </TouchableOpacity>
          ) : (
            <TouchableOpacity
              style={styles.placeholderContainer}
              onPress={showImagePickerOptions}
              activeOpacity={0.7}
            >
              <Feather name="camera" size={48} color="#9CA3AF" />
              <Text style={styles.placeholderText}>{t('uploader.dragDrop', 'タップして画像を選択')}</Text>
              <Text style={styles.placeholderSubtext}>{t('uploader.format')}</Text>
            </TouchableOpacity>
          )}
        </View>

        {/* 解析ボタン */}
        <TouchableOpacity
          style={[
            styles.scanButton,
            (!imageBase64 || !canScan) && styles.scanButtonDisabled,
          ]}
          onPress={startScan}
          disabled={!imageBase64 || !canScan}
        >
          <Text style={[
            styles.scanButtonText,
            (!imageBase64 || !canScan) && styles.scanButtonTextDisabled,
          ]}>
            {t('scanner.upload.scan')}
          </Text>
        </TouchableOpacity>

        {/* 記録表テンプレートボタン */}
        <Text style={styles.templateLabel}>{t('scanner.upload.printTemplate')}</Text>
        <View style={styles.templateButtonRow}>
          <TouchableOpacity
            style={styles.templateButton}
            onPress={shareTimesheetPdf}
            activeOpacity={0.7}
          >
            <Feather name="file-text" size={18} color="#2563EB" />
            <Text style={styles.templateButtonText}>PDF</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.templateButton}
            onPress={() => setTemplatePreviewVisible(true)}
            activeOpacity={0.7}
          >
            <Feather name="image" size={18} color="#2563EB" />
            <Text style={styles.templateButtonText}>{t('export.image', '画像')}</Text>
          </TouchableOpacity>
        </View>

        {/* トークン切れの案内 */}
        {!canScan && (
          <View style={styles.limitWarning}>
            {isGuest ? (
              <>
                <Text style={styles.limitWarningText}>
                  {t('scanner.errors.guestTokenExhausted')}
                </Text>
                <TouchableOpacity
                  style={styles.signupButton}
                  onPress={() => navigation.navigate('GuestSignup')}
                >
                  <Text style={styles.signupButtonText}>{t('scanner.result.registerMore')}</Text>
                </TouchableOpacity>
              </>
            ) : (
              <Text style={styles.limitWarningText}>
                {t('scanner.errors.dailyLimitExceeded')}
              </Text>
            )}
          </View>
        )}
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
              <TouchableOpacity activeOpacity={1} onPress={(e) => e.stopPropagation()}>
                <Image
                  source={require('../assets/timesheet-template.png')}
                  style={styles.modalImage}
                  resizeMode="contain"
                />
              </TouchableOpacity>
            </View>
            <View style={styles.modalFooter}>
              <TouchableOpacity
                style={styles.modalShareButton}
                onPress={shareTimesheetImage}
              >
                <Feather name="download" size={22} color="#ffffff" />
                <Text style={styles.modalShareText}>{t('scanner.upload.save', '保存')}</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.modalCloseButton}
                onPress={() => setTemplatePreviewVisible(false)}
              >
                <Feather name="x" size={22} color="#ffffff" />
                <Text style={styles.modalCloseText}>{t('common.close')}</Text>
              </TouchableOpacity>
            </View>
          </SafeAreaView>
        </TouchableOpacity>
      </Modal>
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#F9FAFB',
  },
  // Step 1: Idle
  idleContainer: {
    flex: 1,
  },
  idleContent: {
    padding: 16,
  },
  statusBar: {
    backgroundColor: '#EFF6FF',
    borderRadius: 8,
    padding: 12,
    marginBottom: 16,
  },
  statusText: {
    fontSize: 14,
    color: '#1E40AF',
    textAlign: 'center',
    fontWeight: '500',
  },
  errorContainer: {
    backgroundColor: '#FEF2F2',
    borderRadius: 8,
    padding: 12,
    marginBottom: 16,
  },
  errorText: {
    color: '#DC2626',
    fontSize: 14,
    textAlign: 'center',
  },
  imagePickerSection: {
    marginBottom: 16,
  },
  previewContainer: {
    position: 'relative',
    backgroundColor: '#F3F4F6',
    borderRadius: 12,
    overflow: 'hidden',
    marginBottom: 12,
  },
  previewImage: {
    width: '100%',
    height: 240,
  },
  removeImageButton: {
    position: 'absolute',
    top: 8,
    right: 8,
    backgroundColor: 'rgba(0,0,0,0.5)',
    borderRadius: 14,
    width: 28,
    height: 28,
    justifyContent: 'center',
    alignItems: 'center',
  },
  placeholderContainer: {
    backgroundColor: '#F3F4F6',
    borderRadius: 12,
    borderWidth: 2,
    borderColor: '#D1D5DB',
    borderStyle: 'dashed',
    paddingVertical: 48,
    paddingHorizontal: 24,
    alignItems: 'center',
    gap: 8,
  },
  placeholderText: {
    fontSize: 16,
    color: '#374151',
    fontWeight: '600',
    marginTop: 8,
  },
  placeholderSubtext: {
    fontSize: 13,
    color: '#9CA3AF',
  },
  changeImageHint: {
    position: 'absolute',
    bottom: 8,
    right: 8,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(0,0,0,0.5)',
    borderRadius: 12,
    paddingHorizontal: 10,
    paddingVertical: 4,
    gap: 4,
  },
  changeImageHintText: {
    color: '#ffffff',
    fontSize: 12,
    fontWeight: '500',
  },
  scanButton: {
    backgroundColor: '#2563EB',
    height: 52,
    borderRadius: 12,
    justifyContent: 'center',
    alignItems: 'center',
  },
  scanButtonDisabled: {
    backgroundColor: '#D1D5DB',
  },
  scanButtonText: {
    color: '#ffffff',
    fontSize: 17,
    fontWeight: 'bold',
  },
  scanButtonTextDisabled: {
    color: '#9CA3AF',
  },
  templateLabel: {
    fontSize: 13,
    color: '#6B7280',
    fontWeight: '500',
    marginTop: 16,
    marginBottom: 4,
  },
  templateButtonRow: {
    flexDirection: 'row',
    gap: 10,
  },
  templateButton: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    height: 44,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#D1D5DB',
    backgroundColor: '#ffffff',
    gap: 6,
  },
  templateButtonText: {
    color: '#2563EB',
    fontSize: 13,
    fontWeight: '600',
  },
  limitWarning: {
    marginTop: 16,
    backgroundColor: '#FEF3C7',
    borderRadius: 8,
    padding: 12,
    alignItems: 'center',
  },
  limitWarningText: {
    color: '#92400E',
    fontSize: 13,
    textAlign: 'center',
    lineHeight: 20,
  },
  signupButton: {
    marginTop: 8,
    backgroundColor: '#2563EB',
    borderRadius: 8,
    paddingVertical: 10,
    paddingHorizontal: 20,
  },
  signupButtonText: {
    color: '#ffffff',
    fontSize: 14,
    fontWeight: '600',
  },
  signupPromptButton: {
    marginTop: 12,
    backgroundColor: '#EFF6FF',
    borderRadius: 8,
    paddingVertical: 12,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#BFDBFE',
  },
  signupPromptText: {
    color: '#2563EB',
    fontSize: 14,
    fontWeight: '600',
  },
  // Step 2: Scanning
  scanningContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  scanningText: {
    marginTop: 16,
    fontSize: 18,
    fontWeight: '600',
    color: '#374151',
  },
  scanningSubtext: {
    marginTop: 8,
    fontSize: 14,
    color: '#6B7280',
  },
  // Step 3: Result
  resultContainer: {
    flex: 1,
    padding: 16,
  },
  menuInfo: {
    backgroundColor: '#EFF6FF',
    borderRadius: 12,
    padding: 16,
    marginBottom: 16,
  },
  menuTitle: {
    fontSize: 16,
    fontWeight: 'bold',
    color: '#1E3A8A',
    marginBottom: 4,
  },
  menuDescription: {
    fontSize: 14,
    color: '#374151',
    marginBottom: 8,
  },
  menuDetails: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  menuDetail: {
    fontSize: 13,
    color: '#6B7280',
    backgroundColor: '#DBEAFE',
    borderRadius: 4,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  resetButton: {
    backgroundColor: '#F3F4F6',
    height: 48,
    borderRadius: 12,
    justifyContent: 'center',
    alignItems: 'center',
    marginTop: 16,
    borderWidth: 1,
    borderColor: '#D1D5DB',
  },
  resetButtonText: {
    color: '#374151',
    fontSize: 15,
    fontWeight: '600',
  },
  // Modal
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.8)',
  },
  modalContent: {
    flex: 1,
  },
  modalImageContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 16,
  },
  modalImage: {
    width: Dimensions.get('window').width - 32,
    height: Dimensions.get('window').height * 0.7,
  },
  modalFooter: {
    flexDirection: 'row',
    justifyContent: 'center',
    gap: 32,
    paddingBottom: 24,
    paddingTop: 12,
  },
  modalShareButton: {
    alignItems: 'center',
    gap: 4,
  },
  modalShareText: {
    color: '#ffffff',
    fontSize: 12,
    fontWeight: '500',
  },
  modalCloseButton: {
    alignItems: 'center',
    gap: 4,
  },
  modalCloseText: {
    color: '#ffffff',
    fontSize: 12,
    fontWeight: '500',
  },
})
