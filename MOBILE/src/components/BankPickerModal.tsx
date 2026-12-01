import React, { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Modal,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { BankItem, bankService } from '../services/bankService';

interface BankPickerModalProps {
  visible: boolean;
  selectedBin?: string;
  onClose: () => void;
  onSelect: (bank: BankItem) => void;
}

export const BankPickerModal: React.FC<BankPickerModalProps> = ({
  visible,
  selectedBin,
  onClose,
  onSelect,
}) => {
  const [banks, setBanks] = useState<BankItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [keyword, setKeyword] = useState('');

  useEffect(() => {
    if (!visible) return;
    setKeyword('');
    let active = true;
    setLoading(true);
    bankService
      .getBanks()
      .then((list) => {
        if (active) setBanks(list);
      })
      .catch(() => {
        // Bỏ qua nếu lỗi mạng
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [visible]);

  const filtered = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    if (!q) return banks;
    return banks.filter(
      (b) =>
        b.shortName.toLowerCase().includes(q) ||
        b.code.toLowerCase().includes(q) ||
        b.name.toLowerCase().includes(q) ||
        b.bin.includes(q)
    );
  }, [banks, keyword]);

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <View style={styles.overlay}>
        <View style={styles.sheet}>
          <View style={styles.header}>
            <Text style={styles.title}>Chọn ngân hàng nhận tiền</Text>
            <TouchableOpacity onPress={onClose} style={styles.closeBtn}>
              <Ionicons name="close-circle" size={24} color="#94A3B8" />
            </TouchableOpacity>
          </View>

          <View style={styles.searchWrap}>
            <Ionicons name="search" size={18} color="#94A3B8" />
            <TextInput
              style={styles.searchInput}
              placeholder="Tìm tên ngân hàng, mã (VD: VCB, MBBank, Techcombank)..."
              value={keyword}
              onChangeText={setKeyword}
              autoCorrect={false}
            />
            {keyword.length > 0 && (
              <TouchableOpacity onPress={() => setKeyword('')}>
                <Ionicons name="close-circle" size={18} color="#CBD5E1" />
              </TouchableOpacity>
            )}
          </View>

          {loading ? (
            <View style={styles.center}>
              <ActivityIndicator size="large" color="#6027D2" />
              <Text style={styles.hint}>Đang tải danh sách ngân hàng...</Text>
            </View>
          ) : (
            <FlatList
              data={filtered}
              keyExtractor={(item) => item.bin}
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={styles.listContent}
              ListEmptyComponent={
                <View style={styles.center}>
                  <Text style={styles.hint}>Không tìm thấy ngân hàng phù hợp.</Text>
                </View>
              }
              renderItem={({ item }) => {
                const isSelected = selectedBin === item.bin;
                return (
                  <TouchableOpacity
                    style={[styles.row, isSelected && styles.rowSelected]}
                    activeOpacity={0.75}
                    onPress={() => {
                      onSelect(item);
                      onClose();
                    }}
                  >
                    <View style={styles.rowText}>
                      <Text style={[styles.shortName, isSelected && styles.shortNameSelected]}>
                        {item.shortName}{' '}
                        <Text style={styles.codeText}>({item.code} · {item.bin})</Text>
                      </Text>
                      <Text style={styles.fullName} numberOfLines={1}>
                        {item.name}
                      </Text>
                    </View>
                    {isSelected && <Ionicons name="checkmark-circle" size={20} color="#6027D2" />}
                  </TouchableOpacity>
                );
              }}
            />
          )}
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.5)',
    justifyContent: 'flex-end',
  },
  sheet: {
    backgroundColor: '#FFFFFF',
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    maxHeight: '82%',
    minHeight: '55%',
    paddingBottom: 16,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderBottomColor: '#F1F5F9',
  },
  title: {
    fontSize: 16,
    fontWeight: '700',
    color: '#1E1B2E',
  },
  closeBtn: {
    padding: 2,
  },
  searchWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginHorizontal: 16,
    marginVertical: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  searchInput: {
    flex: 1,
    fontSize: 13.5,
    color: '#1E293B',
    paddingVertical: 2,
  },
  listContent: {
    paddingHorizontal: 12,
    paddingBottom: 16,
  },
  center: {
    paddingVertical: 40,
    alignItems: 'center',
    justifyContent: 'center',
  },
  hint: {
    marginTop: 8,
    fontSize: 13,
    color: '#64748B',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 11,
    borderRadius: 10,
    borderBottomWidth: 1,
    borderBottomColor: '#F1F5F9',
  },
  rowSelected: {
    backgroundColor: '#F5F3FF',
  },
  rowText: {
    flex: 1,
    minWidth: 0,
  },
  shortName: {
    fontSize: 14,
    fontWeight: '700',
    color: '#1E1B2E',
  },
  shortNameSelected: {
    color: '#6027D2',
  },
  codeText: {
    fontSize: 11.5,
    fontWeight: '500',
    color: '#64748B',
  },
  fullName: {
    fontSize: 11.5,
    color: '#64748B',
    marginTop: 2,
  },
});

