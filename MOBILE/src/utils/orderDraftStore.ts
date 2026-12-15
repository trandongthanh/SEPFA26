import { storage } from './storage';

/**
 * Lưu tạm trong máy phần đặt đơn đang dở: nội dung form, link các ảnh đã up, đơn nháp đã tạo.
 * Mất sóng / thoát app / tắt máy rồi mở lại màn đặt đơn cùng vườn + gói thì gửi tiếp được,
 * không up lại ảnh, không tạo đơn nháp mới. Tách theo tài khoản; gửi đơn thành công thì xoá.
 * Chỉ là bộ nhớ đệm trong máy: quá 24 giờ thì bỏ, không phải luật đặt đơn.
 */
const KEEP_MS = 24 * 60 * 60 * 1000;

export interface SavedPlant {
  id: string;
  name: string;
  speciesName: string;
  isValueDeclared: boolean;
  declaredValue: string;
  imageUri: string | null;
}

export interface SavedOrderState {
  savedAt: number;
  form: {
    plants: SavedPlant[];
    pickupAddress: string;
    pickupLat: number;
    pickupLng: number;
    scheduledPickupAt: string;
    customerNote: string;
  };
  /** uri ảnh trong form → link ảnh đã up lên server. */
  uploads: Record<string, string>;
  draft: {
    key: string;
    id: string;
    orderCode?: string;
    plantIds: string[];
    attached: Array<[string, string]>;
  } | null;
}

export const orderDraftKey = (accountId: string, providerId: string, packageId: string) =>
  `@order_draft:${accountId}:${providerId}:${packageId}`;

export async function loadOrderDraft(key: string): Promise<SavedOrderState | null> {
  try {
    const raw = await storage.getItem(key);
    if (!raw) return null;
    const saved = JSON.parse(raw) as SavedOrderState;
    if (!saved?.form || Date.now() - saved.savedAt > KEEP_MS) {
      await storage.removeItem(key);
      return null;
    }
    return saved;
  } catch {
    return null;
  }
}

export async function saveOrderDraft(key: string, state: Omit<SavedOrderState, 'savedAt'>): Promise<void> {
  try {
    await storage.setItem(key, JSON.stringify({ ...state, savedAt: Date.now() }));
  } catch {
    // Không lưu được thì thôi, đặt đơn vẫn chạy bình thường.
  }
}

export async function clearOrderDraft(key: string): Promise<void> {
  try {
    await storage.removeItem(key);
  } catch {
    // bỏ qua
  }
}
