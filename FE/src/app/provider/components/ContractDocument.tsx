'use client';

import React from 'react';
import { Image, Tag } from 'antd';
import {
  AuditOutlined,
  CalendarOutlined,
  DollarOutlined,
  FormOutlined,
  PictureOutlined,
  SafetyCertificateFilled,
  UserOutlined,
} from '@ant-design/icons';
import CarePlanAppendix from './CarePlanAppendix';

/**
 * Nội dung hợp đồng điện tử đầy đủ (I–VII) — DÙNG CHUNG cho trang danh sách đơn và trang chi tiết đơn của
 * nhà vườn, để hai nơi hiển thị y hệt nhau. Dữ liệu từ GET /orders/:id/agreement/contract.
 * orderStatus: trạng thái đơn — đơn đã qua bước ký thì coi như hai bên đã ký (dữ liệu cũ thiếu chữ ký).
 * Nút ký / ô xác nhận ở chân hộp thoại do mỗi trang tự lo.
 */
export default function ContractDocument({ contractData, orderStatus }: { contractData: any; orderStatus?: string | null }) {
  const customerParty =
    contractData.parties?.customer || contractData.customerParty || contractData.termsSnapshot?.parties?.customer || {};
  const providerParty =
    contractData.parties?.provider || contractData.providerParty || contractData.termsSnapshot?.parties?.provider || {};

  const customerName =
    customerParty.fullName && customerParty.fullName !== 'Chưa cung cấp'
      ? customerParty.fullName
      : 'Khách hàng';
  const customerPhone =
    customerParty.phone && customerParty.phone !== 'Chưa cung cấp'
      ? customerParty.phone
      : 'Chưa cập nhật SĐT';
  const customerAddress =
    customerParty.address && customerParty.address !== 'Chưa cung cấp'
      ? customerParty.address
      : 'Chưa cập nhật địa chỉ';
  // BE (snapshot v3) không còn số CCCD — chỉ Họ tên, Ngày sinh, Quê quán, Địa chỉ, SĐT.
  const customerDob = customerParty.dateOfBirth || 'Chưa cung cấp';
  const customerOrigin = customerParty.placeOfOrigin || 'Chưa cung cấp';

  const providerName =
    providerParty.fullName && providerParty.fullName !== 'Chưa cung cấp'
      ? providerParty.fullName
      : providerParty.displayName || providerParty.gardenName || 'Nhà vườn';
  const providerPhone =
    providerParty.phone && providerParty.phone !== 'Chưa cung cấp'
      ? providerParty.phone
      : 'Chưa cập nhật SĐT';
  const providerAddress =
    providerParty.address && providerParty.address !== 'Chưa cung cấp'
      ? providerParty.address
      : 'Chưa cập nhật địa chỉ';
  // BE (snapshot v3) không còn số CCCD — chỉ Họ tên, Ngày sinh, Quê quán, Địa chỉ, SĐT.
  const providerDob = providerParty.dateOfBirth || 'Chưa cung cấp';
  const providerOrigin = providerParty.placeOfOrigin || 'Chưa cung cấp';

  const agreementNumber =
    contractData.agreementNo ||
    contractData.agreement?.agreementNo ||
    'N/A';
  const orderCode =
    contractData.orderSummary?.orderCode ||
    contractData.orderCode ||
    'N/A';
  const agreementDate =
    contractData.createdAt ||
    contractData.agreement?.createdAt ||
    new Date().toISOString();

  const contractOrderStatus = orderStatus || '';
  const isPastAgreementPending = [
    'AWAITING_PAYMENT',
    'PAID',
    'HANDOVER_IN_PROGRESS',
    'HANDOVER_AWAITING_CONFIRM',
    'IN_CARE',
    'RETURN_IN_PROGRESS',
    'RETURN_AWAITING_CONFIRM',
    'COMPLETED',
    'DISPUTED',
  ].includes(contractOrderStatus);

  const isCustomerSigned =
    contractData.signatures?.some(
      (s: any) =>
        (s.role === 'CUSTOMER' || s.signerRole === 'CUSTOMER') &&
        (s.signedAt || s.signatureHash)
    ) || isPastAgreementPending;
  const isProviderSigned =
    contractData.signatures?.some(
      (s: any) =>
        (s.role === 'PROVIDER' || s.signerRole === 'PROVIDER') &&
        (s.signedAt || s.signatureHash)
    ) || isPastAgreementPending;

  const customerSig = contractData.signatures?.find(
    (s: any) => s.role === 'CUSTOMER' || s.signerRole === 'CUSTOMER'
  );
  const providerSig = contractData.signatures?.find(
    (s: any) => s.role === 'PROVIDER' || s.signerRole === 'PROVIDER'
  );

  const pricing = contractData.pricing || {};
  const orderSummary = contractData.orderSummary || {};
  const compensationPolicy = contractData.compensationPolicy || {};
  // Mục V đọc danh sách từ BE (compensationPolicy); BE không trả thì dùng chữ dự phòng theo BR-35.
  const listOr = (v: unknown, fb: string[]): string[] =>
    Array.isArray(v) && v.length > 0 ? v.map(String) : fb;
  const careConditions = listOr(compensationPolicy.careConditions, [
    'Cây chết trong quá trình chăm sóc',
    'Cây bị thất lạc trong quá trình chăm sóc hoặc lưu giữ',
  ]);
  const transportConditions = listOr(compensationPolicy.transportConditions, [
    'Cây bị thất lạc trong quá trình vận chuyển',
    'Cây bị hư hỏng nghiêm trọng trong quá trình vận chuyển',
  ]);

  // Fallback 9 standard clauses if empty
  const defaultClauses = [
    'Điều 1 – Phạm vi dịch vụ: Bên B (Nhà vườn) cam kết thực hiện dịch vụ chăm sóc hoa lan theo đúng quy trình gói dịch vụ đã chọn, bao gồm tưới nước, bón phân, điều chỉnh ánh sáng, phòng trừ sâu bệnh và các kỹ thuật chuyên sâu theo từng dòng lan.',
    'Điều 2 – Biên bản nhận cây: Khi nhận cây tại địa chỉ đã hẹn, Bên B đánh giá từng chậu (lá, thân/giả hành, rễ), ghi cờ rủi ro nếu có và chụp ảnh minh chứng trên hệ thống LanCare Hub. Biên bản nhận cây đã được Bên A đồng ý là căn cứ về tình trạng cây khi bắt đầu chăm sóc. Bên A được giữ lại các chậu bị gắn cờ rủi ro.',
    'Điều 3 – Trách nhiệm trong quá trình vận chuyển: Nếu xảy ra tình trạng cây bị thất lạc hoặc hư hỏng dẫn đến hậu quả nghiêm trọng trong quá trình vận chuyển giao nhận, Bên B cam kết bồi thường tối đa 100% giá trị khai báo của cây (cây không khai giá: tối đa 2 lần giá gói).',
    'Điều 4 – Trách nhiệm trong quá trình chăm sóc: Trong thời gian chăm sóc tại nhà vườn: (a) Cây suy yếu hơn so với biên bản nhận cây do lỗi chăm sóc: Bên B hoàn tiền công chăm sóc của cây đó; (b) Cây chết hoặc bị thất lạc: Bên B hoàn tiền công chăm sóc của cây đó và bồi thường tối đa bằng 100% giá trị khai báo của cây (cây không khai giá: tối đa 2 lần giá gói). Bộ phận đã ghi cờ rủi ro trong biên bản nhận cây không tính là lỗi của Bên B.',
    'Điều 5 – Cam kết của Bên A: Bên A cam kết thông tin về cây, chủng loại, số lượng, giá trị khai báo và ảnh chụp ban đầu là hoàn toàn trung thực, chính xác.',
    'Điều 6 – Quyền từ chối nhận cây: Bên B được từ chối nhận cây có bộ phận bị đánh giá Xấu hoặc không đúng cây Bên A đã đăng, và phải ghi lý do kèm ảnh trên hệ thống. Nếu từ chối một phần, Bên A được hoàn giá gói và phí nền tảng của những cây bị từ chối. Nếu từ chối toàn bộ cây vì lý do này, đơn được hủy, Bên B giữ phí vận chuyển và không bị tính lần hủy đơn. Bên B cũng giữ phí vận chuyển khi Bên A vắng mặt hoặc không giao cây. Bên B chỉ được giữ phí vận chuyển khi có ít nhất 1 ảnh chụp cách địa chỉ nhận cây không quá 500 m; nếu không, Bên A được hoàn 100%. Nếu Bên B tự hủy đơn hoặc không chăm sóc được cây, Bên A được hoàn 100% và Bên B bị tính 1 lần hủy đơn. Bên A được khiếu nại khoản phí vận chuyển trong 3 ngày kể từ lúc hủy đơn; Ban quản trị so ảnh và phán quyết.',
    'Điều 7 – Báo cáo định kỳ: Bên B có nghĩa vụ gửi báo cáo tình trạng cây định kỳ theo tần suất ghi trong gói dịch vụ, kèm hình ảnh minh chứng, trong khung nộp do hệ thống LanCare Hub mở cho mỗi kỳ. Nếu các kỳ bị bỏ lỡ liên tiếp cộng lại từ 6 ngày trở lên, Bên A được chấm dứt hợp đồng và lấy cây về; Bên B không được trả tiền công cho những ngày đó.',
    'Điều 8 – Giải quyết tranh chấp: Hai bên ưu tiên trao đổi và cung cấp bằng chứng (ảnh ban đầu, biên bản nhận cây, báo cáo định kỳ, biên bản trả cây) qua hệ thống LanCare Hub. Bên A được mở tranh chấp trong 48 giờ sau khi Bên B trả cây. Hai bên có 3 ngày để thương lượng; quá hạn, Ban quản trị phán quyết cho từng chậu. Nếu không đồng ý, hai bên có quyền khiếu nại lên cơ quan có thẩm quyền.',
    'Điều 9 – Hiệu lực hợp đồng: Hợp đồng có hiệu lực kể từ khi cả hai bên ký điện tử trên hệ thống LanCare Hub và có giá trị trong suốt thời gian thực hiện dịch vụ chăm sóc theo gói đã chọn.',
  ];
  // BE (contract-template.service.ts) vẫn in "120%" ở Điều 3, 4 nhưng tiền đền thật chỉ 100% giá khai
  // (handover.service.ts / compensation-cap.ts) → còn "120%" thì thay bằng câu 100% ở trên; BE sửa xong thì in theo BE.
  const clausesToRender: string[] = (contractData.clauses && contractData.clauses.length > 0)
    ? contractData.clauses.map((clause: string) => {
        if (!clause.includes('120%')) return clause;
        if (/^Điều 3\b/.test(clause)) return defaultClauses[2];
        if (/^Điều 4\b/.test(clause)) return defaultClauses[3];
        return clause.replace(/120%/g, '100%');
      })
    : defaultClauses;

  return (
    <div className="bg-white p-6 sm:p-8 rounded-2xl border border-gray-200 text-[#1E1B2E] space-y-6">
      {/* Header Quốc hiệu & Tiêu ngữ */}
      <div className="text-center pb-6 border-b-2 border-double border-[#6027D2]/30 [container-type:inline-size]">
        {/* Quốc hiệu luôn 1 dòng: cỡ chữ co theo bề ngang khung hợp đồng (cqi), tối đa 12px. */}
        <h4 className="font-bold tracking-wider text-[#1E1B2E] uppercase whitespace-nowrap text-[min(0.75rem,4cqi)]">
          CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM
        </h4>
        <p className="text-xs font-semibold text-[#1E1B2E] mt-1">
          Độc lập – Tự do – Hạnh phúc
        </p>
        <div className="w-24 h-0.5 bg-[#6027D2]/40 mx-auto my-2.5" />
        <h2 className="text-xl font-extrabold text-[#1E1B2E] uppercase mt-3 tracking-wide">
          HỢP ĐỒNG DỊCH VỤ CHĂM SÓC HOA LAN ĐIỆN TỬ
        </h2>
        <div className="flex flex-wrap items-center justify-center gap-3 text-xs text-[#1E1B2E] mt-2 font-medium">
          <span>Số HĐ: <strong className="font-mono">{agreementNumber}</strong></span>
          <span>•</span>
          <span>Mã đơn: <strong className="font-mono">{orderCode}</strong></span>
          <span>•</span>
          <span>Ngày lập: <strong>{new Date(agreementDate).toLocaleDateString('vi-VN')}</strong></span>
        </div>
      </div>

      {/* Căn cứ pháp lý */}
      <div className="text-[11px] text-gray-500 italic space-y-1 bg-gray-50 p-3.5 rounded-xl border border-gray-100">
        <p>• Căn cứ Bộ luật Dân sự số 91/2015/QH13 ngày 24/11/2015 của Quốc hội Nước CHXHCN Việt Nam;</p>
        <p>• Căn cứ Luật Giao dịch điện tử số 20/2023/QH15 ngày 22/06/2023 và các văn bản hướng dẫn thi hành;</p>
        <p>• Căn cứ thỏa thuận tự nguyện và biên bản khảo sát trực tuyến qua video call giữa hai bên trên Nền tảng LanCare Hub;</p>
        <p className="font-semibold text-gray-700 not-italic pt-1">
          Hôm nay, hai bên thống nhất ký kết Hợp đồng dịch vụ chăm sóc hoa lan điện tử với các điều khoản chi tiết như sau:
        </p>
      </div>

      {/* I. THÔNG TIN CÁC BÊN */}
      <div>
        <h4 className="text-xs font-extrabold uppercase tracking-wider text-[#6027D2] mb-3 flex items-center gap-1.5">
          <UserOutlined /> I. THÔNG TIN CÁC BÊN GIAO KẾT
        </h4>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {/* Bên A */}
          <div className="p-4 bg-[#F8F6FC] rounded-xl border border-[#ECE7FA]">
            <span className="text-[10px] font-extrabold text-[#6027D2] uppercase tracking-wider px-2 py-0.5 rounded bg-white border border-[#ECE7FA]">
              BÊN A (Bên thuê dịch vụ / Khách hàng)
            </span>
            <h5 className="font-bold text-sm text-[#1E1B2E] mt-2">{customerName}</h5>
            <div className="space-y-1 text-xs text-[#4B4764] mt-1.5">
              <p><span className="text-gray-400">Số điện thoại:</span> {customerPhone}</p>
              <p><span className="text-gray-400">Địa chỉ:</span> {customerAddress}</p>
              <p><span className="text-gray-400">Ngày sinh:</span> {customerDob}</p>
              <p><span className="text-gray-400">Quê quán:</span> {customerOrigin}</p>
            </div>
          </div>

          {/* Bên B */}
          <div className="p-4 bg-[#F0FDF4] rounded-xl border border-[#DCFCE7]">
            <span className="text-[10px] font-extrabold text-[#16A34A] uppercase tracking-wider px-2 py-0.5 rounded bg-white border border-[#DCFCE7]">
              BÊN B (Bên cung cấp dịch vụ / Nhà vườn)
            </span>
            <h5 className="font-bold text-sm text-[#1E1B2E] mt-2">{providerName}</h5>
            <div className="space-y-1 text-xs text-[#4B4764] mt-1.5">
              <p><span className="text-gray-400">Số điện thoại:</span> {providerPhone}</p>
              <p><span className="text-gray-400">Địa chỉ vườn:</span> {providerAddress}</p>
              <p><span className="text-gray-400">Ngày sinh:</span> {providerDob}</p>
              <p><span className="text-gray-400">Quê quán:</span> {providerOrigin}</p>
            </div>
          </div>
        </div>
      </div>

      {/* II. THÔNG TIN GÓI DỊCH VỤ */}
      <div>
        <h4 className="text-xs font-extrabold uppercase tracking-wider text-[#6027D2] mb-3 flex items-center gap-1.5">
          <CalendarOutlined /> II. THÔNG TIN GÓI DỊCH VỤ & LỊCH TRÌNH THỰC HIỆN
        </h4>
        <div className="bg-[#FAF9FD] rounded-xl border border-[#ECE7FA] p-4 text-xs space-y-2">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <span className="text-gray-400">Gói dịch vụ:</span>{' '}
              <strong className="text-[#1E1B2E]">{orderSummary.servicePackageName || 'Chăm sóc hoa lan chuyên sâu'}</strong>
            </div>
            <div>
              <span className="text-gray-400">Thời hạn chăm sóc:</span>{' '}
              <strong className="text-[#6027D2]">{orderSummary.durationDays || 30} ngày</strong>
            </div>
            <div>
              <span className="text-gray-400">Tần suất gửi báo cáo:</span>{' '}
              <strong className="text-[#1E1B2E]">Mỗi {orderSummary.reportFrequencyDays || 7} ngày / lần</strong> (kèm ảnh & video hiện trạng)
            </div>
            <div>
              <span className="text-gray-400">Ngày hẹn lấy/tiếp nhận:</span>{' '}
              <strong className="text-[#1E1B2E]">
                {orderSummary.scheduledPickupAt ? new Date(orderSummary.scheduledPickupAt).toLocaleDateString('vi-VN') : 'Theo lịch hẹn'}
              </strong>
            </div>
          </div>
          {orderSummary.pickupAddress && (
            <div className="pt-2 border-t border-gray-100">
              <span className="text-gray-400">Địa chỉ giao nhận cây:</span>{' '}
              <strong className="text-[#1E1B2E]">{orderSummary.pickupAddress}</strong>
            </div>
          )}
        </div>
      </div>

      {/* III. DANH MỤC CÂY & ĐỊNH GIÁ BỒI THƯỜNG */}
      <div>
        <h4 className="text-xs font-extrabold uppercase tracking-wider text-[#6027D2] mb-3 flex items-center justify-between">
          <span className="flex items-center gap-1.5">
            <PictureOutlined /> III. DANH MỤC CÂY GIAO NHẬN & MỨC ĐỀN BÙ
          </span>
          <span className="text-[11px] font-semibold text-gray-500 lowercase">
            ({contractData.plants?.length || 0} chậu cây)
          </span>
        </h4>
        <div className="overflow-x-auto rounded-xl border border-[#ECE7FA]">
          <table className="w-full text-left text-xs border-collapse">
            <thead>
              <tr className="bg-[#6027D2] text-white font-semibold">
                <th className="py-2.5 px-3 w-12 text-center">STT</th>
                <th className="py-2.5 px-3">Tên chậu lan</th>
                <th className="py-2.5 px-3">Giống / Loài</th>
                <th className="py-2.5 px-3 text-right">Giá trị khai báo</th>
                <th className="py-2.5 px-3 text-right text-yellow-200">Mức đền tối đa (100%)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#ECE7FA]">
              {contractData.plants?.map((p: any, idx: number) => {
                const declared = p.declaredValue ? Number(p.declaredValue) : 0;
                // Mức đền theo luật đền thật của BE (orders/compensation-cap.ts): 100% giá khai; không khai = 2 × giá gói.
                const comp = p.isValueDeclared && declared > 0
                  ? declared
                  : 2 * Number(pricing.basePricePerPlant || 0);

                return (
                  <tr key={idx} className="hover:bg-[#F8F6FC] transition-colors">
                    <td className="py-2.5 px-3 text-center text-gray-400 font-medium">#{idx + 1}</td>
                    <td className="py-2.5 px-3 font-semibold text-[#1E1B2E]">
                      {p.name}
                      {p.initialPhotos && p.initialPhotos.length > 0 && (
                        <div className="mt-1">
                          <Image
                            src={p.initialPhotos[0]}
                            alt={p.name}
                            width={40}
                            height={40}
                            className="rounded-lg object-cover border border-gray-200"
                          />
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-gray-600 italic">
                      {p.speciesName || 'Chưa định danh'}
                    </td>
                    <td className="py-2.5 px-3 text-right font-medium text-gray-700">
                      {declared > 0 ? `${declared.toLocaleString('vi-VN')} VNĐ` : 'Không khai báo'}
                    </td>
                    <td className="py-2.5 px-3 text-right font-bold text-[#DC2626]">
                      {comp > 0 ? `${comp.toLocaleString('vi-VN')} VNĐ` : 'Theo giá gói mặc định'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* IV. CHI PHÍ DỊCH VỤ & BẢO CHỨNG ESCROW */}
      <div>
        <h4 className="text-xs font-extrabold uppercase tracking-wider text-[#6027D2] mb-3 flex items-center gap-1.5">
          <DollarOutlined /> IV. CHI PHÍ DỊCH VỤ & QUY ĐỊNH BẢO CHỨNG THANH TOÁN (ESCROW)
        </h4>
        <div className="bg-[#FAF9FD] rounded-xl border border-[#ECE7FA] p-4 text-xs space-y-2">
          <div className="flex justify-between items-center py-1">
            <span className="text-gray-500">Phí dịch vụ chăm sóc:</span>
            <span className="font-semibold text-gray-800">
              {Number(pricing.provisionalTotal || contractData.provisionalTotal || 0).toLocaleString('vi-VN')} VNĐ
            </span>
          </div>
          {pricing.customerFee != null && (
            <div className="flex justify-between items-center py-1">
              <span className="text-gray-500">Phí nền tảng (6%):</span>
              <span className="font-semibold text-gray-800">
                {Number(pricing.customerFee).toLocaleString('vi-VN')} VNĐ
              </span>
            </div>
          )}
          <div className="flex justify-between items-center py-1">
            <span className="text-gray-500">Phí vận chuyển giao nhận:</span>
            <span className="font-semibold text-gray-800">
              {Number(pricing.pickupFee || contractData.pickupFeeSnapshot || 0).toLocaleString('vi-VN')} VNĐ
            </span>
          </div>
          <div className="flex justify-between items-center py-2 border-t border-dashed border-[#ECE7FA] text-sm">
            <span className="font-bold text-[#1E1B2E]">TỔNG GIÁ TRỊ HỢP ĐỒNG:</span>
            <span className="font-extrabold text-[#6027D2] text-base">
              {Number(
                pricing.grandTotal ||
                (Number(pricing.provisionalTotal || contractData.provisionalTotal || 0) +
                 Number(pricing.pickupFee || contractData.pickupFeeSnapshot || 0))
              ).toLocaleString('vi-VN')}{' '}
              VNĐ
            </span>
          </div>
          <div className="p-2.5 bg-blue-50/70 rounded-lg border border-blue-100 text-[11px] text-blue-800 flex items-start gap-2 mt-2">
            <SafetyCertificateFilled className="text-blue-600 mt-0.5 text-xs flex-shrink-0" />
            <span>
              <strong>Cơ chế bảo vệ LanCare Escrow:</strong> Toàn bộ tiền đơn được LanCare Hub tạm giữ. Nhà vườn chỉ được chi sau khi đơn hoàn tất và qua 3 ngày đối soát; phí lấy cây đang bị Khách hàng khiếu nại được giữ tới khi Ban quản trị phán quyết.
            </span>
          </div>
        </div>
      </div>

      {/* V. CHÍNH SÁCH BỒI THƯỜNG 100% */}
      <div>
        <h4 className="text-xs font-extrabold uppercase tracking-wider text-[#6027D2] mb-3 flex items-center gap-1.5">
          <SafetyCertificateFilled /> V. CHÍNH SÁCH BỒI THƯỜNG THIỆT HẠI (TỐI ĐA 100%)
        </h4>
        <div className="p-4 bg-[#FAF8FE] border border-[#ECE7FA] rounded-xl space-y-3">
          <p className="text-xs text-[#1E1B2E] font-semibold">
            Mức bồi thường: <span className="text-[#6027D2]">tối đa 100% giá trị khai báo của cây</span> (cây không khai giá: tối đa 2 lần giá gói), đã được hai bên thống nhất tại thời điểm ký hợp đồng.
          </p>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs text-[#4B4764]">
            <div className="bg-white p-3 rounded-lg border border-[#ECE7FA]">
              <p className="font-bold text-[#1E1B2E] mb-1">Trong quá trình chăm sóc:</p>
              <ul className="list-disc list-inside space-y-0.5 text-[11.5px]">
                {careConditions.map((c) => <li key={c}>{c}</li>)}
              </ul>
            </div>
            <div className="bg-white p-3 rounded-lg border border-[#ECE7FA]">
              <p className="font-bold text-[#1E1B2E] mb-1">Trong quá trình vận chuyển:</p>
              <ul className="list-disc list-inside space-y-0.5 text-[11.5px]">
                {transportConditions.map((c) => <li key={c}>{c}</li>)}
              </ul>
            </div>
          </div>
        </div>
      </div>

      {/* VI. ĐIỀU KHOẢN HỢP ĐỒNG */}
      <div>
        <h4 className="text-xs font-extrabold uppercase tracking-wider text-[#6027D2] mb-3 flex items-center gap-1.5">
          <AuditOutlined /> VI. CÁC ĐIỀU KHOẢN THỎA THUẬN CHUNG
        </h4>
        <div className="space-y-2.5 bg-gray-50/70 p-4 rounded-xl border border-gray-100 text-xs text-gray-700 leading-relaxed">
          {clausesToRender.map((clause: string, cIdx: number) => (
            <p key={cIdx} className="text-[11.5px]">
              <strong>{clause.split(':')[0]}:</strong>{clause.includes(':') ? clause.substring(clause.indexOf(':') + 1) : clause}
            </p>
          ))}
        </div>
      </div>

      {/* VII. CHỮ KÝ ĐIỆN TỬ */}
      <div>
        <h4 className="text-xs font-extrabold uppercase tracking-wider text-[#6027D2] mb-3 flex items-center gap-1.5">
          <FormOutlined /> VII. XÁC NHẬN CHỮ KÝ ĐIỆN TỬ CỦA HAI BÊN
        </h4>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-center">
          {/* Chữ ký Bên A */}
          <div className={`p-4 rounded-xl border-2 transition-all ${
            isCustomerSigned ? 'bg-[#F0FDF4] border-[#16A34A]/50' : 'bg-gray-50 border-gray-200'
          }`}>
            <p className="text-xs font-bold text-[#6027D2] uppercase tracking-wider">ĐẠI DIỆN BÊN A (KHÁCH HÀNG)</p>
            <p className="text-sm font-semibold text-[#1E1B2E] mt-2 mb-3">
              {customerSig?.signerName || customerName}
            </p>
            {isCustomerSigned ? (
              <div className="space-y-1">
                <Tag color="green" className="font-extrabold px-3 py-1 text-xs uppercase tracking-wide">
                  ✓ ĐÃ KÝ ĐIỆN TỬ
                </Tag>
                <p className="text-[10px] text-gray-400 mt-1">
                  Ký lúc: {customerSig?.signedAt ? new Date(customerSig.signedAt).toLocaleString('vi-VN') : 'Đã ghi nhận'}
                </p>
              </div>
            ) : (
              <Tag color="default" className="text-xs italic py-0.5">
                Đang chờ Bên A ký điện tử
              </Tag>
            )}
          </div>

          {/* Chữ ký Bên B */}
          <div className={`p-4 rounded-xl border-2 transition-all ${
            isProviderSigned ? 'bg-[#F0FDF4] border-[#16A34A]/50' : 'bg-gray-50 border-gray-200'
          }`}>
            <p className="text-xs font-bold text-[#16A34A] uppercase tracking-wider">ĐẠI DIỆN BÊN B (NHÀ VƯỜN)</p>
            <p className="text-sm font-semibold text-[#1E1B2E] mt-2 mb-3">
              {providerSig?.signerName || providerName}
            </p>
            {isProviderSigned ? (
              <div className="space-y-1">
                <Tag color="green" className="font-extrabold px-3 py-1 text-xs uppercase tracking-wide">
                  ✓ ĐÃ KÝ ĐIỆN TỬ
                </Tag>
                <p className="text-[10px] text-gray-400 mt-1">
                  {providerSig?.signedAt
                    ? `Ký lúc: ${new Date(providerSig.signedAt).toLocaleString('vi-VN')}`
                    : 'Đã ký hợp đồng điện tử'}
                </p>
              </div>
            ) : (
              <Tag color="warning" className="text-xs font-medium py-0.5">
                Chưa ký điện tử
              </Tag>
            )}
          </div>
        </div>
      </div>

      {/* Phụ lục – Lộ trình chăm sóc: đơn có gói chi tiết (Điều 1 do BE trả đã trỏ sang đây), đặt sau chữ ký như bản HTML của BE */}
      <CarePlanAppendix plan={contractData.carePlan} />

      <div className="text-center pt-2 text-[11px] text-gray-400 border-t border-gray-100">
        Hợp đồng điện tử này được tạo lập và bảo chứng an toàn bởi Hệ thống LanCare Hub theo quy định của pháp luật Việt Nam.
      </div>
    </div>
  );
}
