import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import * as ImagePicker from 'expo-image-picker';
import { LocationPickerModal } from '../components/LocationPickerModal';
import { OrchidSpeciesPicker } from '../components/OrchidSpeciesPicker';
import { orderService } from '../services/orderService';
import { customerService } from '../services/customerService';
import { uploadService } from '../services/uploadService';
import { providerService } from '../services/providerService';
import { calculateRoadDistanceKm } from '../utils/distance';
import { customerFeeFor } from '../components/order/orderMoney';
import * as Network from 'expo-network';
import { shrinkPhoto } from '../utils/shrinkPhoto';
import { isTransientError, runLimited, withRetry } from '../utils/requestRetry';
import { storage } from '../utils/storage';
import {
  clearOrderDraft,
  loadOrderDraft,
  orderDraftKey,
  saveOrderDraft,
} from '../utils/orderDraftStore';

// Up ảnh và gắn ảnh: BE nhận diện cây ngay trong request nên có thể lâu hơn 15 giây mặc định.
const PHOTO_REQUEST_TIMEOUT_MS = 60000;
const CREATE_ORDER_TIMEOUT_MS = 30000;
const SUBMIT_ORDER_TIMEOUT_MS = 30000;

interface CreateOrderScreenProps {
  navigation: any;
  route: {
    params: {
      providerId: string;
      providerName?: string;
      providerGpsLat?: string | number | null;
      providerGpsLng?: string | number | null;
      providerAddress?: string | null;
      package: {
        id: string;
        name: string;
        durationDays: number;
        reportFrequencyDays?: number;
        maxPlants: number;
        price?: number;
        basePrice?: string;
        description?: string;
      };
    };
  };
}

interface LocalPlantItem {
  id: string;
  name: string;
  speciesName: string;
  isValueDeclared: boolean;
  declaredValue: string;
  imageUri: string | null;
}

export const CreateOrderScreen: React.FC<CreateOrderScreenProps> = ({
  navigation,
  route,
}) => {
  const { providerId, providerName, package: pkg } = route.params;

  // Max plants allowed by package
  const maxPlantsAllowed = pkg.maxPlants || 10;

  // Initial 1 plant
  const [plants, setPlants] = useState<LocalPlantItem[]>([
    {
      id: 'plant-1',
      name: 'Chậu Lan Hồ Điệp 1',
      speciesName: '',
      isValueDeclared: false,
      declaredValue: '',
      imageUri: null,
    },
  ]);

  // Location state
  const [pickupAddress, setPickupAddress] = useState<string>('Số 1 Võ Văn Ngân, Thủ Đức, TP.HCM');
  const [pickupLat, setPickupLat] = useState<number>(10.8505);
  const [pickupLng, setPickupLng] = useState<number>(106.7719);
  const [showLocationPicker, setShowLocationPicker] = useState<boolean>(false);
  // Khách đã tự chọn vị trí trên bản đồ ở màn này → không ghi đè bằng địa chỉ mặc định trong hồ sơ.
  const pickedByUserRef = React.useRef(false);

  // Điền sẵn "Địa chỉ lấy cây mặc định" + toạ độ khách đã lưu ở mục Cá nhân (customer_profiles
  // default_pickup_address, gps_lat, gps_lng). Trước đây màn này luôn dùng địa chỉ cứng ở trên nên đổi
  // địa chỉ trong hồ sơ rồi đặt đơn mới vẫn ra địa chỉ cũ. Hồ sơ chưa có toạ độ → giữ như cũ, khách chọn trên bản đồ.
  useEffect(() => {
    let alive = true;
    customerService
      .getMyProfile()
      .then((prof) => {
        if (!alive || pickedByUserRef.current) return;
        const lat = prof?.gpsLat != null ? Number(prof.gpsLat) : NaN;
        const lng = prof?.gpsLng != null ? Number(prof.gpsLng) : NaN;
        const address = (prof?.defaultPickupAddress || prof?.address || '').trim();
        if (!Number.isFinite(lat) || !Number.isFinite(lng) || !address) return;
        setPickupAddress(address);
        setPickupLat(lat);
        setPickupLng(lng);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  // Provider location to compute distance
  const [providerCoords, setProviderCoords] = useState<{
    lat: number | null;
    lng: number | null;
    address?: string;
  }>({
    lat: route.params.providerGpsLat != null ? Number(route.params.providerGpsLat) : null,
    lng: route.params.providerGpsLng != null ? Number(route.params.providerGpsLng) : null,
    address: route.params.providerAddress || undefined,
  });

  // Pickup fee quote from BE Google Routes API
  const [pickupQuote, setPickupQuote] = useState<{ distanceKm: number; pickupFee: string } | null>(null);
  const [quoteLoading, setQuoteLoading] = useState<boolean>(false);
  const [quoteError, setQuoteError] = useState<string | null>(null);

  useEffect(() => {
    let isCancelled = false;
    const fetchQuote = async () => {
      if (!pkg.id || pickupLat == null || pickupLng == null) return;
      setQuoteLoading(true);
      setQuoteError(null);
      try {
        const quote = await orderService.quotePickupFee({
          servicePackageId: pkg.id,
          pickupGpsLat: pickupLat,
          pickupGpsLng: pickupLng,
        });
        if (!isCancelled) {
          setPickupQuote(quote);
          setQuoteError(null);
        }
      } catch (err: any) {
        console.warn('Could not quote pickup fee:', err);
        if (!isCancelled) {
          setPickupQuote(null);
          const status = err?.response?.status;
          const msg = err?.response?.data?.message;
          if (status === 422 || status === 503) {
            setQuoteError(
              Array.isArray(msg)
                ? msg.join('\n')
                : msg || 'Không thể nhận đơn tại địa chỉ này. Vui lòng chọn địa chỉ gần hơn.'
            );
          }
        }
      } finally {
        if (!isCancelled) {
          setQuoteLoading(false);
        }
      }
    };
    fetchQuote();
    return () => {
      isCancelled = true;
    };
  }, [pkg.id, pickupLat, pickupLng]);

  useEffect(() => {
    if ((providerCoords.lat == null || providerCoords.lng == null) && providerId) {
      providerService.getProviderById(providerId).then((res) => {
        if (res?.gpsLat != null && res?.gpsLng != null) {
          setProviderCoords({
            lat: Number(res.gpsLat),
            lng: Number(res.gpsLng),
            address: res.address || undefined,
          });
        }
      }).catch((err) => {
        console.warn('Could not fetch provider coords:', err);
      });
    }
  }, [providerId]);

  // Real road distance in km
  const roadDistanceKm = calculateRoadDistanceKm(
    pickupLat,
    pickupLng,
    providerCoords.lat,
    providerCoords.lng,
  );

  // Scheduled pickup (Mặc định 09:00 ngày mai; nếu vì lệch giờ mà <= 3 tiếng thì đẩy sang +4 tiếng)
  const MIN_PICKUP_LEAD_MS = 3 * 60 * 60 * 1000;
  const [scheduledPickupAt, setScheduledPickupAt] = useState<Date>(() => {
    const t = new Date();
    t.setDate(t.getDate() + 1);
    t.setHours(9, 0, 0, 0);
    if (t.getTime() - Date.now() <= MIN_PICKUP_LEAD_MS) {
      const fallback = new Date(Date.now() + 4 * 60 * 60 * 1000);
      fallback.setSeconds(0, 0);
      return fallback;
    }
    return t;
  });
  const [showDatePicker, setShowDatePicker] = useState<boolean>(false);
  const [draftDate, setDraftDate] = useState<Date>(scheduledPickupAt);

  // Danh sách 30 ngày tính từ hôm nay cho bộ chọn ngày
  const dayOptions = useMemo(() => {
    const list: Date[] = [];
    const base = new Date();
    base.setHours(0, 0, 0, 0);
    for (let i = 0; i < 30; i++) {
      const d = new Date(base);
      d.setDate(base.getDate() + i);
      list.push(d);
    }
    return list;
  }, [showDatePicker]);

  const isPickupValid = (d: Date) => d.getTime() - Date.now() > MIN_PICKUP_LEAD_MS;
  const minAllowedTimeText = () => {
    const minDate = new Date(Date.now() + MIN_PICKUP_LEAD_MS + 60 * 1000);
    const time = minDate.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
    const day = minDate.toLocaleDateString('vi-VN', { day: '2-digit', month: '2-digit' });
    return `${time} ngày ${day}`;
  };

  const openDatePicker = () => {
    setDraftDate(new Date(scheduledPickupAt.getTime()));
    setShowDatePicker(true);
  };

  const handleSelectDay = (day: Date) => {
    setDraftDate((prev) => {
      const next = new Date(prev.getTime());
      next.setFullYear(day.getFullYear(), day.getMonth(), day.getDate());
      next.setSeconds(0, 0);
      return next;
    });
  };

  const handleSelectHour = (hour: number) => {
    setDraftDate((prev) => {
      const next = new Date(prev.getTime());
      next.setHours(hour);
      next.setSeconds(0, 0);
      return next;
    });
  };

  const handleSelectMinute = (minute: number) => {
    setDraftDate((prev) => {
      const next = new Date(prev.getTime());
      next.setMinutes(minute);
      next.setSeconds(0, 0);
      return next;
    });
  };

  const handleConfirmDate = () => {
    if (!isPickupValid(draftDate)) {
      Alert.alert(
        'Giờ hẹn quá gần',
        `Thời gian hẹn lấy cây phải cách hiện tại hơn 3 tiếng (từ ${minAllowedTimeText()} trở đi).`
      );
      return;
    }
    setScheduledPickupAt(new Date(draftDate.getTime()));
    setShowDatePicker(false);
  };

  // Customer note
  const [customerNote, setCustomerNote] = useState<string>('');

  // Submit state
  const [submitting, setSubmitting] = useState<boolean>(false);

  // BE trả basePrice (chuỗi số); `price` chỉ còn để đọc dữ liệu cũ truyền qua navigation.
  const priceVal = Number(pkg.basePrice || 0) || Number(pkg.price || 0);

  // PR #39: Declared deposit rule (10% if declaredValue > 2 * basePrice)
  const declaredDepositTotal = plants.reduce((sum, p) => {
    if (p.isValueDeclared && p.declaredValue) {
      const val = Number(p.declaredValue.replace(/\D/g, ''));
      if (val > 2 * priceVal) {
        return sum + Math.round(val * 0.1);
      }
    }
    return sum;
  }, 0);

  const pickupFeeNumber = pickupQuote ? Number(pickupQuote.pickupFee) : 0;
  const packageTotalNumber = priceVal * plants.length;
  // Phí dịch vụ 6% khách trả thêm — CHỈ trên giá gói, cùng công thức BE customerFeeFor.
  // Thiếu khoản này thì tổng hiện ra thấp hơn số tiền QR bắt khách chuyển.
  const customerFeeNumber = customerFeeFor(packageTotalNumber);
  const grandTotalEstimate =
    packageTotalNumber + customerFeeNumber + pickupFeeNumber + declaredDepositTotal;

  // Handlers for plants
  const handleAddPlant = () => {
    if (plants.length >= maxPlantsAllowed) {
      Alert.alert(
        'Giới hạn gói',
        `Gói dịch vụ này tối đa chỉ hỗ trợ ${maxPlantsAllowed} chậu lan.`
      );
      return;
    }
    const newId = `plant-${Date.now()}`;
    setPlants((prev) => [
      ...prev,
      {
        id: newId,
        name: `Chậu Lan ${prev.length + 1}`,
        speciesName: '',
        isValueDeclared: false,
        declaredValue: '',
        imageUri: null,
      },
    ]);
  };

  const handleRemovePlant = (id: string) => {
    if (plants.length <= 1) {
      Alert.alert('Thông báo', 'Đơn hàng phải có ít nhất 1 chậu lan.');
      return;
    }
    setPlants((prev) => prev.filter((p) => p.id !== id));
  };

  const handleUpdatePlant = (id: string, field: keyof LocalPlantItem, value: any) => {
    setPlants((prev) =>
      prev.map((p) => (p.id === id ? { ...p, [field]: value } : p))
    );
  };

  // Ảnh đang up / đã up, theo uri ảnh trong máy → link ảnh trên server.
  const photoUploadsRef = useRef(new Map<string, Promise<string>>());

  const startPhotoUpload = (uri: string): Promise<string> => {
    const upload = withRetry(() =>
      uploadService.uploadDocumentImage(uri, { timeout: PHOTO_REQUEST_TIMEOUT_MS })
    );
    photoUploadsRef.current.set(uri, upload);
    setPhotoStatus((prev) => ({ ...prev, [uri]: 'uploading' }));
    upload.then(
      (url) => {
        if (photoUploadsRef.current.get(uri) === upload) {
          uploadedUrlsRef.current.set(uri, url);
          setPhotoStatus((prev) => ({ ...prev, [uri]: 'done' }));
        }
      },
      () => {
        // Up lỗi thì xoá khỏi danh sách để lúc bấm gửi up lại.
        if (photoUploadsRef.current.get(uri) === upload) {
          photoUploadsRef.current.delete(uri);
          setPhotoStatus((prev) => ({ ...prev, [uri]: 'error' }));
        }
      }
    );
    return upload;
  };

  // Trạng thái up ảnh của từng cây (theo uri ảnh) và bước đang chạy khi bấm gửi.
  const [photoStatus, setPhotoStatus] = useState<Record<string, 'uploading' | 'done' | 'error'>>({});
  const [progress, setProgress] = useState<{ text: string; pct: number } | null>(null);

  const getPhotoUrl = (uri: string): Promise<string> =>
    photoUploadsRef.current.get(uri) ?? startPhotoUpload(uri);

  // Đơn nháp đã tạo ở lần bấm gửi trước. Bấm lại thì gửi tiếp đơn này, không tạo đơn mới.
  // `key` là nội dung đơn lúc tạo: khách đổi cây / địa chỉ / giờ hẹn / ghi chú thì phải tạo đơn mới
  // (BE không có API sửa đơn nháp). `attached`: id cây trên server → link ảnh đã gắn thành công.
  const draftRef = useRef<{
    key: string;
    id: string;
    orderCode?: string;
    plantIds: string[];
    attached: Map<string, string>;
  } | null>(null);
  // Tăng mỗi khi đơn nháp / ảnh đã gắn thay đổi, để lưu lại vào máy.
  const [draftVersion, setDraftVersion] = useState(0);
  const bumpDraft = () => setDraftVersion((v) => v + 1);

  // uri ảnh → link ảnh đã up xong (để lưu vào máy).
  const uploadedUrlsRef = useRef(new Map<string, string>());

  // ---- Lưu / khôi phục phần đặt đơn đang dở trong máy (theo tài khoản + vườn + gói) ----
  const storeKeyRef = useRef<string | null>(null);
  const restoredRef = useRef(false);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const user = await storage.getUser();
        if (!alive || !user?.id) return;
        const key = orderDraftKey(String(user.id), providerId, pkg.id);
        storeKeyRef.current = key;
        const saved = await loadOrderDraft(key);
        if (!alive || !saved) return;
        // Ảnh đã up thì hiện bằng link trên server (file tạm trong máy có thể đã bị xoá);
        // ảnh chưa up xong thì bỏ, khách chụp lại.
        const restoredPlants = saved.form.plants.map((p) => {
          const url = p.imageUri ? saved.uploads[p.imageUri] : undefined;
          return { ...p, imageUri: url ?? null };
        });
        const doneStatus: Record<string, 'done'> = {};
        restoredPlants.forEach((p) => {
          if (!p.imageUri) return;
          photoUploadsRef.current.set(p.imageUri, Promise.resolve(p.imageUri));
          uploadedUrlsRef.current.set(p.imageUri, p.imageUri);
          doneStatus[p.imageUri] = 'done';
        });
        pickedByUserRef.current = true;
        setPlants(restoredPlants);
        setPickupAddress(saved.form.pickupAddress);
        setPickupLat(saved.form.pickupLat);
        setPickupLng(saved.form.pickupLng);
        setScheduledPickupAt(new Date(saved.form.scheduledPickupAt));
        setCustomerNote(saved.form.customerNote);
        setPhotoStatus(doneStatus);
        if (saved.draft) {
          draftRef.current = { ...saved.draft, attached: new Map(saved.draft.attached) };
        }
      } finally {
        if (alive) restoredRef.current = true;
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    const key = storeKeyRef.current;
    if (!restoredRef.current || !key) return;
    const timer = setTimeout(() => {
      const uploads: Record<string, string> = {};
      plants.forEach((p) => {
        const url = p.imageUri ? uploadedUrlsRef.current.get(p.imageUri) : undefined;
        if (p.imageUri && url) uploads[p.imageUri] = url;
      });
      const draft = draftRef.current;
      // Chưa có ảnh nào up xong và chưa tạo đơn nháp thì không có gì đáng giữ.
      if (!draft && Object.keys(uploads).length === 0) {
        clearOrderDraft(key);
        return;
      }
      saveOrderDraft(key, {
        form: {
          plants,
          pickupAddress,
          pickupLat,
          pickupLng,
          scheduledPickupAt: scheduledPickupAt.toISOString(),
          customerNote,
        },
        uploads,
        draft: draft ? { ...draft, attached: Array.from(draft.attached.entries()) } : null,
      });
    }, 400);
    return () => clearTimeout(timer);
  }, [plants, pickupAddress, pickupLat, pickupLng, scheduledPickupAt, customerNote, photoStatus, draftVersion]);

  // ---- Có mạng lại thì tự tải lại các ảnh đã lỗi ----
  const latestPlantsRef = useRef(plants);
  latestPlantsRef.current = plants;
  const latestPhotoStatusRef = useRef(photoStatus);
  latestPhotoStatusRef.current = photoStatus;

  useEffect(() => {
    let wasConnected = true;
    const subscription = Network.addNetworkStateListener((state) => {
      const connected = state.isConnected !== false;
      if (connected && !wasConnected) {
        latestPlantsRef.current.forEach((p) => {
          if (p.imageUri && latestPhotoStatusRef.current[p.imageUri] === 'error') {
            startPhotoUpload(p.imageUri);
          }
        });
      }
      wasConnected = connected;
    });
    return () => subscription.remove();
  }, []);

  // ---- Bước tạo đơn mất phản hồi: tìm lại đơn nháp BE có thể đã tạo, để không tạo đơn trùng ----
  const lastCreateFailRef = useRef<{ key: string; at: number } | null>(null);

  const findCreatedDraft = async (
    dto: {
      servicePackageId: string;
      scheduledPickupAt: string;
      pickupAddress: string;
      pickupGpsLat: number;
      pickupGpsLng: number;
      customerNote?: string;
      plants: Array<{ name: string; speciesName?: string; isValueDeclared: boolean; declaredValue?: string }>;
    },
    since: number
  ): Promise<{ id: string; orderCode?: string; plantIds: string[] } | null> => {
    try {
      const { items } = await orderService.listOrders('DRAFT', 1, 20);
      const want = new Date(dto.scheduledPickupAt).getTime();
      const sameNumber = (a: any, b: number) => Math.abs(Number(a) - b) < 1e-6;
      const found = items
        .filter((o: any) =>
          o.status === 'DRAFT' &&
          o.servicePackageId === dto.servicePackageId &&
          o.providerId === providerId &&
          o.plantCount === dto.plants.length &&
          new Date(o.scheduledPickupAt).getTime() === want &&
          (o.pickupAddress ?? '') === dto.pickupAddress &&
          (o.customerNote ?? undefined) === (dto.customerNote ?? undefined) &&
          sameNumber(o.pickupGpsLat, dto.pickupGpsLat) &&
          sameNumber(o.pickupGpsLng, dto.pickupGpsLng) &&
          new Date(o.createdAt).getTime() >= since - 60000
        )
        .sort((a: any, b: any) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())[0];
      if (!found) return null;

      // BE không giữ thứ tự cây → ghép theo tên + loài + giá khai báo. Có 2 cây giống hệt nhau thì không
      // đoán (tránh gắn nhầm ảnh), để khách bấm gửi lại như cũ.
      const detail = await orderService.getOrderDetail(found.id);
      const sig = (p: { name: string; speciesName?: string | null; isValueDeclared?: boolean; declaredValue?: any }) =>
        JSON.stringify([
          p.name.trim(),
          (p.speciesName ?? '').trim(),
          !!p.isValueDeclared,
          p.isValueDeclared && p.declaredValue != null ? Number(p.declaredValue) : null,
        ]);
      const serverPlants = (detail.plants ?? []) as any[];
      const localSigs = dto.plants.map(sig);
      if (new Set(localSigs).size !== localSigs.length || serverPlants.length !== localSigs.length) return null;
      const plantIds = localSigs.map((s) => serverPlants.find((sp) => sig(sp) === s)?.id);
      if (plantIds.some((id) => !id)) return null;
      return { id: found.id, orderCode: found.orderCode, plantIds: plantIds as string[] };
    } catch {
      return null;
    }
  };

  const handlePickImage = async (id: string) => {
    try {
      const permission = await ImagePicker.requestCameraPermissionsAsync();
      if (!permission.granted) {
        Alert.alert('Quyền truy cập', 'Vui lòng cho phép ứng dụng truy cập máy ảnh để chụp ảnh chậu lan.');
        return;
      }

      const result = await ImagePicker.launchCameraAsync({
        mediaTypes: ['images'],
        allowsEditing: true,
        quality: 0.8,
      });

      const asset = result.canceled ? null : result.assets[0];
      if (asset?.uri) {
        const uri = await shrinkPhoto(asset.uri, asset.width, asset.height);
        handleUpdatePlant(id, 'imageUri', uri);
        // Up ngay khi chụp, chạy nền trong lúc khách điền tiếp — bấm gửi thì ảnh thường đã lên xong.
        startPhotoUpload(uri);
      }
    } catch (error: any) {
      Alert.alert('Lỗi máy ảnh', error?.message || 'Không thể mở máy ảnh.');
    }
  };

  // Submit Order flow
  const handleSubmitOrder = async () => {
    // 1. Validate
    if (plants.length === 0) {
      Alert.alert('Lỗi', 'Vui lòng thêm ít nhất 1 chậu lan.');
      return;
    }

    for (let i = 0; i < plants.length; i++) {
      const p = plants[i];
      if (!p.name.trim()) {
        Alert.alert('Lỗi', `Vui lòng nhập tên cho chậu cây số ${i + 1}.`);
        return;
      }
      if (p.isValueDeclared) {
        const val = Number(p.declaredValue.replace(/\D/g, ''));
        if (!val || val <= 0) {
          Alert.alert('Lỗi', `Vui lòng nhập giá trị khai báo hợp lệ cho chậu cây số ${i + 1}.`);
          return;
        }
      }
    }

    if (!pickupAddress.trim()) {
      Alert.alert('Lỗi', 'Vui lòng chọn hoặc nhập địa chỉ lấy cây.');
      return;
    }

    if (!isPickupValid(scheduledPickupAt)) {
      Alert.alert(
        'Giờ hẹn lấy cây không hợp lệ',
        `Thời gian hẹn nhà vườn đến lấy cây phải cách hiện tại hơn 3 tiếng (từ ${minAllowedTimeText()} trở đi). Vui lòng chọn lại lịch hẹn.`
      );
      return;
    }

    // BE chỉ cho gửi đơn khi mọi cây có ảnh hiện trạng (MISSING_INITIAL_PHOTO) → báo ngay, không gọi BE.
    const plantsWithoutPhoto = plants.filter((p) => !p.imageUri);
    if (plantsWithoutPhoto.length > 0) {
      Alert.alert(
        'Thiếu ảnh hiện trạng',
        `Vui lòng chụp ảnh cho: ${plantsWithoutPhoto.map((p) => p.name.trim()).join(', ')}.`
      );
      return;
    }

    // Máy đang mất mạng hẳn thì báo ngay, không bắt khách chờ hết thời gian chờ mới báo lỗi.
    // Chỉ chặn khi chắc chắn không có kết nối; mạng yếu vẫn cho gửi như bình thường.
    const net = await Network.getNetworkStateAsync().catch(() => null);
    if (net?.isConnected === false) {
      Alert.alert(
        'Không có kết nối mạng',
        'Vui lòng bật Wi-Fi hoặc dữ liệu di động rồi bấm gửi lại. Thông tin và ảnh đã nhập vẫn được giữ.'
      );
      return;
    }

    setSubmitting(true);

    try {
      // 2. Prepare payload for POST /orders
      const formattedPickupAt = scheduledPickupAt.toISOString();

      const plantsPayload = plants.map((p) => ({
        name: p.name.trim(),
        speciesName: p.speciesName.trim() || undefined,
        isValueDeclared: p.isValueDeclared,
        declaredValue:
          p.isValueDeclared && p.declaredValue.trim()
            ? p.declaredValue.trim().replace(/\D/g, '')
            : undefined,
      }));

      const createDto = {
        servicePackageId: pkg.id,
        scheduledPickupAt: formattedPickupAt,
        pickupAddress: pickupAddress.trim(),
        pickupGpsLat: pickupLat,
        pickupGpsLng: pickupLng,
        customerNote: customerNote.trim() || undefined,
        plants: plantsPayload,
      };

      // Ảnh nào chưa up xong lúc chụp thì up ngay bây giờ, song song với bước tạo đơn.
      plants.forEach((p) => {
        if (p.imageUri) getPhotoUrl(p.imageUri).catch(() => {});
      });

      // 3. Tạo đơn nháp — bấm lại sau lỗi thì dùng lại đơn đã tạo nếu khách chưa đổi gì.
      // KHÔNG tự thử lại POST /orders: BE chưa chống tạo trùng.
      const draftKey = JSON.stringify(createDto);
      let draft = draftRef.current;
      if (!draft || draft.key !== draftKey) {
        setProgress({ text: 'Đang tạo đơn…', pct: 10 });
        // Lần trước tạo đơn mất phản hồi với đúng nội dung này → có thể BE đã tạo, tìm lại trước.
        const lastFail = lastCreateFailRef.current;
        let created = lastFail && lastFail.key === draftKey ? await findCreatedDraft(createDto, lastFail.at) : null;
        if (!created) {
          const startedAt = Date.now();
          try {
            const createdOrder = await orderService.createOrder(createDto, {
              timeout: CREATE_ORDER_TIMEOUT_MS,
            });
            created = {
              id: createdOrder.id,
              orderCode: createdOrder.orderCode,
              plantIds: (createdOrder.plants ?? []).map((sp: any) => sp.id),
            };
          } catch (err) {
            if (!isTransientError(err)) throw err;
            lastCreateFailRef.current = { key: draftKey, at: startedAt };
            await new Promise((resolve) => setTimeout(resolve, 2500));
            created = await findCreatedDraft(createDto, startedAt);
            if (!created) throw err;
          }
        }
        lastCreateFailRef.current = null;
        draft = { key: draftKey, ...created, attached: new Map() };
        draftRef.current = draft;
        bumpDraft();
      }
      const currentDraft = draft;

      // 4. Gắn ảnh vào đơn, tối đa 3 cây cùng lúc. Cây đã gắn đúng ảnh này rồi thì bỏ qua.
      const attachPhotos = async (onlyPlantIds?: Set<string>) => {
        // Thanh tiến độ chia theo bước: tạo đơn 10%, gửi ảnh 20-85%, gửi cho vườn 92%.
        const total = onlyPlantIds ? onlyPlantIds.size : plants.length;
        let finished = 0;
        const showPhotoProgress = () =>
          setProgress({
            text: `Đang gửi ảnh ${Math.min(finished + 1, total)}/${total}…`,
            pct: 20 + Math.round((finished / Math.max(total, 1)) * 65),
          });
        showPhotoProgress();
        const attachOne = async (localPlant: LocalPlantItem, i: number) => {
          const serverPlantId = currentDraft.plantIds[i];
          if (!serverPlantId || !localPlant.imageUri) return;
          if (onlyPlantIds && !onlyPlantIds.has(serverPlantId)) return;
          let photoUrl: string;
          try {
            photoUrl = await getPhotoUrl(localPlant.imageUri);
          } catch {
            photoUrl = await startPhotoUpload(localPlant.imageUri);
          }
          if (currentDraft.attached.get(serverPlantId) === photoUrl) return;
          await withRetry(() =>
            orderService.addInitialPhoto(
              currentDraft.id,
              serverPlantId,
              { photoUrl, caption: `Ảnh hiện trạng ban đầu của ${localPlant.name}` },
              { timeout: PHOTO_REQUEST_TIMEOUT_MS }
            )
          );
          currentDraft.attached.set(serverPlantId, photoUrl);
          bumpDraft();
        };
        const tasks = plants.map((localPlant, i) => async () => {
          try {
            await attachOne(localPlant, i);
          } finally {
            if (!onlyPlantIds || onlyPlantIds.has(currentDraft.plantIds[i])) {
              finished += 1;
              showPhotoProgress();
            }
          }
        });
        const results = await runLimited(tasks, 3);
        results.forEach((r, i) => {
          if (r.status === 'rejected') {
            console.warn(`Could not attach photo for plant ${plants[i].name}:`, r.reason);
          }
        });
      };

      // 5. Gửi đơn cho nhà vườn (DRAFT -> PENDING_PROVIDER).
      // Ảnh gắn lỗi vẫn thử gửi: có thể BE đã lưu ảnh dù app hết thời gian chờ. Thiếu thật thì BE trả
      // MISSING_INITIAL_PHOTO kèm danh sách cây → gắn lại đúng các cây đó một lần rồi gửi lại.
      const submitDraft = async () => {
        setProgress({ text: 'Đang gửi cho nhà vườn…', pct: 92 });
        try {
          await withRetry(() =>
            orderService.submitOrder(currentDraft.id, { timeout: SUBMIT_ORDER_TIMEOUT_MS })
          );
        } catch (err: any) {
          // Lần gửi trước đã thành công phía BE nhưng app không nhận được phản hồi → đơn không còn nháp.
          if (err?.response?.status === 409) {
            const latest = await orderService.getOrderDetail(currentDraft.id).catch(() => null);
            if (latest && latest.status !== 'DRAFT') return;
          }
          throw err;
        }
      };

      const missingPlantsOf = (err: any): Array<{ id: string; name: string }> | null =>
        err?.response?.data?.rawCode === 'MISSING_INITIAL_PHOTO' && Array.isArray(err.response.data.plants)
          ? err.response.data.plants
          : null;

      await attachPhotos();
      try {
        await submitDraft();
      } catch (err: any) {
        const missing = missingPlantsOf(err);
        if (!missing) throw err;
        missing.forEach((m) => currentDraft.attached.delete(m.id));
        await attachPhotos(new Set(missing.map((m) => m.id)));
        try {
          await submitDraft();
        } catch (retryErr: any) {
          const stillMissing = missingPlantsOf(retryErr);
          if (!stillMissing) throw retryErr;
          stillMissing.forEach((m) => currentDraft.attached.delete(m.id));
          throw new Error(
            `Chưa gửi được ảnh của: ${stillMissing.map((m) => m.name).join(', ')}. Vui lòng kiểm tra kết nối mạng rồi bấm gửi lại.`
          );
        }
      }

      draftRef.current = null;
      // Gửi xong: bỏ bản lưu trong máy và ngừng lưu tiếp (khách có thể còn ở màn này vài giây).
      if (storeKeyRef.current) {
        const key = storeKeyRef.current;
        storeKeyRef.current = null;
        clearOrderDraft(key);
      }

      Alert.alert(
        'Thành công!',
        `Đã tạo đơn hàng ${currentDraft.orderCode || ''} và gửi tới nhà vườn thành công!`,
        [
          {
            text: 'Xem đơn hàng',
            onPress: () => {
              navigation.navigate('MainTabs', { screen: 'Orders' });
            },
          },
        ]
      );
    } catch (error: any) {
      if (error?.response?.status !== 401) {
        console.error('Order creation failed:', error?.response?.data || error?.message || error);
      }
      const is401 = error?.response?.status === 401;
      let errMsg = is401
        ? 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại để tiếp tục tạo đơn hàng.'
        : error?.response?.data?.message ||
          error?.message ||
          'Không thể tạo đơn hàng. Vui lòng kiểm tra lại kết nối.';

      // BE trả 403 PROFILE_NOT_APPROVED gộp 2 lý do: chưa xác thực (APPROVED) hoặc chưa có SĐT
      // (orders.service createOrder) -> đọc lại hồ sơ để báo đúng nguyên nhân.
      if (error?.response?.status === 403) {
        try {
          const prof = await customerService.getMyProfile();
          if (prof?.verificationStatus !== 'APPROVED') {
            errMsg = 'Tài khoản chưa được xác thực. Vui lòng vào mục Cá nhân -> Xác thực bằng eKYC trước khi đặt đơn.';
          } else if (!prof.phone) {
            errMsg = 'Tài khoản đã xác thực nhưng chưa có Số điện thoại. Vui lòng cập nhật Số điện thoại trong mục Cá nhân -> Thông tin cá nhân trước khi đặt đơn.';
          }
        } catch (_) {}
      }

      Alert.alert(
        is401 ? 'Hết phiên đăng nhập' : 'Tạo đơn thất bại',
        Array.isArray(errMsg) ? errMsg.join('\n') : errMsg
      );
    } finally {
      setSubmitting(false);
      setProgress(null);
    }
  };

  return (
    <SafeAreaView style={styles.safeArea}>
      {/* Header */}
      <View style={styles.header}>
        <TouchableOpacity style={styles.backButton} onPress={() => navigation.goBack()}>
          <Ionicons name="arrow-back" size={24} color="#1A202C" />
        </TouchableOpacity>
        <Text style={styles.headerTitle} numberOfLines={1}>Đặt dịch vụ chăm sóc</Text>
        <View style={{ width: 40 }} />
      </View>

      <ScrollView style={styles.scrollView} contentContainerStyle={styles.scrollContent}>
        {/* Package Card Summary */}
        <View style={styles.packageCard}>
          <View style={styles.packageHeaderRow}>
            <View style={styles.packageInfoContainer}>
              <Text style={styles.packageName} numberOfLines={2}>
                {pkg.name}
              </Text>
              {providerName ? (
                <Text style={styles.providerSub} numberOfLines={1}>
                  Nhà vườn: {providerName}
                </Text>
              ) : null}
            </View>
            <View style={styles.packagePriceContainer}>
              <Text style={styles.packagePrice}>
                {priceVal ? `${priceVal.toLocaleString('vi-VN')} đ` : 'Thỏa thuận'}
              </Text>
            </View>
          </View>
          <View style={styles.packageMetaRow}>
            <View style={styles.metaItem}>
              <Ionicons name="time-outline" size={14} color="#6027D2" />
              <Text style={styles.metaText}>{pkg.durationDays || 15} ngày chăm sóc</Text>
            </View>
            <View style={styles.metaItem}>
              <Ionicons name="flower-outline" size={14} color="#6027D2" />
              <Text style={styles.metaText}>Tối đa {maxPlantsAllowed} chậu</Text>
            </View>
          </View>
        </View>

        {/* Section 1: Plants */}
        <View style={styles.sectionContainer}>
          <View style={styles.sectionHeaderRow}>
            <Text style={styles.sectionTitleInRow} numberOfLines={1}>
              Danh sách chậu lan ({plants.length}/{maxPlantsAllowed})
            </Text>
            <TouchableOpacity
              style={styles.addPlantButton}
              onPress={handleAddPlant}
              disabled={plants.length >= maxPlantsAllowed}
            >
              <Ionicons name="add" size={16} color="#6027D2" />
              <Text style={styles.addPlantButtonText}>Thêm chậu</Text>
            </TouchableOpacity>
          </View>

          {plants.map((plant, index) => (
            <View key={plant.id} style={styles.plantCard}>
              <View style={styles.plantCardHeader}>
                <Text style={styles.plantIndexLabel}>Chậu #{index + 1}</Text>
                {plants.length > 1 && (
                  <TouchableOpacity onPress={() => handleRemovePlant(plant.id)}>
                    <Ionicons name="trash-outline" size={18} color="#E53E3E" />
                  </TouchableOpacity>
                )}
              </View>

              <View style={styles.inputGroup}>
                <Text style={styles.inputLabel}>Tên chậu lan *</Text>
                <TextInput
                  style={styles.textInput}
                  placeholder="VD: Lan Hồ Điệp Tím chậu 1"
                  value={plant.name}
                  onChangeText={(val) => handleUpdatePlant(plant.id, 'name', val)}
                />
              </View>

              <View style={styles.inputGroup}>
                <Text style={styles.inputLabel}>Loại lan</Text>
                <OrchidSpeciesPicker
                  value={plant.speciesName}
                  onChange={(val) => handleUpdatePlant(plant.id, 'speciesName', val)}
                />
                {/* Gói có khai loại lan phù hợp mà khách chọn loại khác → nhắc, KHÔNG chặn (BE: chỉ tham khảo). */}
                {(() => {
                  const suitable: { name: string }[] = (pkg as any).suitableSpecies ?? [];
                  if (!suitable.length || !plant.speciesName.trim()) return null;
                  if (suitable.some((s) => s.name === plant.speciesName.trim())) return null;
                  return (
                    <Text style={styles.speciesHint}>
                      Gói này hợp với {suitable.map((s) => s.name).join(', ')}. Bạn vẫn đặt được loại khác.
                    </Text>
                  );
                })()}
              </View>

              {/* Khai báo giá trị chậu lan & Tiền bảo đảm */}
              <View style={styles.inputGroup}>
                <TouchableOpacity
                  style={styles.declaredToggleRow}
                  onPress={() => handleUpdatePlant(plant.id, 'isValueDeclared', !plant.isValueDeclared)}
                  activeOpacity={0.8}
                >
                  <Ionicons
                    name={plant.isValueDeclared ? 'checkbox' : 'square-outline'}
                    size={20}
                    color={plant.isValueDeclared ? '#6027D2' : '#A0AEC0'}
                  />
                  <Text style={styles.declaredToggleText}>Khai báo giá trị chậu lan</Text>
                </TouchableOpacity>

                {plant.isValueDeclared && (
                  <View style={styles.declaredInputBox}>
                    <Text style={styles.inputSubLabel}>Giá trị khai báo (VNĐ) *</Text>
                    <TextInput
                      style={styles.textInput}
                      placeholder="VD: 2000000"
                      keyboardType="numeric"
                      value={plant.declaredValue}
                      onChangeText={(val) => {
                        const digits = val.replace(/\D/g, '');
                        handleUpdatePlant(plant.id, 'declaredValue', digits);
                      }}
                    />
                    {(() => {
                      const decVal = Number(plant.declaredValue || 0);
                      if (decVal <= 0) return null;

                      const threshold = 2 * priceVal;
                      if (decVal > threshold) {
                        const dep = Math.round(decVal * 0.1);
                        return (
                          <View style={styles.declaredDepositNotice}>
                            <View style={styles.declaredDepositBadge}>
                              <Ionicons name="shield-checkmark" size={14} color="#7C3AED" />
                              <Text style={styles.declaredDepositBadgeText}>Tiền bảo đảm khai giá (10%)</Text>
                            </View>
                            {/* Số tiền có dòng riêng: khách cần thấy nhất, không để dính cuối câu dài. */}
                            <Text style={styles.declaredDepositAmount}>+{dep.toLocaleString('vi-VN')}{'\u00A0'}đ</Text>
                            <Text style={styles.declaredDepositSubText}>
                              Giá trị vượt 2 lần giá gói ({threshold.toLocaleString('vi-VN')}{'\u00A0'}đ). Tiền bảo đảm được tạm giữ an toàn và hoàn trả 100% cho bạn khi hoàn tất đơn.
                            </Text>
                          </View>
                        );
                      } else {
                        return (
                          <Text style={styles.declaredNormalNotice}>
                            ✓ Hợp lệ. Nằm trong hạn mức gói (≤ 2 lần giá gói, không thu thêm tiền bảo đảm).
                          </Text>
                        );
                      }
                    })()}
                  </View>
                )}
              </View>

              {/* Photo Upload for Plant */}
              <View style={styles.inputGroup}>
                <Text style={styles.inputLabel}>Ảnh hiện trạng ban đầu (Chụp từ camera)</Text>
                {plant.imageUri ? (
                  <View style={styles.imagePreviewContainer}>
                    <Image source={{ uri: plant.imageUri }} style={styles.imagePreview} />
                    {photoStatus[plant.imageUri] === 'uploading' && (
                      <View style={[styles.photoBadge, styles.photoBadgeBusy]}>
                        <ActivityIndicator size="small" color="#FFFFFF" />
                        <Text style={styles.photoBadgeText} numberOfLines={1}>Đang tải ảnh</Text>
                      </View>
                    )}
                    {photoStatus[plant.imageUri] === 'done' && (
                      <View style={[styles.photoBadge, styles.photoBadgeDone]}>
                        <Ionicons name="checkmark-circle" size={14} color="#FFFFFF" />
                        <Text style={styles.photoBadgeText} numberOfLines={1}>Đã tải</Text>
                      </View>
                    )}
                    {photoStatus[plant.imageUri] === 'error' && (
                      <TouchableOpacity
                        style={[styles.photoBadge, styles.photoBadgeError]}
                        onPress={() => plant.imageUri && startPhotoUpload(plant.imageUri)}
                      >
                        <Ionicons name="refresh" size={14} color="#FFFFFF" />
                        <Text style={styles.photoBadgeText} numberOfLines={1}>Tải lỗi · Thử lại</Text>
                      </TouchableOpacity>
                    )}
                    <TouchableOpacity
                      style={styles.changeImageButton}
                      onPress={() => handlePickImage(plant.id)}
                    >
                      <Ionicons name="camera-reverse" size={16} color="#FFFFFF" />
                      <Text style={styles.changeImageText}>Chụp lại</Text>
                    </TouchableOpacity>
                  </View>
                ) : (
                  <TouchableOpacity
                    style={styles.uploadBox}
                    onPress={() => handlePickImage(plant.id)}
                  >
                    <Ionicons name="camera-outline" size={24} color="#6027D2" />
                    <Text style={styles.uploadBoxText}>Chụp ảnh chậu lan</Text>
                  </TouchableOpacity>
                )}
              </View>
            </View>
          ))}
        </View>

        {/* Section 2: Pickup Location */}
        <View style={styles.sectionContainer}>
          <Text style={styles.sectionTitle}>Địa chỉ & Vị trí lấy cây</Text>
          <TouchableOpacity
            style={styles.locationSelector}
            onPress={() => setShowLocationPicker(true)}
          >
            <Ionicons name="location" size={20} color="#6027D2" />
            <View style={styles.locationTextContainer}>
              <Text style={styles.locationAddressText} numberOfLines={2}>
                {pickupAddress || 'Chưa chọn địa chỉ'}
              </Text>
              <Text style={styles.locationSubText}>
                Tọa độ: {pickupLat.toFixed(4)}, {pickupLng.toFixed(4)}
              </Text>
              {quoteLoading ? (
                <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 6 }}>
                  <ActivityIndicator size="small" color="#6027D2" />
                  <Text style={{ fontSize: 11, color: '#6E6A8A', marginLeft: 6, flex: 1 }}>
                    Đang tính cước phí đường bộ theo Google Routes...
                  </Text>
                </View>
              ) : quoteError ? (
                <View style={styles.declaredErrorNotice}>
                  <Ionicons name="alert-circle" size={15} color="#DC2626" />
                  <Text style={styles.declaredErrorText}>{quoteError}</Text>
                </View>
              ) : pickupQuote ? (
                <View style={styles.distanceBadge}>
                  <Ionicons name="navigate-circle" size={15} color="#6027D2" />
                  <Text style={styles.distanceBadgeText}>
                    Khoảng cách: <Text style={styles.distanceHighlight}>~{pickupQuote.distanceKm} km</Text> · Phí lấy: <Text style={styles.distanceHighlight}>{Number(pickupQuote.pickupFee).toLocaleString('vi-VN')} đ</Text> (tính 1 lần cho cả đơn)
                  </Text>
                </View>
              ) : roadDistanceKm !== null ? (
                <View style={styles.distanceBadge}>
                  <Ionicons name="navigate-circle" size={15} color="#6027D2" />
                  <Text style={styles.distanceBadgeText}>
                    Khoảng cách tới vườn: <Text style={styles.distanceHighlight}>~{roadDistanceKm} km</Text>
                  </Text>
                </View>
              ) : null}
            </View>
            <Ionicons name="chevron-forward" size={18} color="#A0AEC0" />
          </TouchableOpacity>
        </View>

        {/* Section 3: Scheduled Pickup Time */}
        <View style={styles.sectionContainer}>
          <Text style={styles.sectionTitle}>Lịch hẹn nhà vườn đến lấy cây</Text>
          <TouchableOpacity
            style={styles.datePickerDisplay}
            activeOpacity={0.75}
            onPress={openDatePicker}
          >
            <Ionicons name="calendar-outline" size={20} color="#6027D2" />
            <Text style={[styles.datePickerText, { flex: 1 }]}>
              {scheduledPickupAt.toLocaleDateString('vi-VN')} -{' '}
              {scheduledPickupAt.toLocaleTimeString('vi-VN', {
                hour: '2-digit',
                minute: '2-digit',
              })}
            </Text>
            <Ionicons name="chevron-forward" size={18} color="#A0AEC0" />
          </TouchableOpacity>
          <Text
            style={[
              styles.pickupTimeHint,
              !isPickupValid(scheduledPickupAt) && styles.pickupTimeHintError,
            ]}
          >
            {isPickupValid(scheduledPickupAt)
              ? 'Chạm để đổi ngày/giờ. Giờ hẹn phải cách hiện tại hơn 3 tiếng.'
              : `Giờ hẹn phải cách hiện tại hơn 3 tiếng (từ ${minAllowedTimeText()} trở đi).`}
          </Text>
        </View>

        {/* Section 4: Customer Note */}
        <View style={styles.sectionContainer}>
          <Text style={styles.sectionTitle}>Ghi chú cho nhà vườn</Text>
          <TextInput
            style={[styles.textInput, styles.textArea]}
            placeholder="Ghi chú thêm về chế độ tưới, vị trí chậu hoặc lưu ý đặc biệt..."
            multiline
            numberOfLines={3}
            value={customerNote}
            onChangeText={setCustomerNote}
          />
        </View>
      </ScrollView>

      {/* Footer / Submit bar */}
      {progress ? (
        <View style={styles.progressBand}>
          <Text style={styles.progressText} numberOfLines={1}>{progress.text}</Text>
          <View style={styles.progressTrack}>
            <View style={[styles.progressFill, { width: `${progress.pct}%` }]} />
          </View>
        </View>
      ) : null}
      <View style={styles.footer}>
        <View style={styles.totalPriceContainer}>
          <Text style={styles.totalLabel}>
            Tổng dự kiến thanh toán:
          </Text>
          <Text style={styles.totalValue}>
            {grandTotalEstimate.toLocaleString('vi-VN')} VNĐ
          </Text>
          <Text style={styles.footerShippingNote}>
            Gói ({packageTotalNumber.toLocaleString('vi-VN')}đ)
            {customerFeeNumber > 0 ? ` + Phí dịch vụ 6% (${customerFeeNumber.toLocaleString('vi-VN')}đ)` : ''}
            {pickupFeeNumber > 0 ? ` + Phí lấy (${pickupFeeNumber.toLocaleString('vi-VN')}đ)` : ''}
            {declaredDepositTotal > 0 ? ` + Bảo đảm (${declaredDepositTotal.toLocaleString('vi-VN')}đ - hoàn 100%)` : ''}
          </Text>
        </View>

        <TouchableOpacity
          style={[styles.submitButton, submitting && styles.submitButtonDisabled]}
          onPress={handleSubmitOrder}
          disabled={submitting}
        >
          {submitting ? (
            <ActivityIndicator color="#FFFFFF" size="small" />
          ) : (
            <Text style={styles.submitButtonText}>Gửi yêu cầu đặt đơn</Text>
          )}
        </TouchableOpacity>
      </View>

      {/* Location Picker Modal */}
      <LocationPickerModal
        visible={showLocationPicker}
        initialAddress={pickupAddress}
        initialLat={pickupLat}
        initialLng={pickupLng}
        onClose={() => setShowLocationPicker(false)}
        onSelectLocation={({ address, lat, lng }) => {
          pickedByUserRef.current = true;
          setPickupAddress(address);
          setPickupLat(lat);
          setPickupLng(lng);
          setShowLocationPicker(false);
        }}
      />

      {/* Date & Time Picker Modal (thuần React Native, kiểm tra luật > 3 tiếng) */}
      <Modal
        visible={showDatePicker}
        transparent
        animationType="slide"
        onRequestClose={() => setShowDatePicker(false)}
      >
        <View style={styles.pickerModalOverlay}>
          <View style={styles.pickerModalSheet}>
            <View style={styles.pickerModalHeader}>
              <Text style={styles.pickerModalTitle}>Chọn lịch hẹn lấy cây</Text>
              <TouchableOpacity
                onPress={() => setShowDatePicker(false)}
                hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              >
                <Ionicons name="close" size={22} color="#4A5568" />
              </TouchableOpacity>
            </View>

            <ScrollView
              showsVerticalScrollIndicator={false}
              contentContainerStyle={{ paddingBottom: 12 }}
            >
              {/* 1. Chọn ngày */}
              <Text style={styles.pickerSectionLabel}>Chọn ngày</Text>
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.dayChipsRow}
              >
                {dayOptions.map((day, idx) => {
                  const selected =
                    day.getFullYear() === draftDate.getFullYear() &&
                    day.getMonth() === draftDate.getMonth() &&
                    day.getDate() === draftDate.getDate();
                  const weekdayLabel =
                    idx === 0
                      ? 'Hôm nay'
                      : idx === 1
                      ? 'Ngày mai'
                      : ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'][day.getDay()];
                  const dateText = `${String(day.getDate()).padStart(2, '0')}/${String(
                    day.getMonth() + 1
                  ).padStart(2, '0')}`;
                  return (
                    <TouchableOpacity
                      key={day.toISOString()}
                      style={[styles.dayChip, selected && styles.dayChipSelected]}
                      onPress={() => handleSelectDay(day)}
                      activeOpacity={0.75}
                    >
                      <Text style={[styles.dayChipWeekday, selected && styles.dayChipTextSelected]}>
                        {weekdayLabel}
                      </Text>
                      <Text style={[styles.dayChipDate, selected && styles.dayChipTextSelected]}>
                        {dateText}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </ScrollView>

              {/* 2. Chọn giờ (00 - 23) */}
              <Text style={[styles.pickerSectionLabel, { marginTop: 14 }]}>Chọn giờ</Text>
              <View style={styles.hourGrid}>
                {Array.from({ length: 24 }, (_, h) => {
                  const selected = draftDate.getHours() === h;
                  return (
                    <TouchableOpacity
                      key={h}
                      style={[styles.hourCell, selected && styles.hourCellSelected]}
                      onPress={() => handleSelectHour(h)}
                      activeOpacity={0.75}
                    >
                      <Text style={[styles.hourCellText, selected && styles.hourCellTextSelected]}>
                        {String(h).padStart(2, '0')}h
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>

              {/* 3. Chọn phút */}
              <Text style={[styles.pickerSectionLabel, { marginTop: 14 }]}>Chọn phút</Text>
              <View style={styles.minuteRow}>
                {[0, 15, 30, 45].map((m) => {
                  const selected = draftDate.getMinutes() === m;
                  return (
                    <TouchableOpacity
                      key={m}
                      style={[styles.minuteChip, selected && styles.minuteChipSelected]}
                      onPress={() => handleSelectMinute(m)}
                      activeOpacity={0.75}
                    >
                      <Text style={[styles.minuteChipText, selected && styles.minuteChipTextSelected]}>
                        :{String(m).padStart(2, '0')}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>

              {/* Xem trước & kiểm tra luật > 3 tiếng */}
              <View
                style={[
                  styles.pickerPreviewBox,
                  !isPickupValid(draftDate) && styles.pickerPreviewBoxError,
                ]}
              >
                <Ionicons
                  name={isPickupValid(draftDate) ? 'checkmark-circle' : 'alert-circle'}
                  size={18}
                  color={isPickupValid(draftDate) ? '#059669' : '#DC2626'}
                />
                <View style={{ flex: 1 }}>
                  <Text style={styles.pickerPreviewTitle}>
                    Đã chọn: {draftDate.toLocaleDateString('vi-VN')} lúc{' '}
                    {draftDate.toLocaleTimeString('vi-VN', {
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </Text>
                  <Text
                    style={[
                      styles.pickerPreviewSub,
                      !isPickupValid(draftDate) && { color: '#B91C1C' },
                    ]}
                  >
                    {isPickupValid(draftDate)
                      ? 'Hợp lệ (cách hiện tại hơn 3 tiếng).'
                      : `Chưa hợp lệ: giờ hẹn phải cách hiện tại hơn 3 tiếng (từ ${minAllowedTimeText()} trở đi).`}
                  </Text>
                </View>
              </View>
            </ScrollView>

            <View style={styles.pickerModalActions}>
              <TouchableOpacity
                style={styles.pickerCancelBtn}
                onPress={() => setShowDatePicker(false)}
              >
                <Text style={styles.pickerCancelText}>Huỷ</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[
                  styles.pickerConfirmBtn,
                  !isPickupValid(draftDate) && styles.pickerConfirmBtnDisabled,
                ]}
                onPress={handleConfirmDate}
                disabled={!isPickupValid(draftDate)}
              >
                <Text style={styles.pickerConfirmText}>Xác nhận lịch hẹn</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  // Nhắc loại lan không nằm trong "Loại lan phù hợp" của gói (chỉ tham khảo, không chặn).
  speciesHint: { fontSize: 12, color: '#B7791F', marginTop: 6, lineHeight: 17 },
  safeArea: {
    flex: 1,
    backgroundColor: '#F7FAFC',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
    backgroundColor: '#FFFFFF',
    borderBottomWidth: 1,
    borderBottomColor: '#E2E8F0',
  },
  backButton: {
    padding: 6,
  },
  headerTitle: {
    fontSize: 17,
    fontWeight: '700',
    color: '#1A202C',
    flex: 1,
    textAlign: 'center',
    marginHorizontal: 8,
  },
  scrollView: {
    flex: 1,
  },
  scrollContent: {
    padding: 16,
    paddingBottom: 40,
  },
  packageCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 16,
    marginBottom: 16,
    borderWidth: 1,
    borderColor: '#E9D8FD',
    shadowColor: '#6027D2',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.05,
    shadowRadius: 8,
    elevation: 2,
  },
  packageHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    marginBottom: 12,
    gap: 8,
  },
  packageInfoContainer: {
    flex: 1,
    marginRight: 8,
  },
  packagePriceContainer: {
    alignItems: 'flex-end',
    flexShrink: 0,
  },
  packageName: {
    fontSize: 16,
    fontWeight: '700',
    color: '#1A202C',
  },
  providerSub: {
    fontSize: 12,
    color: '#718096',
    marginTop: 2,
  },
  packagePrice: {
    fontSize: 15,
    fontWeight: '800',
    color: '#6027D2',
    textAlign: 'right',
  },
  packageMetaRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    columnGap: 16,
    rowGap: 6,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: '#F7FAFC',
  },
  metaItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  metaText: {
    fontSize: 12,
    color: '#4A5568',
    fontWeight: '500',
  },
  sectionContainer: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 16,
    marginBottom: 16,
    borderWidth: 1,
    borderColor: '#EDF2F7',
  },
  sectionHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 12,
    gap: 8,
  },
  sectionTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: '#2D3748',
    marginBottom: 10,
  },
  sectionTitleInRow: {
    fontSize: 15,
    fontWeight: '700',
    color: '#2D3748',
    flex: 1,
    marginRight: 6,
  },
  addPlantButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 12,
    backgroundColor: '#F3E8FF',
    flexShrink: 0,
  },
  addPlantButtonText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#6027D2',
  },
  plantCard: {
    backgroundColor: '#F7FAFC',
    borderRadius: 12,
    padding: 12,
    marginBottom: 12,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  plantCardHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 8,
  },
  plantIndexLabel: {
    fontSize: 13,
    fontWeight: '700',
    color: '#6027D2',
  },
  inputGroup: {
    marginBottom: 10,
  },
  inputLabel: {
    fontSize: 12,
    fontWeight: '600',
    color: '#4A5568',
    marginBottom: 4,
  },
  textInput: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#CBD5E0',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    fontSize: 14,
    color: '#2D3748',
  },
  textArea: {
    height: 80,
    textAlignVertical: 'top',
  },
  uploadBox: {
    borderWidth: 1,
    borderColor: '#CBD5E0',
    borderStyle: 'dashed',
    borderRadius: 8,
    backgroundColor: '#FFFFFF',
    padding: 16,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  uploadBoxText: {
    fontSize: 12,
    color: '#6027D2',
    fontWeight: '600',
  },
  imagePreviewContainer: {
    position: 'relative',
    borderRadius: 8,
    overflow: 'hidden',
  },
  imagePreview: {
    width: '100%',
    height: 140,
    borderRadius: 8,
  },
  changeImageButton: {
    position: 'absolute',
    bottom: 8,
    right: 8,
    backgroundColor: 'rgba(0, 0, 0, 0.65)',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 16,
  },
  changeImageText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '600',
  },
  locationSelector: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F7FAFC',
    borderWidth: 1,
    borderColor: '#CBD5E0',
    borderRadius: 12,
    padding: 12,
    gap: 10,
  },
  locationTextContainer: {
    flex: 1,
  },
  locationAddressText: {
    fontSize: 13,
    fontWeight: '600',
    color: '#2D3748',
  },
  locationSubText: {
    fontSize: 11,
    color: '#718096',
    marginTop: 2,
  },
  datePickerDisplay: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: '#F7FAFC',
    borderWidth: 1,
    borderColor: '#CBD5E0',
    borderRadius: 12,
    padding: 12,
  },
  datePickerText: {
    fontSize: 14,
    fontWeight: '600',
    color: '#2D3748',
  },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
    backgroundColor: '#FFFFFF',
    borderTopWidth: 1,
    borderTopColor: '#E2E8F0',
  },
  totalPriceContainer: {
    flex: 1,
    minWidth: 0,
    justifyContent: 'center',
    marginRight: 12,
  },
  totalLabel: {
    fontSize: 11,
    color: '#718096',
  },
  totalValue: {
    fontSize: 16,
    fontWeight: '800',
    color: '#6027D2',
  },
  submitButton: {
    backgroundColor: '#6027D2',
    paddingHorizontal: 20,
    paddingVertical: 12,
    borderRadius: 12,
    flexShrink: 0,
  },
  submitButtonDisabled: {
    opacity: 0.6,
  },
  photoBadge: {
    position: 'absolute',
    top: 8,
    left: 8,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 16,
  },
  photoBadgeBusy: {
    backgroundColor: 'rgba(0, 0, 0, 0.65)',
  },
  photoBadgeDone: {
    backgroundColor: 'rgba(22, 163, 74, 0.9)',
  },
  photoBadgeError: {
    backgroundColor: 'rgba(220, 38, 38, 0.92)',
  },
  photoBadgeText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '600',
  },
  progressBand: {
    backgroundColor: '#FFFFFF',
    borderTopWidth: 1,
    borderTopColor: '#E2E8F0',
    paddingHorizontal: 16,
    paddingTop: 10,
    gap: 6,
  },
  progressText: {
    fontSize: 13,
    color: '#6027D2',
    fontWeight: '600',
  },
  progressTrack: {
    height: 4,
    borderRadius: 2,
    backgroundColor: '#EDE7FB',
    overflow: 'hidden',
  },
  progressFill: {
    height: 4,
    borderRadius: 2,
    backgroundColor: '#6027D2',
  },
  submitButtonText: {
    color: '#FFFFFF',
    fontWeight: '700',
    fontSize: 14,
  },
  distanceBadge: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 5,
    backgroundColor: '#F3E8FF',
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 8,
    alignSelf: 'flex-start',
    maxWidth: '100%',
    marginTop: 6,
  },
  distanceBadgeText: {
    flex: 1,
    flexShrink: 1,
    fontSize: 11,
    color: '#4A5568',
    fontWeight: '500',
    lineHeight: 16,
  },
  distanceHighlight: {
    fontWeight: '800',
    color: '#6027D2',
  },
  footerShippingNote: {
    fontSize: 10,
    color: '#94A3B8',
    marginTop: 2,
    fontStyle: 'italic',
  },
  declaredToggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 4,
    marginBottom: 4,
  },
  declaredToggleText: {
    flex: 1,
    flexShrink: 1,
    fontSize: 13,
    fontWeight: '600',
    color: '#2D3748',
  },
  declaredInputBox: {
    backgroundColor: '#FAF5FF',
    borderWidth: 1,
    borderColor: '#E9D8FD',
    borderRadius: 10,
    padding: 10,
    marginTop: 6,
    gap: 6,
    overflow: 'hidden',
  },
  declaredDepositAmount: {
    fontSize: 15,
    fontWeight: '800',
    color: '#6027D2',
    marginTop: 2,
    marginLeft: 19,
  },
  inputSubLabel: {
    fontSize: 12,
    fontWeight: '600',
    color: '#6027D2',
    flexShrink: 1,
  },
  declaredDepositNotice: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#DDD6FE',
    borderRadius: 8,
    padding: 8,
    marginTop: 4,
    overflow: 'hidden',
  },
  declaredDepositBadge: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 5,
  },
  declaredDepositBadgeText: {
    flex: 1,
    flexShrink: 1,
    fontSize: 12,
    fontWeight: '700',
    color: '#7C3AED',
    lineHeight: 17,
  },
  declaredDepositSubText: {
    fontSize: 11,
    color: '#6B7280',
    marginTop: 4,
    lineHeight: 15,
  },
  declaredNormalNotice: {
    fontSize: 11.5,
    color: '#059669',
    marginTop: 4,
    fontWeight: '500',
  },
  declaredErrorNotice: {
    backgroundColor: '#FEF2F2',
    borderWidth: 1,
    borderColor: '#FECACA',
    borderRadius: 8,
    padding: 8,
    marginTop: 4,
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 6,
  },
  declaredErrorText: {
    fontSize: 11,
    color: '#B91C1C',
    flex: 1,
    lineHeight: 15,
  },
  pickupTimeHint: {
    fontSize: 11.5,
    color: '#6E6A8A',
    marginTop: 6,
  },
  pickupTimeHintError: {
    color: '#DC2626',
    fontWeight: '600',
  },
  pickerModalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(15, 14, 26, 0.5)',
    justifyContent: 'flex-end',
  },
  pickerModalSheet: {
    backgroundColor: '#FFFFFF',
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    paddingHorizontal: 18,
    paddingTop: 16,
    paddingBottom: 22,
    maxHeight: '85%',
  },
  pickerModalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 14,
  },
  pickerModalTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: '#1E1B2E',
  },
  pickerSectionLabel: {
    fontSize: 12.5,
    fontWeight: '700',
    color: '#4A4660',
    marginBottom: 8,
  },
  dayChipsRow: {
    gap: 8,
    paddingVertical: 2,
  },
  dayChip: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 12,
    backgroundColor: '#F6F4FC',
    borderWidth: 1,
    borderColor: '#ECE7FA',
    alignItems: 'center',
    minWidth: 68,
  },
  dayChipSelected: {
    backgroundColor: '#6027D2',
    borderColor: '#6027D2',
  },
  dayChipWeekday: {
    fontSize: 11,
    fontWeight: '600',
    color: '#6E6A8A',
  },
  dayChipDate: {
    fontSize: 13,
    fontWeight: '700',
    color: '#1E1B2E',
    marginTop: 2,
  },
  dayChipTextSelected: {
    color: '#FFFFFF',
  },
  hourGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  hourCell: {
    width: '15%',
    paddingVertical: 8,
    borderRadius: 10,
    backgroundColor: '#F6F4FC',
    borderWidth: 1,
    borderColor: '#ECE7FA',
    alignItems: 'center',
  },
  hourCellSelected: {
    backgroundColor: '#6027D2',
    borderColor: '#6027D2',
  },
  hourCellText: {
    fontSize: 12.5,
    fontWeight: '600',
    color: '#1E1B2E',
  },
  hourCellTextSelected: {
    color: '#FFFFFF',
  },
  minuteRow: {
    flexDirection: 'row',
    gap: 8,
  },
  minuteChip: {
    flex: 1,
    paddingVertical: 10,
    borderRadius: 10,
    backgroundColor: '#F6F4FC',
    borderWidth: 1,
    borderColor: '#ECE7FA',
    alignItems: 'center',
  },
  minuteChipSelected: {
    backgroundColor: '#6027D2',
    borderColor: '#6027D2',
  },
  minuteChipText: {
    fontSize: 13,
    fontWeight: '700',
    color: '#1E1B2E',
  },
  minuteChipTextSelected: {
    color: '#FFFFFF',
  },
  pickerPreviewBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    marginTop: 14,
    padding: 12,
    borderRadius: 12,
    backgroundColor: '#ECFDF5',
    borderWidth: 1,
    borderColor: '#A7F3D0',
  },
  pickerPreviewBoxError: {
    backgroundColor: '#FEF2F2',
    borderColor: '#FECACA',
  },
  pickerPreviewTitle: {
    fontSize: 13,
    fontWeight: '700',
    color: '#1E1B2E',
  },
  pickerPreviewSub: {
    fontSize: 11.5,
    color: '#047857',
    marginTop: 2,
    lineHeight: 16,
  },
  pickerModalActions: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 12,
  },
  pickerCancelBtn: {
    flex: 1,
    paddingVertical: 12,
    borderRadius: 12,
    backgroundColor: '#F3F4F6',
    alignItems: 'center',
  },
  pickerCancelText: {
    fontSize: 14,
    fontWeight: '700',
    color: '#4B5563',
  },
  pickerConfirmBtn: {
    flex: 2,
    paddingVertical: 12,
    borderRadius: 12,
    backgroundColor: '#6027D2',
    alignItems: 'center',
  },
  pickerConfirmBtnDisabled: {
    backgroundColor: '#C4B5FD',
  },
  pickerConfirmText: {
    fontSize: 14,
    fontWeight: '700',
    color: '#FFFFFF',
  },
});
