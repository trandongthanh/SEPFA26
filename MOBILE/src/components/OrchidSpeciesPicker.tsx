import React, { useEffect, useRef, useState } from 'react';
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
import { OrchidSpecies, orchidSpeciesService } from '../services/orchidSpeciesService';

interface Props {
  value: string;
  onChange: (speciesName: string) => void;
}

/**
 * Ô "Loại lan" khi đặt đơn: bấm mở bảng chọn có ô tìm (GET /orchid-species).
 * Đơn vẫn gửi speciesName dạng chữ: tên Việt của dòng đã chọn, hoặc chữ khách tự gõ khi chọn "Khác".
 */
export const OrchidSpeciesPicker: React.FC<Props> = ({ value, onChange }) => {
  const [open, setOpen] = useState(false);
  const [custom, setCustom] = useState(false);
  const [query, setQuery] = useState('');
  const [rows, setRows] = useState<OrchidSpecies[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const requestSeq = useRef(0);

  useEffect(() => {
    if (!open) return;
    const seq = ++requestSeq.current;
    setLoading(true);
    setError(false);
    // Đợi khách ngừng gõ một chút rồi mới gọi, đỡ tốn hạn mức throttle của BE.
    const timer = setTimeout(async () => {
      try {
        const data = await orchidSpeciesService.list(query);
        if (seq === requestSeq.current) setRows(data);
      } catch {
        if (seq === requestSeq.current) setError(true);
      } finally {
        if (seq === requestSeq.current) setLoading(false);
      }
    }, query ? 300 : 0);
    return () => clearTimeout(timer);
  }, [query, open, reloadKey]);

  const openSheet = () => {
    setQuery('');
    setOpen(true);
  };

  const pick = (name: string) => {
    onChange(name);
    setOpen(false);
  };

  const chooseCustom = () => {
    setOpen(false);
    setCustom(true);
    onChange('');
  };

  if (custom) {
    return (
      <View>
        <TextInput
          style={styles.input}
          placeholder="Nhập tên loại lan"
          placeholderTextColor="#A0AEC0"
          value={value}
          onChangeText={onChange}
          maxLength={150}
          autoFocus
        />
        <TouchableOpacity
          onPress={() => {
            setCustom(false);
            onChange('');
            openSheet();
          }}
          hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
        >
          <Text style={styles.link}>Chọn từ danh sách</Text>
        </TouchableOpacity>
      </View>
    );
  }

  return (
    <>
      <TouchableOpacity style={styles.field} activeOpacity={0.8} onPress={openSheet}>
        <Text style={[styles.fieldText, !value && styles.placeholder]} numberOfLines={1}>
          {value || 'Chọn loại lan'}
        </Text>
        <Ionicons name="chevron-down" size={18} color="#718096" />
      </TouchableOpacity>

      <Modal visible={open} transparent animationType="slide" onRequestClose={() => setOpen(false)}>
        <View style={styles.scrim}>
          <TouchableOpacity style={styles.scrimTap} activeOpacity={1} onPress={() => setOpen(false)} />
          <View style={styles.sheet}>
            <View style={styles.sheetHeader}>
              <Text style={styles.sheetTitle}>Chọn loại lan</Text>
              <TouchableOpacity onPress={() => setOpen(false)} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
                <Ionicons name="close" size={22} color="#4A5568" />
              </TouchableOpacity>
            </View>

            <View style={styles.search}>
              <Ionicons name="search-outline" size={18} color="#A0AEC0" />
              <TextInput
                style={styles.searchInput}
                placeholder="Tìm tên lan"
                placeholderTextColor="#A0AEC0"
                value={query}
                onChangeText={setQuery}
                maxLength={100}
                autoCorrect={false}
                autoFocus
              />
              {loading ? <ActivityIndicator size="small" color="#6027D2" /> : null}
            </View>

            <FlatList
              data={error ? [] : rows}
              keyExtractor={(item) => item.id}
              keyboardShouldPersistTaps="handled"
              renderItem={({ item }) => {
                const selected = item.vietnameseName === value;
                return (
                  <TouchableOpacity
                    style={[styles.row, selected && styles.rowSelected]}
                    onPress={() => pick(item.vietnameseName)}
                  >
                    <View style={styles.rowText}>
                      <View style={styles.nameLine}>
                        <Text style={styles.name} numberOfLines={1}>
                          {item.vietnameseName}
                        </Text>
                        {item.kind === 'HYBRID_GROUP' ? (
                          <View style={styles.chip}>
                            <Text style={styles.chipText}>Lai</Text>
                          </View>
                        ) : null}
                      </View>
                      <Text style={styles.sub} numberOfLines={1}>
                        {item.otherNames ? `${item.otherNames} · ` : ''}
                        <Text style={styles.scientific}>{item.scientificName}</Text>
                      </Text>
                    </View>
                    {selected ? <Ionicons name="checkmark-circle" size={20} color="#6027D2" /> : null}
                  </TouchableOpacity>
                );
              }}
              ListEmptyComponent={
                error ? (
                  <View style={styles.empty}>
                    <Text style={styles.sub}>Không tải được danh sách loại lan</Text>
                    <TouchableOpacity onPress={() => setReloadKey((k) => k + 1)}>
                      <Text style={styles.link}>Thử lại</Text>
                    </TouchableOpacity>
                  </View>
                ) : !loading ? (
                  <View style={styles.empty}>
                    <Text style={styles.sub}>Không thấy loại lan này</Text>
                  </View>
                ) : null
              }
              ListFooterComponent={
                <TouchableOpacity style={styles.row} onPress={chooseCustom}>
                  <View style={styles.rowText}>
                    <Text style={styles.name}>Khác, tự nhập tên</Text>
                    <Text style={styles.sub}>Loại lan không có trong danh sách</Text>
                  </View>
                  <Ionicons name="create-outline" size={18} color="#718096" />
                </TouchableOpacity>
              }
            />
          </View>
        </View>
      </Modal>
    </>
  );
};

const styles = StyleSheet.create({
  // Ô chọn trùng kiểu textInput của CreateOrderScreen
  field: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#CBD5E0',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  fieldText: {
    flex: 1,
    fontSize: 14,
    color: '#2D3748',
    marginRight: 6,
  },
  placeholder: {
    color: '#A0AEC0',
  },
  input: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#CBD5E0',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    fontSize: 14,
    color: '#2D3748',
  },
  link: {
    color: '#6027D2',
    fontSize: 12,
    fontWeight: '600',
    marginTop: 6,
  },
  scrim: {
    flex: 1,
    backgroundColor: 'rgba(26,32,44,0.45)',
    justifyContent: 'flex-end',
  },
  scrimTap: {
    flex: 1,
  },
  sheet: {
    backgroundColor: '#FFFFFF',
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    height: '78%',
    paddingHorizontal: 16,
    paddingTop: 14,
    paddingBottom: 8,
  },
  sheetHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 10,
  },
  sheetTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: '#1A202C',
  },
  search: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderWidth: 1,
    borderColor: '#6027D2',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    marginBottom: 6,
  },
  searchInput: {
    flex: 1,
    fontSize: 14,
    color: '#2D3748',
    padding: 0,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: '#EDF2F7',
  },
  rowSelected: {
    backgroundColor: '#F3E8FF',
    marginHorizontal: -16,
    paddingHorizontal: 16,
  },
  rowText: {
    flex: 1,
    minWidth: 0,
  },
  nameLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  name: {
    flexShrink: 1,
    fontSize: 14,
    fontWeight: '600',
    color: '#1A202C',
  },
  sub: {
    fontSize: 12,
    color: '#718096',
    marginTop: 2,
  },
  scientific: {
    fontStyle: 'italic',
  },
  chip: {
    backgroundColor: '#F3E8FF',
    borderRadius: 999,
    paddingHorizontal: 7,
    paddingVertical: 1,
  },
  chipText: {
    fontSize: 10.5,
    fontWeight: '700',
    color: '#6027D2',
  },
  empty: {
    alignItems: 'center',
    paddingVertical: 20,
  },
});
