export const LEGAL_DOCUMENT_TYPES = ['TERMS', 'PRIVACY'] as const;
export type LegalDocumentType = (typeof LEGAL_DOCUMENT_TYPES)[number];

export const LEGAL_HIGHLIGHT_VARIANTS = ['NONE', 'INFO', 'WARNING'] as const;
export type LegalHighlightVariant = (typeof LEGAL_HIGHLIGHT_VARIANTS)[number];

export const LEGAL_ICON_KEYS = [
  'safety-certificate',
  'camera',
  'warning',
  'credit-card',
  'audit',
  'safety',
  'database',
  'share',
  'lock',
  'file-protect',
  'info',
] as const;
export type LegalIconKey = (typeof LEGAL_ICON_KEYS)[number];

export interface DefaultLegalSectionSeed {
  title: string;
  content: string;
  iconKey: LegalIconKey | null;
  highlightVariant: LegalHighlightVariant;
  sortOrder: number;
  isActive: boolean;
}

export interface DefaultLegalDocumentSeed {
  type: LegalDocumentType;
  title: string;
  intro: string | null;
  sections: DefaultLegalSectionSeed[];
}

export const DEFAULT_LEGAL_DOCUMENTS: Record<
  LegalDocumentType,
  DefaultLegalDocumentSeed
> = {
  TERMS: {
    type: 'TERMS',
    title: 'Điều khoản dịch vụ',
    intro:
      'Chào mừng bạn đến với LanCare Hub. Vui lòng đọc kỹ các Điều khoản Dịch vụ này trước khi sử dụng nền tảng của chúng tôi. Việc bạn truy cập và sử dụng dịch vụ đồng nghĩa với việc bạn đã chấp nhận và đồng ý tuân thủ các điều khoản này.',
    sections: [
      {
        title: '1. Vai trò của Nền tảng (Marketplace)',
        content:
          'LanCare Hub hoạt động như một nền tảng kết nối (marketplace) giữa người sở hữu hoa lan (Khách hàng) và các chuyên gia/nhà vườn chăm sóc lan (Nhà cung cấp dịch vụ). Chúng tôi cung cấp hạ tầng công nghệ để tạo điều kiện thuận lợi cho việc đặt lịch, thanh toán và theo dõi quá trình chăm sóc.\n\n' +
          'Chúng tôi không trực tiếp cung cấp dịch vụ chăm sóc cây trồng và không phải là một bên trong hợp đồng dịch vụ giữa Khách hàng và Nhà cung cấp, trừ khi được nêu rõ khác đi.',
        iconKey: 'safety-certificate',
        highlightVariant: 'NONE',
        sortOrder: 1,
        isActive: true,
      },
      {
        title: '2. Trách nhiệm của Khách hàng',
        content:
          '- Cung cấp thông tin chính xác, đầy đủ về tình trạng hiện tại của cây lan trước khi bàn giao.\n' +
          '- Đảm bảo quyền sở hữu hợp pháp đối với cây lan được gửi chăm sóc.\n' +
          '- Thanh toán đầy đủ và đúng hạn các khoản phí dịch vụ theo quy định.\n' +
          '- Phối hợp kịp thời với Nhà vườn khi có yêu cầu xác nhận các quyết định chăm sóc quan trọng.',
        iconKey: null,
        highlightVariant: 'NONE',
        sortOrder: 2,
        isActive: true,
      },
      {
        title: '3. Trách nhiệm của Nhà vườn (Provider)',
        content:
          '- Cung cấp dịch vụ chăm sóc với chất lượng tốt nhất, đúng theo tiêu chuẩn đã cam kết trên nền tảng.\n' +
          '- Bảo quản tài sản (cây lan) của khách hàng cẩn thận trong suốt quá trình chăm sóc.\n' +
          '- Cập nhật báo cáo tình trạng thường xuyên và trung thực qua hệ thống của LanCare Hub.\n' +
          '- Bảo mật thông tin của khách hàng theo quy định của pháp luật.',
        iconKey: null,
        highlightVariant: 'NONE',
        sortOrder: 3,
        isActive: true,
      },
      {
        title: '4. Yêu cầu bắt buộc về Hình ảnh',
        content:
          'Để đảm bảo tính minh bạch và làm căn cứ giải quyết tranh chấp (nếu có), các bên **BẮT BUỘC** chụp và tải lên hình ảnh tình trạng cây ở các bước nhận cây, báo cáo định kỳ và trả cây:\n\n' +
          '> **Quy chuẩn hình ảnh hợp lệ:**\n' +
          '> - Chụp rõ toàn bộ cây, bao gồm cả chậu và giá thể.\n' +
          '> - Chụp cận cảnh bộ phận được đánh giá Xấu (lá, thân/giả hành, rễ).\n' +
          '> - Ảnh nhận cây hoặc ảnh khi hủy đơn tại nhà khách phải chụp cách địa chỉ nhận cây không quá 500 m.\n' +
          '> - Ảnh báo cáo định kỳ phải thấy mã kỳ do hệ thống cấp, viết cạnh thẻ chậu.\n' +
          '> - Ảnh rõ nét, đủ ánh sáng.',
        iconKey: 'camera',
        highlightVariant: 'NONE',
        sortOrder: 4,
        isActive: true,
      },
      {
        title: '5. Quy trình Check-in / Check-out',
        content:
          '**Nhận cây (Check-in):** Nhà vườn bắt đầu nhận cây từ 3 giờ trước giờ hẹn, tại địa chỉ hẹn, đánh giá từng chậu (lá, thân/giả hành, rễ) và chốt biên bản nhận cây kèm hình ảnh chụp tại chỗ. Khách hàng có **2 giờ** để đồng ý hoặc không đồng ý biên bản (tính từ giờ hẹn nếu biên bản được gửi sớm hơn). Sau khi khách đồng ý, Nhà vườn nộp tiền bảo đảm trong 2 giờ; dịch vụ chăm sóc chính thức bắt đầu khi hệ thống nhận đủ tiền bảo đảm.\n\n' +
          '**Trả cây (Check-out):** Nhà vườn giao lại cây kèm hình ảnh minh chứng. Khách hàng xác nhận đã nhận lại cây hoặc mở tranh chấp trong **48 giờ**; quá hạn mà khách không phản hồi thì đơn tự hoàn tất.',
        iconKey: null,
        highlightVariant: 'NONE',
        sortOrder: 5,
        isActive: true,
      },
      {
        title: '6. Gắn cờ "Rủi ro cao" (High Risk Flag)',
        content:
          'Khi nhận cây, Nhà vườn đánh giá Lá, Thân/giả hành và Rễ của từng chậu; bộ phận bị đánh giá Xấu được gắn cờ rủi ro kèm ảnh cận cảnh và ghi vào biên bản nhận cây. Khách hàng xem biên bản trước khi đồng ý và được giữ lại các chậu bị gắn cờ. Bộ phận đã ghi cờ rủi ro không tính là lỗi của Nhà vườn; cây chết, cây thất lạc và các bộ phận khác vẫn xử lý theo hợp đồng.',
        iconKey: 'warning',
        highlightVariant: 'WARNING',
        sortOrder: 6,
        isActive: true,
      },
      {
        title: '7. Báo cáo chăm sóc',
        content:
          'Nhà vườn có trách nhiệm cập nhật nhật ký chăm sóc định kỳ (tưới nước, bón phân, phòng trừ sâu bệnh) kèm hình ảnh thực tế theo gói dịch vụ mà khách hàng đã đăng ký.',
        iconKey: null,
        highlightVariant: 'NONE',
        sortOrder: 7,
        isActive: true,
      },
      {
        title: '8. Dịch vụ phát sinh (Add-ons)',
        content:
          'Mọi dịch vụ phát sinh ngoài gói ban đầu (thay chậu, xử lý thuốc đặc trị, giá thể mới) phải được tạo yêu cầu trên hệ thống và được Khách hàng phê duyệt trước khi thực hiện.',
        iconKey: null,
        highlightVariant: 'NONE',
        sortOrder: 8,
        isActive: true,
      },
      {
        title: '9. Thanh toán',
        content:
          'Khách hàng thanh toán trước 100% giá trị đơn bằng mã VietQR, hệ thống xác nhận tiền qua SePay. LanCare Hub giữ khoản tiền này và chỉ chi cho Nhà vườn sau khi đơn kết thúc.',
        iconKey: 'credit-card',
        highlightVariant: 'NONE',
        sortOrder: 9,
        isActive: true,
      },
      {
        title: '10. Phí nền tảng (Platform Fee)',
        content:
          'Khách hàng trả thêm **6%** trên giá gói. Nhà vườn chịu **12%** trên giá gói, trừ khi nhận tiền. Phí lấy cây không tính phí nền tảng. Dịch vụ phát sinh áp dụng cùng mức phí.',
        iconKey: null,
        highlightVariant: 'NONE',
        sortOrder: 10,
        isActive: true,
      },
      {
        title: '11. Chính sách Hoàn tiền',
        content:
          'Khách hàng được hoàn 100% nếu hủy sớm hơn 3 giờ trước giờ hẹn lấy cây, hoặc nếu Nhà vườn không tới lấy cây hay tự hủy đơn. Nhà vườn được giữ phí lấy cây nếu Khách hàng hủy trong 3 giờ cuối, vắng mặt, không giao cây, hoặc nếu Nhà vườn từ chối toàn bộ cây và có đủ bằng chứng. Khi nhận cây về sớm, Khách hàng được hoàn phần tiền của những ngày chưa chăm.',
        iconKey: null,
        highlightVariant: 'NONE',
        sortOrder: 11,
        isActive: true,
      },
      {
        title: '12. Giải quyết Tranh chấp dựa trên Bằng chứng Kỹ thuật số',
        content:
          'Trong trường hợp xảy ra tranh chấp giữa Khách hàng và Nhà vườn (ví dụ: cây bị hỏng, chết, hoặc không đúng tình trạng ban đầu), LanCare Hub sẽ đóng vai trò trung gian hòa giải.\n\n' +
          '> **Nguyên tắc cốt lõi:**\n' +
          '> Mọi quyết định phân xử của Ban Quản Trị LanCare Hub sẽ **chỉ dựa trên các bằng chứng kỹ thuật số** được ghi nhận hợp lệ trên hệ thống (Hình ảnh Check-in/Check-out, Báo cáo định kỳ, Tin nhắn nội bộ ứng dụng). Bất kỳ thỏa thuận hoặc bằng chứng nào nằm ngoài nền tảng (Zalo, gọi điện, tin nhắn SMS) sẽ **KHÔNG** được công nhận làm căn cứ giải quyết tranh chấp.',
        iconKey: 'audit',
        highlightVariant: 'NONE',
        sortOrder: 12,
        isActive: true,
      },
    ],
  },
  PRIVACY: {
    type: 'PRIVACY',
    title: 'Chính sách bảo mật',
    intro: null,
    sections: [
      {
        title: '1. Mục đích thu thập thông tin',
        content:
          'LanCare Hub thu thập thông tin cá nhân của người dùng nhằm mục đích cung cấp, duy trì, và cải thiện chất lượng dịch vụ kết nối giữa Khách hàng và Nhà vườn/Chuyên gia chăm sóc lan. Việc thu thập này giúp chúng tôi cá nhân hóa trải nghiệm, xử lý giao dịch an toàn và hỗ trợ giải quyết tranh chấp.',
        iconKey: 'safety',
        highlightVariant: 'NONE',
        sortOrder: 1,
        isActive: true,
      },
      {
        title: '2. Phạm vi thu thập (Dữ liệu thu thập)',
        content:
          '- **Thông tin tài khoản:** Họ tên, số điện thoại, địa chỉ email, địa chỉ liên hệ.\n' +
          '- **Thông tin Nhà cung cấp (Provider):** Họ tên, ngày sinh, quê quán của người đại diện (không thu số CCCD hay ảnh giấy tờ), tài khoản ngân hàng nhận tiền, chứng chỉ chuyên môn, hình ảnh vườn lan, địa chỉ kinh doanh.\n' +
          '- **Dữ liệu dịch vụ (Booking evidence):** Hình ảnh tình trạng cây lan trước và sau khi chăm sóc, ghi chú dịch vụ, lịch sử đặt lịch.\n' +
          '- **Dữ liệu thanh toán:** Mã giao dịch (Transaction codes), lịch sử thanh toán. **Lưu ý: Chúng tôi tuyệt đối KHÔNG lưu trữ thông tin thẻ ngân hàng của người dùng.**',
        iconKey: 'database',
        highlightVariant: 'NONE',
        sortOrder: 2,
        isActive: true,
      },
      {
        title: '3. Sử dụng thông tin (Data usage)',
        content:
          'Thông tin thu thập được sử dụng cho các mục đích cụ thể sau:\n\n' +
          '- **Xác thực (Verification):** Xác minh danh tính người dùng và đánh giá năng lực của chuyên gia/nhà vườn.\n' +
          '- **Vận hành dịch vụ (Booking):** Điều phối, sắp xếp lịch chăm sóc và cập nhật tiến độ công việc.\n' +
          '- **Giải quyết tranh chấp (Disputes):** Sử dụng dữ liệu bằng chứng (hình ảnh, ghi chú) để xử lý các khiếu nại giữa Khách hàng và Nhà cung cấp.\n' +
          '- **Thông báo (Notifications):** Gửi cập nhật trạng thái đơn hàng, thông báo hệ thống và chính sách mới.',
        iconKey: null,
        highlightVariant: 'NONE',
        sortOrder: 3,
        isActive: true,
      },
      {
        title: '4. Chia sẻ thông tin (Data sharing)',
        content:
          'LanCare Hub chỉ chia sẻ thông tin cần thiết trong các trường hợp sau:\n\n' +
          '- **Giữa Khách hàng và Nhà cung cấp:** Chia sẻ thông tin liên lạc và địa chỉ (đối với dịch vụ tận nơi) khi một lịch hẹn được xác nhận.\n' +
          '- **Với đối tác thanh toán SePay:** Chỉ chia sẻ mã giao dịch và số tiền để thực hiện việc thanh toán an toàn.\n' +
          '- **Yêu cầu pháp lý:** Khi có yêu cầu hợp pháp từ cơ quan nhà nước có thẩm quyền.',
        iconKey: 'share',
        highlightVariant: 'NONE',
        sortOrder: 4,
        isActive: true,
      },
      {
        title: '5. Bảo mật dữ liệu (Data security)',
        content:
          'Chúng tôi áp dụng các tiêu chuẩn bảo mật nghiêm ngặt:\n\n' +
          '- **Phân quyền truy cập (RBAC - Role-Based Access Control):** Đảm bảo nhân viên chỉ tiếp cận dữ liệu phù hợp với vai trò công việc.\n' +
          '- **Mã hóa (Encryption):** Mọi dữ liệu truyền tải trên nền tảng đều được mã hóa bằng giao thức SSL/TLS chuẩn quốc tế.',
        iconKey: 'lock',
        highlightVariant: 'NONE',
        sortOrder: 5,
        isActive: true,
      },
      {
        title: '6. Quyền của người dùng',
        content:
          'Bạn có quyền yêu cầu truy cập, chỉnh sửa hoặc xóa thông tin cá nhân của mình trên hệ thống LanCare Hub. Mọi yêu cầu vui lòng gửi về bộ phận hỗ trợ thông qua email hoặc tính năng Hỗ trợ trong ứng dụng.',
        iconKey: 'file-protect',
        highlightVariant: 'NONE',
        sortOrder: 6,
        isActive: true,
      },
      {
        title: '7. Thời gian lưu trữ',
        content:
          'Thông tin tài khoản và dữ liệu giao dịch được lưu trữ trong suốt thời gian tài khoản hoạt động và tối thiểu 5 năm sau khi đóng tài khoản nhằm phục vụ mục đích kiểm toán và đối soát pháp lý.',
        iconKey: null,
        highlightVariant: 'NONE',
        sortOrder: 7,
        isActive: true,
      },
      {
        title: '8. Cookie và Tracking',
        content:
          'Chúng tôi sử dụng cookie phiên làm việc để duy trì trạng thái đăng nhập và phân tích lưu lượng truy cập ẩn danh nhằm nâng cao hiệu suất website.',
        iconKey: null,
        highlightVariant: 'NONE',
        sortOrder: 8,
        isActive: true,
      },
      {
        title: '9. Liên kết bên thứ ba',
        content:
          'Website có thể chứa liên kết đến dịch vụ bên thứ ba (như cổng thanh toán, bản đồ). Chúng tôi không chịu trách nhiệm về chính sách bảo mật của các trang web bên ngoài này.',
        iconKey: null,
        highlightVariant: 'NONE',
        sortOrder: 9,
        isActive: true,
      },
      {
        title: '10. Thay đổi chính sách',
        content:
          'LanCare Hub có quyền cập nhật chính sách bảo mật bất cứ lúc nào. Khi có thay đổi quan trọng, chúng tôi sẽ thông báo trên trang chủ hoặc gửi email thông báo trước 15 ngày.',
        iconKey: null,
        highlightVariant: 'NONE',
        sortOrder: 10,
        isActive: true,
      },
      {
        title: '11. Thông tin liên hệ',
        content:
          'Nếu bạn có bất kỳ thắc mắc nào về chính sách này, vui lòng liên hệ Ban Quản Trị LanCare Hub qua email: privacy@lancarehub.vn hoặc hotline: 1900 xxxx.',
        iconKey: null,
        highlightVariant: 'NONE',
        sortOrder: 11,
        isActive: true,
      },
    ],
  },
};
