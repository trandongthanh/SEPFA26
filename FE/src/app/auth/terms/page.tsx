'use client';

import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  CameraOutlined,
  WarningOutlined,
  CreditCardOutlined,
  AuditOutlined,
  SafetyCertificateOutlined,
} from '@ant-design/icons';
import LegalDocumentLayout, { DocumentSection } from '@/features/auth/components/LegalDocumentLayout';
import { useAgreementStore } from '@/stores/agreement.store';
import { legalDocumentsApi, type LegalDocumentView } from '@/lib/legal-documents.api';
import {
  formatLegalUpdatedAt,
  mapLegalSectionsToLayout,
} from '@/features/legal-documents/renderLegalSection';

const termsSections: DocumentSection[] = [
  {
    id: 'section-1',
    title: '1. Vai trò của Nền tảng',
    icon: <SafetyCertificateOutlined className="text-[#6027D2]" />,
    rawText:
      'LanCare Hub hoạt động như một nền tảng kết nối giữa người sở hữu hoa lan (Khách hàng) và các chuyên gia/nhà vườn chăm sóc lan (Nhà cung cấp dịch vụ). Chúng tôi cung cấp hạ tầng công nghệ để tạo điều kiện thuận lợi cho việc đặt lịch, thanh toán và theo dõi quá trình chăm sóc. Chúng tôi không trực tiếp cung cấp dịch vụ chăm sóc cây trồng và không phải là một bên trong hợp đồng dịch vụ giữa Khách hàng và Nhà cung cấp, trừ khi được nêu rõ khác đi.',
    content: (
      <>
        <p>
          LanCare Hub hoạt động như một nền tảng kết nối giữa người sở hữu hoa lan
          (Khách hàng) và các chuyên gia/nhà vườn chăm sóc lan (Nhà cung cấp dịch vụ). Chúng tôi cung
          cấp hạ tầng công nghệ để tạo điều kiện thuận lợi cho việc đặt lịch, thanh toán và theo dõi
          quá trình chăm sóc.
        </p>
        <p>
          Chúng tôi không trực tiếp cung cấp dịch vụ chăm sóc cây trồng và không phải là một bên trong
          hợp đồng dịch vụ giữa Khách hàng và Nhà cung cấp, trừ khi được nêu rõ khác đi.
        </p>
      </>
    ),
  },
  {
    id: 'section-2',
    title: '2. Trách nhiệm của Khách hàng',
    rawText:
      'Cung cấp thông tin chính xác, đầy đủ về tình trạng hiện tại của cây lan trước khi bàn giao. Đảm bảo quyền sở hữu hợp pháp đối với cây lan được gửi chăm sóc. Thanh toán đầy đủ và đúng hạn các khoản phí dịch vụ theo quy định. Phối hợp kịp thời với Nhà vườn khi có yêu cầu xác nhận các quyết định chăm sóc quan trọng.',
    content: (
      <ul className="list-disc pl-5 space-y-1.5">
        <li>Cung cấp thông tin chính xác, đầy đủ về tình trạng hiện tại của cây lan trước khi bàn giao.</li>
        <li>Đảm bảo quyền sở hữu hợp pháp đối với cây lan được gửi chăm sóc.</li>
        <li>Thanh toán đầy đủ và đúng hạn các khoản phí dịch vụ theo quy định.</li>
        <li>Phối hợp kịp thời với Nhà vườn khi có yêu cầu xác nhận các quyết định chăm sóc quan trọng.</li>
      </ul>
    ),
  },
  {
    id: 'section-3',
    title: '3. Trách nhiệm của Nhà vườn',
    rawText:
      'Cung cấp dịch vụ chăm sóc với chất lượng tốt nhất, đúng theo tiêu chuẩn đã cam kết trên nền tảng. Bảo quản tài sản (cây lan) của khách hàng cẩn thận trong suốt quá trình chăm sóc. Cập nhật báo cáo tình trạng thường xuyên và trung thực qua hệ thống của LanCare Hub. Bảo mật thông tin của khách hàng theo quy định của pháp luật.',
    content: (
      <ul className="list-disc pl-5 space-y-1.5">
        <li>Cung cấp dịch vụ chăm sóc với chất lượng tốt nhất, đúng theo tiêu chuẩn đã cam kết trên nền tảng.</li>
        <li>Bảo quản tài sản (cây lan) của khách hàng cẩn thận trong suốt quá trình chăm sóc.</li>
        <li>Cập nhật báo cáo tình trạng thường xuyên và trung thực qua hệ thống của LanCare Hub.</li>
        <li>Bảo mật thông tin của khách hàng theo quy định của pháp luật.</li>
      </ul>
    ),
  },
  {
    id: 'section-4',
    title: '4. Yêu cầu bắt buộc về Hình ảnh',
    icon: <CameraOutlined className="text-emerald-600" />,
    rawText:
      'Để đảm bảo tính minh bạch và làm căn cứ giải quyết tranh chấp (nếu có), các bên BẮT BUỘC chụp và tải lên hình ảnh tình trạng cây ở các bước nhận cây, báo cáo định kỳ và trả cây: Quy chuẩn hình ảnh hợp lệ: Chụp rõ toàn bộ cây, bao gồm cả chậu và giá thể. Chụp cận cảnh bộ phận được đánh giá Xấu (lá, thân/giả hành, rễ). Ảnh nhận cây hoặc ảnh khi hủy đơn tại nhà khách phải chụp cách địa chỉ nhận cây không quá 500 m. Ảnh báo cáo định kỳ phải thấy mã kỳ do hệ thống cấp, viết cạnh thẻ chậu. Ảnh rõ nét, đủ ánh sáng.',
    content: (
      <div className="space-y-3">
        <p>
          Để đảm bảo tính minh bạch và làm căn cứ giải quyết tranh chấp (nếu có), các bên{' '}
          <strong className="text-[#1E1B2E]">BẮT BUỘC</strong> chụp và tải lên hình ảnh tình trạng
          cây ở các bước nhận cây, báo cáo định kỳ và trả cây:
        </p>
        <div className="p-4 rounded-xl bg-[#F6F4FC] border border-[#ECE7FA]">
          <h4 className="text-[13px] font-bold text-[#1E1B2E] mb-2">Quy chuẩn hình ảnh hợp lệ:</h4>
          <ul className="list-disc pl-5 space-y-1 text-[#4A4660]">
            <li>Chụp rõ toàn bộ cây, bao gồm cả chậu và giá thể.</li>
            <li>Chụp cận cảnh bộ phận được đánh giá Xấu (lá, thân/giả hành, rễ).</li>
            <li>Ảnh nhận cây hoặc ảnh khi hủy đơn tại nhà khách phải chụp cách địa chỉ nhận cây không quá 500 m.</li>
            <li>Ảnh báo cáo định kỳ phải thấy mã kỳ do hệ thống cấp, viết cạnh thẻ chậu.</li>
            <li>Ảnh rõ nét, đủ ánh sáng.</li>
          </ul>
        </div>
      </div>
    ),
  },
  {
    id: 'section-5',
    title: '5. Quy trình nhận cây / trả cây',
    rawText:
      'Nhận cây (Check-in): Nhà vườn bắt đầu nhận cây từ 3 giờ trước giờ hẹn, tại địa chỉ hẹn, đánh giá từng chậu (lá, thân/giả hành, rễ) và chốt biên bản nhận cây kèm hình ảnh chụp tại chỗ. Khách hàng có 2 giờ để đồng ý hoặc không đồng ý biên bản (tính từ giờ hẹn nếu biên bản được gửi sớm hơn). Sau khi khách đồng ý, Nhà vườn nộp tiền bảo đảm trong 2 giờ; dịch vụ chăm sóc chính thức bắt đầu khi hệ thống nhận đủ tiền bảo đảm. Trả cây (Check-out): Nhà vườn giao lại cây kèm hình ảnh minh chứng. Khách hàng xác nhận đã nhận lại cây hoặc mở tranh chấp trong 48 giờ; quá hạn mà khách không phản hồi thì đơn tự hoàn tất.',
    content: (
      <div className="space-y-2">
        <p>
          <strong className="text-[#1E1B2E]">Nhận cây (Check-in):</strong> Nhà vườn bắt đầu nhận cây từ
          3 giờ trước giờ hẹn, tại địa chỉ hẹn, đánh giá từng chậu (lá, thân/giả hành, rễ) và chốt biên
          bản nhận cây kèm hình ảnh chụp tại chỗ. Khách hàng có{' '}
          <strong className="text-[#1E1B2E]">2 giờ</strong> để đồng ý hoặc không đồng ý biên bản (tính
          từ giờ hẹn nếu biên bản được gửi sớm hơn). Sau khi khách đồng ý, Nhà vườn nộp tiền bảo đảm
          trong 2 giờ; dịch vụ chăm sóc chính thức bắt đầu khi hệ thống nhận đủ tiền bảo đảm.
        </p>
        <p>
          <strong className="text-[#1E1B2E]">Trả cây (Check-out):</strong> Nhà vườn giao lại cây kèm
          hình ảnh minh chứng. Khách hàng xác nhận đã nhận lại cây hoặc mở tranh chấp trong{' '}
          <strong className="text-[#1E1B2E]">48 giờ</strong>; quá hạn mà khách không phản hồi thì đơn tự
          hoàn tất.
        </p>
      </div>
    ),
  },
  {
    id: 'section-6',
    title: '6. Gắn cờ "Rủi ro cao"',
    icon: <WarningOutlined className="text-amber-500" />,
    rawText:
      'Khi nhận cây, Nhà vườn đánh giá Lá, Thân/giả hành và Rễ của từng chậu; bộ phận bị đánh giá Xấu được gắn cờ rủi ro kèm ảnh cận cảnh và ghi vào biên bản nhận cây. Khách hàng xem biên bản trước khi đồng ý và được giữ lại các chậu bị gắn cờ. Bộ phận đã ghi cờ rủi ro không tính là lỗi của Nhà vườn; cây chết, cây thất lạc và các bộ phận khác vẫn xử lý theo hợp đồng.',
    content: (
      <div className="p-4 rounded-xl bg-amber-50/70 border border-amber-200/80 text-amber-900">
        <p>
          Khi nhận cây, Nhà vườn đánh giá Lá, Thân/giả hành và Rễ của từng chậu; bộ phận bị đánh giá Xấu
          được gắn cờ rủi ro kèm ảnh cận cảnh và ghi vào biên bản nhận cây. Khách hàng xem biên bản trước
          khi đồng ý và được giữ lại các chậu bị gắn cờ. Bộ phận đã ghi cờ rủi ro không tính là lỗi của Nhà
          vườn; cây chết, cây thất lạc và các bộ phận khác vẫn xử lý theo hợp đồng.
        </p>
      </div>
    ),
  },
  {
    id: 'section-7',
    title: '7. Báo cáo chăm sóc',
    rawText:
      'Nhà vườn có trách nhiệm cập nhật nhật ký chăm sóc định kỳ (tưới nước, bón phân, phòng trừ sâu bệnh) kèm hình ảnh thực tế theo gói dịch vụ mà khách hàng đã đăng ký.',
    content: (
      <p>
        Nhà vườn có trách nhiệm cập nhật nhật ký chăm sóc định kỳ (tưới nước, bón phân, phòng trừ sâu
        bệnh) kèm hình ảnh thực tế theo gói dịch vụ mà khách hàng đã đăng ký.
      </p>
    ),
  },
  {
    id: 'section-8',
    title: '8. Dịch vụ phát sinh',
    rawText:
      'Mọi dịch vụ phát sinh ngoài gói ban đầu (thay chậu, xử lý thuốc đặc trị, giá thể mới) phải được tạo yêu cầu trên hệ thống và được Khách hàng phê duyệt trước khi thực hiện.',
    content: (
      <p>
        Mọi dịch vụ phát sinh ngoài gói ban đầu (thay chậu, xử lý thuốc đặc trị, giá thể mới) phải
        được tạo yêu cầu trên hệ thống và được Khách hàng phê duyệt trước khi thực hiện.
      </p>
    ),
  },
  {
    id: 'section-9',
    title: '9. Thanh toán',
    icon: <CreditCardOutlined className="text-[#6027D2]" />,
    rawText:
      'Khách hàng thanh toán trước 100% giá trị đơn bằng mã VietQR, hệ thống xác nhận tiền qua SePay. LanCare Hub giữ khoản tiền này và chỉ chi cho Nhà vườn sau khi đơn kết thúc.',
    content: (
      <p>
        Khách hàng thanh toán trước 100% giá trị đơn bằng mã VietQR, hệ thống xác nhận tiền qua SePay. LanCare Hub giữ khoản tiền này và chỉ chi cho Nhà vườn sau khi đơn kết thúc.
      </p>
    ),
  },
  {
    id: 'section-10',
    title: '10. Phí nền tảng',
    rawText:
      'Khách hàng trả thêm 6% trên giá gói. Nhà vườn chịu 12% trên giá gói, trừ khi nhận tiền. Phí lấy cây không tính phí nền tảng. Dịch vụ phát sinh áp dụng cùng mức phí.',
    content: (
      <p>
        Khách hàng trả thêm <strong className="text-[#1E1B2E]">6%</strong> trên giá gói. Nhà vườn chịu{' '}
        <strong className="text-[#1E1B2E]">12%</strong> trên giá gói, trừ khi nhận tiền. Phí lấy cây không tính phí
        nền tảng. Dịch vụ phát sinh áp dụng cùng mức phí.
      </p>
    ),
  },
  {
    id: 'section-11',
    title: '11. Chính sách Hoàn tiền',
    rawText:
      'Khách hàng được hoàn 100% nếu hủy sớm hơn 3 giờ trước giờ hẹn lấy cây, hoặc nếu Nhà vườn không tới lấy cây hay tự hủy đơn. Nhà vườn được giữ phí lấy cây nếu Khách hàng hủy trong 3 giờ cuối, vắng mặt, không giao cây, hoặc nếu Nhà vườn từ chối toàn bộ cây và có đủ bằng chứng. Khi nhận cây về sớm, Khách hàng được hoàn phần tiền của những ngày chưa chăm.',
    content: (
      <p>
        Khách hàng được hoàn 100% nếu hủy sớm hơn 3 giờ trước giờ hẹn lấy cây, hoặc nếu Nhà vườn không tới lấy cây hay tự hủy đơn. Nhà vườn được giữ phí lấy cây nếu Khách hàng hủy trong 3 giờ cuối, vắng mặt, không giao cây, hoặc nếu Nhà vườn từ chối toàn bộ cây và có đủ bằng chứng. Khi nhận cây về sớm, Khách hàng được hoàn phần tiền của những ngày chưa chăm.
      </p>
    ),
  },
  {
    id: 'section-12',
    title: '12. Giải quyết Tranh chấp dựa trên Bằng chứng Kỹ thuật số',
    icon: <AuditOutlined className="text-[#6027D2]" />,
    rawText:
      'Trong trường hợp xảy ra tranh chấp giữa Khách hàng và Nhà vườn (ví dụ: cây bị hỏng, chết, hoặc không đúng tình trạng ban đầu), LanCare Hub sẽ đóng vai trò trung gian hòa giải. Nguyên tắc cốt lõi: Mọi quyết định phân xử của Ban Quản Trị LanCare Hub sẽ chỉ dựa trên các bằng chứng kỹ thuật số được ghi nhận hợp lệ trên hệ thống (Hình ảnh nhận cây/trả cây, Báo cáo định kỳ, Tin nhắn nội bộ ứng dụng). Bất kỳ thỏa thuận hoặc bằng chứng nào nằm ngoài nền tảng (Zalo, gọi điện, tin nhắn SMS) sẽ KHÔNG được công nhận làm căn cứ giải quyết tranh chấp.',
    content: (
      <div className="space-y-3">
        <p>
          Trong trường hợp xảy ra tranh chấp giữa Khách hàng và Nhà vườn (ví dụ: cây bị hỏng, chết,
          hoặc không đúng tình trạng ban đầu), LanCare Hub sẽ đóng vai trò trung gian hòa giải.
        </p>
        <div className="p-4 rounded-xl bg-[#F6F4FC] border border-[#ECE7FA]">
          <h4 className="text-[13px] font-bold text-[#1E1B2E] mb-1">Nguyên tắc cốt lõi:</h4>
          <p className="text-[#4A4660]">
            Mọi quyết định phân xử của Ban Quản Trị LanCare Hub sẽ{' '}
            <strong className="text-[#1E1B2E]">chỉ dựa trên các bằng chứng kỹ thuật số</strong> được
            ghi nhận hợp lệ trên hệ thống (Hình ảnh nhận cây/trả cây, Báo cáo định kỳ, Tin nhắn nội
            bộ ứng dụng). Bất kỳ thỏa thuận hoặc bằng chứng nào nằm ngoài nền tảng (Zalo, gọi điện, tin
            nhắn SMS) sẽ <strong className="text-[#1E1B2E]">KHÔNG</strong> được công nhận làm căn cứ
            giải quyết tranh chấp.
          </p>
        </div>
      </div>
    ),
  },
];

export default function TermsPage() {
  const router = useRouter();
  const termsAgreed = useAgreementStore((s) => s.termsAgreed);
  const privacyAgreed = useAgreementStore((s) => s.privacyAgreed);
  const setTermsAgreed = useAgreementStore((s) => s.setTermsAgreed);
  const [doc, setDoc] = useState<LegalDocumentView | null>(null);

  useEffect(() => {
    let active = true;
    legalDocumentsApi
      .getPublic('TERMS')
      .then((res) => {
        if (active && res && res.sections.length > 0) setDoc(res);
      })
      .catch(() => {
        // Giữ nội dung mặc định nếu API tạm gián đoạn
      });
    return () => {
      active = false;
    };
  }, []);

  const sections = useMemo(
    () => (doc ? mapLegalSectionsToLayout(doc.sections) : termsSections),
    [doc],
  );

  const handleAgree = () => {
    setTermsAgreed(true);
    // Luồng chuyển trang: nếu chưa đồng ý Chính sách bảo mật thì chuyển sang đó, nếu đã xong cả 2 thì về Đăng ký
    if (!privacyAgreed) {
      router.push('/auth/privacy');
    } else {
      router.push('/auth/register');
    }
  };

  const handleBack = () => {
    router.push('/auth/register');
  };

  return (
    <LegalDocumentLayout
      title={doc?.title || 'Điều khoản dịch vụ'}
      lastUpdated={doc ? formatLegalUpdatedAt(doc.updatedAt) : 'Cập nhật lần cuối: 24 Tháng 10, 2023'}
      intro={
        doc ? (
          doc.intro ? <p className="whitespace-pre-line">{doc.intro}</p> : undefined
        ) : (
          <p>
            Chào mừng bạn đến với LanCare Hub. Vui lòng đọc kỹ các Điều khoản Dịch vụ này trước khi sử
            dụng nền tảng của chúng tôi. Việc bạn truy cập và sử dụng dịch vụ đồng nghĩa với việc bạn đã
            chấp nhận và đồng ý tuân thủ các điều khoản này.
          </p>
        )
      }
      sections={sections}
      checkboxLabel="Tôi xác nhận rằng tôi đã đọc, hiểu rõ và đồng ý với tất cả các Điều khoản dịch vụ được nêu trong tài liệu này."
      buttonLabel="Tôi đã đọc và đồng ý"
      initialChecked={termsAgreed}
      onAgree={handleAgree}
      onBack={handleBack}
      onCheckboxChange={setTermsAgreed}
    />
  );
}
