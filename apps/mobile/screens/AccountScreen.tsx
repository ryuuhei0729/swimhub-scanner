import React, { useState, useCallback } from 'react'
import {
  View,
  Text,
  Pressable,
  ActivityIndicator,
  Alert,
  StyleSheet,
} from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import Constants from 'expo-constants'
import { useTranslation } from 'react-i18next'
import { useAuth } from '@/contexts/AuthProvider'
import { deleteAccount, ApiError } from '@/lib/api-client'

export const AccountScreen: React.FC = () => {
  const { t } = useTranslation()
  const { user, signOut } = useAuth()
  const [loading] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [isLoggingOut, setIsLoggingOut] = useState(false)

  const executeLogout = useCallback(async () => {
    setIsLoggingOut(true)
    try {
      const { error } = await signOut()
      if (error) {
        console.error('ログアウトエラー:', error)
        Alert.alert(t('auth.errors.generic'), t('auth.errors.loginFailedRetry'))
      }
    } catch (err) {
      console.error('ログアウト処理エラー:', err)
      Alert.alert(t('auth.errors.generic'), t('auth.errors.loginFailedRetry'))
    } finally {
      setIsLoggingOut(false)
    }
  }, [signOut, t])

  const handleSignOut = useCallback(() => {
    Alert.alert(
      t('auth.logout'),
      t('auth.logout') + '?',
      [
        { text: t('common.cancel'), style: 'cancel' },
        { text: t('auth.logout'), style: 'destructive', onPress: executeLogout },
      ],
    )
  }, [executeLogout, t])

  const handleDeleteAccount = () => {
    Alert.alert(
      t('auth.deleteAccount'),
      t('auth.deleteAccountConfirm'),
      [
        { text: t('common.cancel'), style: 'cancel' },
        {
          text: t('common.delete'),
          style: 'destructive',
          onPress: async () => {
            setDeleting(true)
            try {
              await deleteAccount()
              await signOut()
            } catch (err) {
              const message = err instanceof ApiError
                ? err.message
                : t('auth.deleteAccountFailed')
              Alert.alert(t('auth.errors.generic'), message)
            } finally {
              setDeleting(false)
            }
          },
        },
      ],
    )
  }

  const appVersion = Constants.expoConfig?.version || '1.0.0'

  return (
    <SafeAreaView style={styles.container} edges={['bottom']}>
      <View style={styles.content}>
        {/* ユーザー情報 */}
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>{t('auth.email')}</Text>
          <View style={styles.infoCard}>
            <View style={styles.infoRow}>
              <Text style={styles.infoLabel}>{t('auth.email')}</Text>
              <Text style={styles.infoValue}>{user?.email || '—'}</Text>
            </View>
            {loading && (
              <ActivityIndicator style={{ marginTop: 12 }} color="#2563EB" />
            )}
          </View>
        </View>

        {/* ログアウト */}
        <View style={styles.section}>
          <Pressable
            style={[styles.signOutButton, isLoggingOut && styles.signOutButtonDisabled]}
            onPress={handleSignOut}
            disabled={isLoggingOut}
            accessibilityRole="button"
            accessibilityLabel={t('auth.logout')}
            accessibilityHint={t('auth.logout')}
          >
            <Text style={styles.signOutButtonText}>
              {isLoggingOut ? t('common.processing') : t('auth.logout')}
            </Text>
          </Pressable>
        </View>

        {/* アカウント削除 */}
        <View style={styles.section}>
          <Pressable
            style={styles.deleteButton}
            onPress={handleDeleteAccount}
            disabled={deleting}
          >
            {deleting ? (
              <ActivityIndicator color="#DC2626" />
            ) : (
              <Text style={styles.deleteButtonText}>{t('auth.deleteAccount')}</Text>
            )}
          </Pressable>
          <Text style={styles.deleteWarning}>
            {t('auth.deleteAccountConfirm').split('\n')[0]}
          </Text>
        </View>

        {/* アプリ情報 */}
        <View style={styles.footer}>
          <Text style={styles.footerText}>{t('common.appName')} v{appVersion}</Text>
        </View>
      </View>
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#F9FAFB',
  },
  content: {
    flex: 1,
    padding: 16,
  },
  section: {
    marginBottom: 24,
  },
  sectionTitle: {
    fontSize: 14,
    fontWeight: '600',
    color: '#6B7280',
    marginBottom: 8,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  infoCard: {
    backgroundColor: '#ffffff',
    borderRadius: 12,
    padding: 16,
    borderWidth: 1,
    borderColor: '#E5E7EB',
  },
  infoRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 4,
  },
  infoLabel: {
    fontSize: 15,
    color: '#6B7280',
  },
  infoValue: {
    fontSize: 15,
    color: '#374151',
    fontWeight: '500',
  },
  signOutButton: {
    paddingVertical: 12,
    paddingHorizontal: 16,
    borderRadius: 8,
    backgroundColor: '#DC2626',
    alignItems: 'center',
  },
  signOutButtonDisabled: {
    backgroundColor: '#F87171',
    opacity: 0.6,
  },
  signOutButtonText: {
    fontSize: 16,
    fontWeight: '600',
    color: '#FFFFFF',
  },
  deleteButton: {
    backgroundColor: '#ffffff',
    borderRadius: 12,
    padding: 14,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#DC2626',
  },
  deleteButtonText: {
    color: '#DC2626',
    fontSize: 15,
    fontWeight: '600',
  },
  deleteWarning: {
    fontSize: 12,
    color: '#9CA3AF',
    textAlign: 'center',
    marginTop: 8,
  },
  footer: {
    alignItems: 'center',
    marginTop: 'auto',
    paddingBottom: 16,
  },
  footerText: {
    fontSize: 12,
    color: '#9CA3AF',
  },
})
