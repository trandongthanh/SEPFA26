'use client';

/**
 * Goong Maps cho web (cùng nhà cung cấp, cùng phiên bản thư viện với app mobile — MOBILE/src/config/goong.ts).
 * - Bản đồ: Goong JS (bản fork Mapbox GL) nạp từ CDN, không thêm gói npm. CSP đã mở cdn.jsdelivr.net + worker blob:.
 * - Tìm kiếm / đổi toạ độ ra địa chỉ: REST rsapi.goong.io.
 * Khoá lấy từ NEXT_PUBLIC_GOONG_API_KEY (REST) và NEXT_PUBLIC_GOONG_MAPTILES_KEY (ô bản đồ).
 */

const API_KEY = process.env.NEXT_PUBLIC_GOONG_API_KEY || '';
const MAPTILES_KEY = process.env.NEXT_PUBLIC_GOONG_MAPTILES_KEY || '';
const REST_BASE = 'https://rsapi.goong.io';
const GOONG_JS_VERSION = '1.0.9';
const GOONG_JS_URL = `https://cdn.jsdelivr.net/npm/@goongmaps/goong-js@${GOONG_JS_VERSION}/dist/goong-js.js`;
const GOONG_CSS_URL = `https://cdn.jsdelivr.net/npm/@goongmaps/goong-js@${GOONG_JS_VERSION}/dist/goong-js.css`;
export const GOONG_STYLE_URL = 'https://tiles.goong.io/assets/goong_map_web.json';

export interface GoongLatLng {
  lat: number;
  lng: number;
}

export interface GoongPrediction {
  description: string;
  place_id: string;
  structured_formatting?: { main_text?: string; secondary_text?: string };
}

export const hasGoongKeys = () => Boolean(API_KEY && MAPTILES_KEY);
export const goongMaptilesKey = () => MAPTILES_KEY;

let loader: Promise<any> | null = null;

/** Nạp Goong JS + CSS một lần cho cả trang; lỗi mạng thì lần sau thử nạp lại. */
export function loadGoongJs(): Promise<any> {
  if (typeof window === 'undefined') return Promise.reject(new Error('SSR'));
  const w = window as unknown as { goongjs?: any };
  if (w.goongjs) return Promise.resolve(w.goongjs);
  if (!loader) {
    // Chờ cả CSS: tạo bản đồ khi CSS chưa về thì bản đồ tính sai kích thước khung (chỉ vẽ ~150px).
    const cssReady = new Promise<void>((resolve) => {
      const existing = document.querySelector<HTMLLinkElement>(`link[href="${GOONG_CSS_URL}"]`);
      if (existing) return resolve();
      const css = document.createElement('link');
      css.rel = 'stylesheet';
      css.href = GOONG_CSS_URL;
      css.onload = () => resolve();
      css.onerror = () => resolve(); // thiếu CSS vẫn cho chạy, bản đồ tự resize lại sau
      document.head.appendChild(css);
    });
    const jsReady = new Promise<any>((resolve, reject) => {
      const script = document.createElement('script');
      script.src = GOONG_JS_URL;
      script.async = true;
      script.onload = () => (w.goongjs ? resolve(w.goongjs) : reject(new Error('GOONG_JS_MISSING')));
      script.onerror = () => {
        script.remove();
        reject(new Error('GOONG_JS_LOAD_FAILED'));
      };
      document.head.appendChild(script);
    });
    loader = Promise.all([jsReady, cssReady])
      .then(([goongjs]) => goongjs)
      .catch((err) => {
        loader = null;
        throw err;
      });
  }
  return loader;
}

async function getJson(path: string, params: Record<string, string>) {
  const qs = new URLSearchParams({ ...params, api_key: API_KEY }).toString();
  const res = await fetch(`${REST_BASE}${path}?${qs}`);
  if (!res.ok) throw new Error(`GOONG_${res.status}`);
  return res.json();
}

/** Gợi ý địa chỉ khi gõ; `near` = ưu tiên kết quả gần vị trí đang ghim. Lỗi → []. */
export async function searchPlaces(query: string, near?: GoongLatLng | null): Promise<GoongPrediction[]> {
  if (!API_KEY || query.trim().length < 2) return [];
  try {
    const data = await getJson('/Place/AutoComplete', {
      input: query,
      ...(near ? { location: `${near.lat},${near.lng}` } : {}),
    });
    return Array.isArray(data?.predictions) ? data.predictions : [];
  } catch {
    return [];
  }
}

/** Toạ độ + địa chỉ đầy đủ của một gợi ý. Lỗi → null. */
export async function getPlaceDetail(placeId: string): Promise<(GoongLatLng & { address: string }) | null> {
  if (!API_KEY) return null;
  try {
    const data = await getJson('/Place/Detail', { place_id: placeId });
    const loc = data?.result?.geometry?.location;
    if (!loc) return null;
    return { lat: Number(loc.lat), lng: Number(loc.lng), address: data.result.formatted_address || data.result.name || '' };
  } catch {
    return null;
  }
}

/** Đổi toạ độ ra địa chỉ (chạm / kéo ghim, Lấy GPS tự động). Lỗi → null. */
export async function reverseGeocode(lat: number, lng: number): Promise<string | null> {
  if (!API_KEY) return null;
  try {
    const data = await getJson('/Geocode', { latlng: `${lat},${lng}` });
    return data?.results?.[0]?.formatted_address || null;
  } catch {
    return null;
  }
}
