import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import {
  legalDocumentService,
  type LegalDocumentType,
  type LegalDocumentView,
} from '../services/legalDocumentService';

interface LegalDocumentScreenProps {
  navigation: any;
  route: {
    params: {
      type: LegalDocumentType;
    };
  };
}

export const LegalDocumentScreen: React.FC<LegalDocumentScreenProps> = ({
  navigation,
  route,
}) => {
  const docType: LegalDocumentType = route.params?.type || 'TERMS';
  const [doc, setDoc] = useState<LegalDocumentView | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadDocument = useCallback(
    async (isRefresh = false) => {
      if (isRefresh) setRefreshing(true);
      else setLoading(true);
      setErrorMsg(null);
      try {
        const res = await legalDocumentService.getPublicDocument(docType);
        setDoc(res);
      } catch (err: any) {
        const msg =
          err?.response?.data?.message ||
          err?.message ||
          'Không thể tải nội dung văn bản lúc này.';
        setErrorMsg(Array.isArray(msg) ? msg.join('\n') : msg);
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [docType],
  );

  useEffect(() => {
    loadDocument();
  }, [loadDocument]);

  const fallbackTitle =
    docType === 'TERMS' ? 'Điều khoản dịch vụ' : 'Chính sách bảo mật';

  const formattedUpdatedAt = doc?.updatedAt
    ? new Date(doc.updatedAt).toLocaleDateString('vi-VN', {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
      })
    : null;

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      {/* Header */}
      <View style={styles.header}>
        <TouchableOpacity
          style={styles.backBtn}
          onPress={() => navigation.goBack()}
          activeOpacity={0.75}
        >
          <Ionicons name="arrow-back" size={22} color="#1E1B2E" />
        </TouchableOpacity>
        <Text style={styles.headerTitle} numberOfLines={1}>
          {doc?.title || fallbackTitle}
        </Text>
        <View style={{ width: 38 }} />
      </View>

      {loading ? (
        <View style={styles.centerBox}>
          <ActivityIndicator size="large" color="#6027D2" />
          <Text style={styles.loadingText}>Đang tải nội dung...</Text>
        </View>
      ) : errorMsg ? (
        <View style={styles.centerBox}>
          <Ionicons name="alert-circle-outline" size={48} color="#E53E3E" />
          <Text style={styles.errorText}>{errorMsg}</Text>
          <TouchableOpacity
            style={styles.retryBtn}
            onPress={() => loadDocument()}
          >
            <Text style={styles.retryText}>Thử lại</Text>
          </TouchableOpacity>
        </View>
      ) : (
        <ScrollView
          contentContainerStyle={styles.scrollContent}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => loadDocument(true)}
              colors={['#6027D2']}
            />
          }
        >
          {formattedUpdatedAt && (
            <View style={styles.updatedBadge}>
              <Ionicons name="time-outline" size={14} color="#6027D2" />
              <Text style={styles.updatedText}>
                Cập nhật lần cuối: {formattedUpdatedAt}
              </Text>
            </View>
          )}

          {doc?.intro ? (
            <View style={styles.introCard}>
              <Text style={styles.introText}>{doc.intro}</Text>
            </View>
          ) : null}

          {[...(doc?.sections || [])]
            .sort((a, b) => a.sortOrder - b.sortOrder)
            .map((sec) => {
              const boxStyle =
                sec.highlightVariant === 'WARNING'
                  ? styles.warningBox
                  : sec.highlightVariant === 'INFO'
                  ? styles.infoBox
                  : styles.normalBox;

              return (
                <View key={sec.id} style={styles.sectionCard}>
                  <Text style={styles.sectionTitle}>{sec.title}</Text>
                  <View style={boxStyle}>
                    <Text
                      style={[
                        styles.sectionContent,
                        sec.highlightVariant === 'WARNING' && { color: '#78350F' },
                      ]}
                    >
                      {sec.content}
                    </Text>
                  </View>
                </View>
              );
            })}
        </ScrollView>
      )}
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#F6F4FC',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 12,
    backgroundColor: '#FFFFFF',
    borderBottomWidth: 1,
    borderBottomColor: '#ECE7FA',
  },
  backBtn: {
    width: 38,
    height: 38,
    borderRadius: 12,
    backgroundColor: '#F6F4FC',
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitle: {
    flex: 1,
    textAlign: 'center',
    fontSize: 16,
    fontWeight: '700',
    color: '#1E1B2E',
    marginHorizontal: 8,
  },
  centerBox: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
    gap: 12,
  },
  loadingText: {
    fontSize: 13,
    color: '#6E6A8A',
  },
  errorText: {
    fontSize: 13,
    color: '#4A5568',
    textAlign: 'center',
    lineHeight: 20,
  },
  retryBtn: {
    paddingHorizontal: 20,
    paddingVertical: 10,
    borderRadius: 10,
    backgroundColor: '#6027D2',
  },
  retryText: {
    color: '#FFFFFF',
    fontWeight: '700',
    fontSize: 13,
  },
  scrollContent: {
    padding: 16,
    paddingBottom: 32,
    gap: 12,
  },
  updatedBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: '#EFE9FE',
  },
  updatedText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#6027D2',
  },
  introCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    padding: 14,
    borderWidth: 1,
    borderColor: '#ECE7FA',
  },
  introText: {
    fontSize: 13,
    color: '#4A4660',
    lineHeight: 20,
  },
  sectionCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    padding: 14,
    borderWidth: 1,
    borderColor: '#ECE7FA',
    gap: 8,
  },
  sectionTitle: {
    fontSize: 14,
    fontWeight: '700',
    color: '#1E1B2E',
    lineHeight: 20,
  },
  normalBox: {},
  infoBox: {
    backgroundColor: '#F6F4FC',
    borderRadius: 10,
    padding: 10,
    borderWidth: 1,
    borderColor: '#ECE7FA',
  },
  warningBox: {
    backgroundColor: '#FFFBEB',
    borderRadius: 10,
    padding: 10,
    borderWidth: 1,
    borderColor: '#FDE68A',
  },
  sectionContent: {
    fontSize: 13,
    color: '#4A4660',
    lineHeight: 20,
  },
});

