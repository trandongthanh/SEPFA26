'use client';

import React, { useEffect, useRef, useState } from 'react';
import { Alert, Spin } from 'antd';
import {
  GOONG_STYLE_URL,
  goongMaptilesKey,
  hasGoongKeys,
  loadGoongJs,
  reverseGeocode,
  type GoongLatLng,
} from '@/lib/goong';

interface Props {
  /** Vị trí đang ghim (null = chưa ghim). Đổi từ ngoài (chọn gợi ý, Lấy GPS) → ghim + bản đồ bay tới. */
  lat: number | null;
  lng: number | null;
  /** Khách chạm / kéo ghim: gọi ngay với toạ độ, rồi gọi lại kèm địa chỉ khi đổi toạ độ ra địa chỉ xong. */
  onPick: (pick: GoongLatLng & { address?: string }) => void;
}

const DEFAULT_CENTER: [number, number] = [106.700806, 10.776889]; // TP.HCM — chỉ để mở bản đồ, KHÔNG ghim

/**
 * Bản đồ chọn vị trí nhà vườn (Goong JS). Chạm vào bản đồ hoặc kéo ghim tím để chọn vị trí;
 * địa chỉ tự điền bằng Goong Geocode. Chưa ghim thì không hiện ghim (không có toạ độ giả).
 */
export default function GardenLocationMap({ lat, lng, onPick }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<any>(null);
  const markerRef = useRef<any>(null);
  const goongRef = useRef<any>(null);
  const onPickRef = useRef(onPick);
  onPickRef.current = onPick;
  // Mã lần đổi toạ độ → địa chỉ mới nhất: chạm liên tục thì bỏ kết quả về muộn.
  const geocodeReqRef = useRef(0);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error' | 'nokey'>(
    hasGoongKeys() ? 'loading' : 'nokey',
  );

  const ensureMarker = (lngLat: [number, number]) => {
    const goongjs = goongRef.current;
    const map = mapRef.current;
    if (!goongjs || !map) return;
    if (!markerRef.current) {
      const marker = new goongjs.Marker({ color: '#6027D2', draggable: true }).setLngLat(lngLat).addTo(map);
      marker.on('dragend', () => {
        const p = marker.getLngLat();
        void pick(p.lat, p.lng);
      });
      markerRef.current = marker;
    } else {
      markerRef.current.setLngLat(lngLat);
    }
  };

  const pick = async (pickLat: number, pickLng: number) => {
    const latR = Number(pickLat.toFixed(6));
    const lngR = Number(pickLng.toFixed(6));
    onPickRef.current({ lat: latR, lng: lngR });
    const reqId = ++geocodeReqRef.current;
    const address = await reverseGeocode(latR, lngR);
    if (reqId !== geocodeReqRef.current || !address) return;
    onPickRef.current({ lat: latR, lng: lngR, address });
  };

  // Khởi tạo bản đồ một lần.
  useEffect(() => {
    if (!hasGoongKeys()) {
      console.warn(
        '[GardenLocationMap] Thiếu khoá Goong: đặt NEXT_PUBLIC_GOONG_API_KEY và NEXT_PUBLIC_GOONG_MAPTILES_KEY ' +
          '(FE/.env.local hoặc Environment Variables trên Vercel) rồi build/khởi động lại.',
      );
      return;
    }
    let cancelled = false;
    let resizeObserver: ResizeObserver | null = null;
    loadGoongJs()
      .then((goongjs) => {
        if (cancelled || !containerRef.current) return;
        goongRef.current = goongjs;
        goongjs.accessToken = goongMaptilesKey();
        const hasPin = lat != null && lng != null;
        const map = new goongjs.Map({
          container: containerRef.current,
          style: GOONG_STYLE_URL,
          center: hasPin ? [lng, lat] : DEFAULT_CENTER,
          zoom: hasPin ? 16 : 11,
        });
        map.addControl(new goongjs.NavigationControl({ showCompass: false }), 'bottom-right');
        mapRef.current = map;
        if (hasPin) ensureMarker([lng as number, lat as number]);
        map.on('click', (e: any) => {
          ensureMarker([e.lngLat.lng, e.lngLat.lat]);
          void pick(e.lngLat.lat, e.lngLat.lng);
        });
        map.on('load', () => {
          if (cancelled) return;
          map.resize();
          setStatus('ready');
        });
        // Khung đổi cỡ (thu/phóng cửa sổ, sidebar) → vẽ lại đúng kích thước.
        if (typeof ResizeObserver !== 'undefined') {
          resizeObserver = new ResizeObserver(() => mapRef.current?.resize());
          resizeObserver.observe(containerRef.current);
        }
      })
      .catch(() => !cancelled && setStatus('error'));
    return () => {
      cancelled = true;
      resizeObserver?.disconnect();
      mapRef.current?.remove();
      mapRef.current = null;
      markerRef.current = null;
    };
    // Chỉ chạy lúc gắn: vị trí đổi sau đó xử lý ở effect dưới.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Vị trí đổi từ ngoài (chọn gợi ý, Lấy GPS tự động, tải hồ sơ) → dời ghim + bay tới.
  // Chạm/kéo trên chính bản đồ thì ghim đã ở đúng chỗ → bỏ qua (không bay lại).
  useEffect(() => {
    const map = mapRef.current;
    if (!map || lat == null || lng == null) return;
    const cur = markerRef.current?.getLngLat();
    if (cur && Math.abs(cur.lat - lat) < 1e-6 && Math.abs(cur.lng - lng) < 1e-6) return;
    ensureMarker([lng, lat]);
    map.flyTo({ center: [lng, lat], zoom: Math.max(map.getZoom(), 16), essential: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lat, lng, status]);

  if (status === 'nokey') {
    // Người dùng chỉ thấy câu chung; chi tiết cấu hình chỉ ghi console cho dev (không đưa tên biến lên giao diện).
    return (
      <Alert
        type="warning"
        showIcon
        message="Bản đồ tạm thời chưa khả dụng"
        description="Bạn vẫn có thể nhập địa chỉ nhà vườn và lưu hồ sơ. Vui lòng thử lại sau hoặc liên hệ ban quản trị LanCare."
      />
    );
  }

  return (
    <div
      className="relative w-full h-[320px] rounded-xl overflow-hidden border border-[#ECE7FA] bg-[#F6F4FC]"
      data-map-ready={status === 'ready' ? 'true' : 'false'}
    >
      {/* w-full h-full, KHÔNG dùng absolute: CSS của Goong gắn position: relative vào khung bản đồ
          (.mapboxgl-map) → absolute inset-0 mất tác dụng, khung cao 0, bản đồ chỉ vẽ 150px. */}
      <div ref={containerRef} className="w-full h-full" aria-label="Bản đồ chọn vị trí nhà vườn" />
      {status === 'loading' && (
        <div className="absolute inset-0 flex items-center justify-center bg-[#F6F4FC]/70">
          <Spin tip="Đang tải bản đồ..." />
        </div>
      )}
      {status === 'error' && (
        <div className="absolute inset-0 flex items-center justify-center p-4">
          <Alert type="error" showIcon message="Không tải được bản đồ. Kiểm tra kết nối mạng rồi tải lại trang." />
        </div>
      )}
    </div>
  );
}
