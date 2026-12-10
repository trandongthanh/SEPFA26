import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Keyboard,
  Modal,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { WebView } from 'react-native-webview';
import { Ionicons } from '@expo/vector-icons';
import { GOONG_CONFIG, GoongPrediction, goongService } from '../config/goong';

interface LocationPickerModalProps {
  visible: boolean;
  initialLat?: number | null;
  initialLng?: number | null;
  initialAddress?: string;
  /** Mở modal là đặt con trỏ vào ô tìm kiếm (khách chạm vào ô địa chỉ để tìm). */
  autoFocusSearch?: boolean;
  onClose: () => void;
  onSelectLocation: (data: { address: string; lat: number; lng: number }) => void;
}

// Chỉ để MỞ bản đồ khi chưa có vị trí — KHÔNG đặt ghim ở đây (trước đây ghim nằm sẵn ở TP.HCM
// và bấm Xác nhận là lưu luôn toạ độ giả đó).
const FALLBACK_CENTER_LAT = 10.7769; // TP.HCM
const FALLBACK_CENTER_LNG = 106.7009;

const isValidCoord = (v?: number | null): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v !== 0;

export const LocationPickerModal: React.FC<LocationPickerModalProps> = ({
  visible,
  initialLat,
  initialLng,
  initialAddress = '',
  autoFocusSearch = false,
  onClose,
  onSelectLocation,
}) => {
  const webViewRef = useRef<WebView>(null);
  // Chữ do CHƯƠNG TRÌNH điền vào ô tìm (mở modal, chọn gợi ý, kéo/chạm ghim) — không phải khách gõ,
  // nên không tìm gợi ý lại (trước đây chọn xong / kéo ghim xong là danh sách gợi ý tự bật lên lần nữa).
  const programmaticQueryRef = useRef<string | null>(null);
  // Mã của lần tìm / lần đổi toạ độ → địa chỉ mới nhất: kết quả về muộn của lần cũ thì bỏ
  // (gõ nhanh hoặc chạm liên tục, trước đây kết quả cũ có thể đè kết quả mới).
  const searchReqRef = useRef(0);
  const geocodeReqRef = useRef(0);
  const searchInputRef = useRef<TextInput>(null);

  // Mở từ ô địa chỉ → đặt con trỏ vào ô tìm kiếm. Chờ modal mở xong mới focus: autoFocus lúc vừa gắn
  // hay bị Modal giành mất focus (gặp cả trên Android lẫn web).
  useEffect(() => {
    if (!visible || !autoFocusSearch) return;
    const timer = setTimeout(() => searchInputRef.current?.focus(), 350);
    return () => clearTimeout(timer);
  }, [visible, autoFocusSearch]);

  const setQueryProgrammatically = (text: string) => {
    programmaticQueryRef.current = text;
    setSearchQuery(text);
  };

  const [searchQuery, setSearchQuery] = useState<string>('');
  const [predictions, setPredictions] = useState<GoongPrediction[]>([]);
  const [searching, setSearching] = useState<boolean>(false);

  const hasInitialPin = isValidCoord(initialLat) && isValidCoord(initialLng);
  // null = chưa ghim (chưa có vị trí thật) → không hiện ghim, chưa cho xác nhận.
  const [lat, setLat] = useState<number | null>(hasInitialPin ? (initialLat as number) : null);
  const [lng, setLng] = useState<number | null>(hasInitialPin ? (initialLng as number) : null);
  const [formattedAddress, setFormattedAddress] = useState<string>(initialAddress);
  const [geocoding, setGeocoding] = useState<boolean>(false);
  const hasPin = lat !== null && lng !== null;

  // Sync initial state on open
  useEffect(() => {
    if (visible) {
      setLat(hasInitialPin ? (initialLat as number) : null);
      setLng(hasInitialPin ? (initialLng as number) : null);
      setFormattedAddress(initialAddress);
      setQueryProgrammatically(initialAddress);
      setPredictions([]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, initialLat, initialLng, initialAddress]);

  // Chưa có toạ độ nhưng đã có địa chỉ (vd. địa chỉ lấy cây trong hồ sơ) → ghim theo địa chỉ đó
  // thay vì một điểm cố định. Không có cả hai thì để trống, khách chạm vào bản đồ để ghim.
  useEffect(() => {
    if (!visible || hasInitialPin || !initialAddress.trim()) return;
    let cancelled = false;
    const reqId = ++geocodeReqRef.current;
    (async () => {
      setGeocoding(true);
      const results = await goongService.searchPlaceAutocomplete(initialAddress.trim());
      const first = results[0];
      const detail = first ? await goongService.getPlaceDetail(first.place_id) : null;
      if (cancelled || reqId !== geocodeReqRef.current) return; // khách đã tự chạm / chọn chỗ khác
      setGeocoding(false);
      if (detail) {
        setLat(detail.location.lat);
        setLng(detail.location.lng);
        webViewRef.current?.injectJavaScript(
          `if (window.updateMapPosition) { window.updateMapPosition(${detail.location.lat}, ${detail.location.lng}); } true;`,
        );
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  // Gợi ý theo thời gian thực khi khách gõ (chờ 0,4 giây sau lần gõ cuối)
  useEffect(() => {
    if (searchQuery === programmaticQueryRef.current) {
      searchReqRef.current += 1;
      setPredictions([]);
      setSearching(false);
      return;
    }
    programmaticQueryRef.current = null;
    if (!searchQuery || searchQuery.trim().length < 2) {
      searchReqRef.current += 1;
      setPredictions([]);
      setSearching(false);
      return;
    }

    const reqId = ++searchReqRef.current;
    const timer = setTimeout(async () => {
      setSearching(true);
      const results = await goongService.searchPlaceAutocomplete(
        searchQuery,
        lat !== null && lng !== null ? { lat, lng } : undefined,
      );
      if (reqId !== searchReqRef.current) return; // đã có lần gõ mới hơn
      setPredictions(results);
      setSearching(false);
    }, 400);

    return () => clearTimeout(timer);
    // lat/lng chỉ dùng để ưu tiên gợi ý gần, không cần tìm lại khi ghim di chuyển.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchQuery]);

  // Handle selecting a prediction item
  const handleSelectPrediction = async (item: GoongPrediction) => {
    Keyboard.dismiss();
    setPredictions([]);
    setQueryProgrammatically(item.description);
    const reqId = ++geocodeReqRef.current;
    setGeocoding(true);

    const detail = await goongService.getPlaceDetail(item.place_id);
    if (reqId !== geocodeReqRef.current) return; // khách đã chọn / chạm chỗ khác
    setGeocoding(false);

    if (detail) {
      const newLat = detail.location.lat;
      const newLng = detail.location.lng;
      const newAddress = detail.address || item.description;

      setLat(newLat);
      setLng(newLng);
      setFormattedAddress(newAddress);

      // Post message to Leaflet map in WebView to update map center & marker
      if (webViewRef.current) {
        const script = `if (window.updateMapPosition) { window.updateMapPosition(${newLat}, ${newLng}); } true;`;
        webViewRef.current.injectJavaScript(script);
      }
    }
  };

  // Tin nhắn từ bản đồ trong WebView: khách kéo ghim (MARKER_DRAGGED) hoặc chạm vào bản đồ (MAP_TAPPED)
  // → lấy toạ độ mới, đổi ra địa chỉ để tự điền.
  const handleWebViewMessage = async (event: any) => {
    try {
      const data = JSON.parse(event.nativeEvent.data);
      if ((data.type === 'MARKER_DRAGGED' || data.type === 'MAP_TAPPED') && data.lat && data.lng) {
        const draggedLat = Number(data.lat);
        const draggedLng = Number(data.lng);

        Keyboard.dismiss();
        setPredictions([]);
        setLat(draggedLat);
        setLng(draggedLng);
        const reqId = ++geocodeReqRef.current;
        setGeocoding(true);

        // Reverse Geocode
        const addressText = await goongService.reverseGeocode(draggedLat, draggedLng);
        if (reqId !== geocodeReqRef.current) return; // khách đã chạm / kéo tiếp chỗ khác
        setGeocoding(false);

        if (addressText) {
          setFormattedAddress(addressText);
          setQueryProgrammatically(addressText);
        }
      }
    } catch (err) {
      console.warn('Error parsing webview message:', err);
    }
  };

  const handleConfirm = () => {
    if (lat === null || lng === null) return;
    onSelectLocation({
      address: formattedAddress || searchQuery || 'Vị trí đã chọn trên bản đồ',
      lat: Number(lat.toFixed(6)),
      lng: Number(lng.toFixed(6)),
    });
    onClose();
  };

  // HTML bản đồ dựng MỘT lần mỗi lần mở modal (theo toạ độ ban đầu). Trước đây HTML chứa lat/lng hiện tại
  // nên mỗi lần chạm/kéo ghim WebView tải lại cả bản đồ. Đổi vị trí sau đó đi qua updateMapPosition.
  const startLat = hasInitialPin ? (initialLat as number) : null;
  const startLng = hasInitialPin ? (initialLng as number) : null;
  const goongMapHtml = useMemo(() => `
    <!DOCTYPE html>
    <html>
      <head>
        <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
        <script src="https://cdn.jsdelivr.net/npm/@goongmaps/goong-js@1.0.9/dist/goong-js.js"></script>
        <link href="https://cdn.jsdelivr.net/npm/@goongmaps/goong-js@1.0.9/dist/goong-js.css" rel="stylesheet" />
        <style>
          html, body, #map {
            height: 100%;
            width: 100%;
            margin: 0;
            padding: 0;
            background-color: #f6f4fc;
          }
          .mapboxgl-ctrl-logo, .maplibregl-ctrl-logo {
            display: none !important;
          }
        </style>
      </head>
      <body>
        <div id="map"></div>
        <script>
          var hasPin = ${startLat !== null && startLng !== null};
          var curLat = ${startLat ?? FALLBACK_CENTER_LAT};
          var curLng = ${startLng ?? FALLBACK_CENTER_LNG};
          var maptilesKey = '${GOONG_CONFIG.MAPTILES_KEY}';

          goongjs.accessToken = maptilesKey;

          var map = new goongjs.Map({
            container: 'map',
            style: 'https://tiles.goong.io/assets/goong_map_web.json',
            center: [curLng, curLat],
            zoom: hasPin ? 15 : 11
          });

          // Add Zoom controls at bottom right
          map.addControl(new goongjs.NavigationControl({ showCompass: false }), 'bottom-right');

          // Ghim tím kéo được — chỉ tạo khi đã có vị trí thật (chưa ghim thì không hiện ghim).
          var marker = null;
          function ensureMarker(lngLat) {
            if (marker) {
              marker.setLngLat(lngLat);
              return;
            }
            marker = new goongjs.Marker({ color: '#6027D2', draggable: true })
              .setLngLat(lngLat)
              .addTo(map);
            marker.on('dragend', function () {
              var p = marker.getLngLat();
              if (window.ReactNativeWebView) {
                window.ReactNativeWebView.postMessage(JSON.stringify({
                  type: 'MARKER_DRAGGED',
                  lat: p.lat,
                  lng: p.lng
                }));
              }
            });
          }
          if (hasPin) ensureMarker([curLng, curLat]);

          // Chạm vào bản đồ → ghim nhảy tới chỗ chạm, báo toạ độ về app để tự điền địa chỉ
          map.on('click', function (e) {
            ensureMarker(e.lngLat);
            if (window.ReactNativeWebView) {
              window.ReactNativeWebView.postMessage(JSON.stringify({
                type: 'MAP_TAPPED',
                lat: e.lngLat.lat,
                lng: e.lngLat.lng
              }));
            }
          });

          // Update position programmatically when customer picks a suggestion
          window.updateMapPosition = function(newLat, newLng) {
            ensureMarker([newLng, newLat]);
            map.flyTo({
              center: [newLng, newLat],
              zoom: 16,
              essential: true
            });
          };
        </script>
      </body>
    </html>
  `,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [visible, startLat, startLng],
  );

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <SafeAreaView style={styles.container}>
        {/* Header */}
        <View style={styles.header}>
          <TouchableOpacity style={styles.closeBtn} onPress={onClose}>
            <Ionicons name="close" size={24} color="#1F2937" />
          </TouchableOpacity>
          <Text style={styles.headerTitle}>Ghim vị trí (Goong Maps)</Text>
          <View style={{ width: 36 }} />
        </View>

        {/* Search & Suggestions Container */}
        <View style={styles.searchSection}>
          <View style={styles.searchInputContainer}>
            <Ionicons name="search" size={20} color="#6B7280" style={{ marginRight: 8 }} />
            <TextInput
              ref={searchInputRef}
              style={styles.searchInput}
              placeholder="Nhập địa chỉ để tìm kiếm..."
              value={searchQuery}
              onChangeText={setSearchQuery}
              placeholderTextColor="#9CA3AF"
            />
            {searching ? (
              <ActivityIndicator size="small" color="#6027D2" />
            ) : searchQuery.length > 0 ? (
              <TouchableOpacity onPress={() => setSearchQuery('')}>
                <Ionicons name="close-circle" size={18} color="#9CA3AF" />
              </TouchableOpacity>
            ) : null}
          </View>

          {/* Autocomplete Predictions List */}
          {predictions.length > 0 && (
            <View style={styles.predictionsList}>
              <FlatList
                data={predictions}
                keyExtractor={(item) => item.place_id}
                keyboardShouldPersistTaps="handled"
                renderItem={({ item }) => (
                  <TouchableOpacity
                    style={styles.predictionItem}
                    onPress={() => handleSelectPrediction(item)}
                  >
                    <Ionicons name="location-outline" size={18} color="#6027D2" style={{ marginRight: 10, marginTop: 2 }} />
                    <View style={{ flex: 1 }}>
                      <Text style={styles.predictionMainText} numberOfLines={1}>
                        {item.structured_formatting?.main_text || item.description}
                      </Text>
                      <Text style={styles.predictionSubText} numberOfLines={1}>
                        {item.structured_formatting?.secondary_text || item.description}
                      </Text>
                    </View>
                  </TouchableOpacity>
                )}
              />
            </View>
          )}
        </View>

        {/* Leaflet Map via WebView */}
        <View style={styles.mapContainer}>
          <WebView
            ref={webViewRef}
            originWhitelist={['*']}
            source={{ html: goongMapHtml }}
            onMessage={handleWebViewMessage}
            style={{ flex: 1 }}
            javaScriptEnabled={true}
            domStorageEnabled={true}
          />
          <View style={styles.mapHintBadge}>
            <Ionicons name="hand-left-outline" size={14} color="#6027D2" />
            <Text style={styles.mapHintText}>Chạm vào bản đồ hoặc kéo ghim tím để chọn vị trí</Text>
          </View>
        </View>

        {/* Bottom Location Info & Confirm Button */}
        <View style={styles.footer}>
          <View style={styles.locationDetails}>
            <View style={styles.locationHeaderRow}>
              <Ionicons name="navigate-circle" size={22} color="#6027D2" />
              <Text style={styles.locationLabel}>Vị trí đang chọn:</Text>
              {geocoding && <ActivityIndicator size="small" color="#6027D2" style={{ marginLeft: 8 }} />}
            </View>
            <Text style={styles.addressText} numberOfLines={2}>
              {hasPin
                ? formattedAddress || searchQuery || 'Vị trí đã chọn trên bản đồ'
                : 'Chưa chọn vị trí'}
            </Text>
            <Text style={styles.coordsText}>
              {hasPin
                ? `Tọa độ GPS: ${(lat as number).toFixed(6)}, ${(lng as number).toFixed(6)}`
                : 'Chưa ghim — chạm vào bản đồ hoặc tìm địa chỉ ở trên'}
            </Text>
          </View>

          <TouchableOpacity
            style={[styles.confirmBtn, !hasPin && { opacity: 0.5 }]}
            onPress={handleConfirm}
            disabled={!hasPin}
          >
            <Ionicons name="checkmark-circle" size={20} color="#FFFFFF" style={{ marginRight: 8 }} />
            <Text style={styles.confirmBtnText}>Xác nhận & Sử dụng vị trí này</Text>
          </TouchableOpacity>
        </View>
      </SafeAreaView>
    </Modal>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#FFFFFF',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#F3F4F6',
  },
  closeBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: '#F3F4F6',
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitle: {
    fontSize: 17,
    fontWeight: '700',
    color: '#1F2937',
  },
  searchSection: {
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 8,
    zIndex: 10,
    backgroundColor: '#FFFFFF',
  },
  searchInputContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F9FAFB',
    borderWidth: 1,
    borderColor: '#E5E7EB',
    borderRadius: 12,
    paddingHorizontal: 12,
    height: 46,
  },
  searchInput: {
    flex: 1,
    fontSize: 14,
    color: '#1F2937',
  },
  predictionsList: {
    position: 'absolute',
    top: 62,
    left: 16,
    right: 16,
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#E5E7EB',
    maxHeight: 220,
    elevation: 5,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.15,
    shadowRadius: 8,
    zIndex: 20,
  },
  predictionItem: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: '#F3F4F6',
  },
  predictionMainText: {
    fontSize: 14,
    fontWeight: '600',
    color: '#1F2937',
  },
  predictionSubText: {
    fontSize: 12,
    color: '#6B7280',
    marginTop: 2,
  },
  mapContainer: {
    flex: 1,
    position: 'relative',
  },
  mapHintBadge: {
    position: 'absolute',
    top: 12,
    alignSelf: 'center',
    backgroundColor: 'rgba(255, 255, 255, 0.92)',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 20,
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#E5E7EB',
    elevation: 3,
  },
  mapHintText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#6027D2',
    marginLeft: 6,
  },
  footer: {
    backgroundColor: '#FFFFFF',
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 20,
    borderTopWidth: 1,
    borderTopColor: '#F3F4F6',
  },
  locationDetails: {
    backgroundColor: '#F6F4FC',
    borderRadius: 12,
    padding: 12,
    marginBottom: 12,
  },
  locationHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 4,
  },
  locationLabel: {
    fontSize: 13,
    fontWeight: '700',
    color: '#6027D2',
    marginLeft: 6,
  },
  addressText: {
    fontSize: 14,
    fontWeight: '600',
    color: '#1F2937',
    marginBottom: 4,
  },
  coordsText: {
    fontSize: 12,
    color: '#6B7280',
  },
  confirmBtn: {
    backgroundColor: '#6027D2',
    height: 50,
    borderRadius: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
  },
  confirmBtnText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '700',
  },
});
