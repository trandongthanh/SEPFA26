import type { DataSource, Repository } from 'typeorm';
import {
  DisbursementsService,
  disbursementAddInfo,
  disbursementQrUrl,
  disbursementTransferContent,
} from './disbursements.service';
import type { Disbursement } from './entities/disbursement.entity';

/** Ảnh biên lai lúc admin bấm "Đã chuyển": ghi vào lệnh chi và trả trong view. */
describe('DisbursementsService.markPaid — ảnh biên lai', () => {
  const RECEIPT =
    'https://res.cloudinary.com/demo/lancare-hub/payment-receipts/bien-lai.jpg';
  let row: Record<string, unknown>;

  const manager = {
    findOne: jest.fn(() => Promise.resolve(row)),
    save: jest.fn((value: object) => Promise.resolve(value)),
  };
  const dataSource = {
    transaction: jest.fn((cb: (m: typeof manager) => unknown) => cb(manager)),
  };
  const disbursementRepo = {
    findOneOrFail: jest.fn(() => Promise.resolve(row)),
  };

  let service: DisbursementsService;

  beforeEach(() => {
    jest.clearAllMocks();
    // Lệnh hoàn của chị Lan, đã có TK chụp sẵn, chi được ngay.
    row = {
      id: 'disb-1',
      serviceOrderId: null,
      customerId: 'cust-1',
      providerId: null,
      customer: { account: { fullName: 'Nguyễn Thị Lan' } },
      provider: null,
      serviceOrder: null,
      sourceTransactionId: 'txn-1',
      type: 'UNMATCHED_REFUND',
      amount: '530000',
      eligibleAt: new Date('2026-11-25T07:05:00.000Z'),
      status: 'PENDING',
      bankName: 'MBBank',
      bankAccount: '0901234567',
      bankHolder: 'NGUYEN THI LAN',
      bankBin: '970422',
      transferCode: null,
      paidAt: null,
      paidByAccountId: null,
      note: null,
      receiptUrl: null,
    };
    service = new DisbursementsService(
      disbursementRepo as unknown as Repository<Disbursement>,
      dataSource as unknown as DataSource,
    );
  });

  it('gửi receiptUrl → lưu vào lệnh chi và trả receiptUrl', async () => {
    const view = await service.markPaid('acc-admin', 'disb-1', {
      transferCode: 'FT26329876543',
      receiptUrl: RECEIPT,
    });
    expect(manager.save).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'PAID',
        transferCode: 'FT26329876543',
        receiptUrl: RECEIPT,
      }),
    );
    expect(view).toMatchObject({ status: 'PAID', receiptUrl: RECEIPT });
  });

  it('không gửi receiptUrl → null, mã giao dịch vẫn ghi như cũ', async () => {
    const view = await service.markPaid('acc-admin', 'disb-1', {
      transferCode: 'FT26329876543',
    });
    expect(manager.save).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'PAID', receiptUrl: null }),
    );
    expect(view.receiptUrl).toBeNull();
  });
});

/** qrImageUrl trong view admin: ảnh VietQR đúng tài khoản `bank` mà view đang trả. */
describe('DisbursementsService.list — qrImageUrl', () => {
  let rows: Record<string, unknown>[];
  // Query builder giả: mọi hàm nối chuỗi trả lại chính nó, getManyAndCount trả `rows`.
  const qb: Record<string, jest.Mock> = {};
  for (const name of [
    'leftJoinAndSelect',
    'orderBy',
    'addOrderBy',
    'skip',
    'take',
    'where',
  ]) {
    qb[name] = jest.fn().mockReturnValue(qb);
  }
  qb.getManyAndCount = jest.fn(() => Promise.resolve([rows, rows.length]));
  const disbursementRepo = {
    createQueryBuilder: jest.fn().mockReturnValue(qb),
  };
  const service = new DisbursementsService(
    disbursementRepo as unknown as Repository<Disbursement>,
    {} as DataSource,
  );

  // Lệnh hoàn tiền của khách cho đơn LCH2611ABC123, bản chụp đủ TK + BIN.
  const base = (): Record<string, unknown> => ({
    id: 'disb-1',
    serviceOrderId: 'order-1',
    serviceOrder: { orderCode: 'LCH2611ABC123' },
    customerId: 'cust-1',
    providerId: null,
    customer: {
      account: { fullName: 'Nguyễn Thị Lan' },
      bankName: 'MBBank',
      bankAccount: '0901234567',
      bankHolder: 'NGUYEN THI LAN',
      bankBin: '970422',
    },
    provider: null,
    sourceTransactionId: null,
    type: 'REFUND',
    amount: '530000',
    eligibleAt: new Date('2026-11-25T07:05:00.000Z'),
    status: 'PENDING',
    bankName: 'MBBank',
    bankAccount: '0901234567',
    bankHolder: 'NGUYEN THI LAN',
    bankBin: '970422',
    transferCode: null,
    paidAt: null,
    note: null,
    receiptUrl: null,
  });

  const viewOf = async (row: Record<string, unknown>) => {
    rows = [row];
    const result = await service.list({});
    return result.data[0];
  };

  it('bản chụp có BIN → QR theo bản chụp, nội dung "<mã đơn> HOAN TIEN"', async () => {
    const view = await viewOf(base());
    expect(view.qrImageUrl).toBe(
      'https://img.vietqr.io/image/970422-0901234567-compact2.png' +
        '?amount=530000&addInfo=LCH2611ABC123%20HOAN%20TIEN' +
        '&accountName=NGUYEN%20THI%20LAN',
    );
  });

  it('bản chụp thiếu BIN + hồ sơ cùng số TK, có BIN → vẫn null (không mượn BIN hồ sơ)', async () => {
    const view = await viewOf({ ...base(), bankBin: null });
    expect(view.bank).toMatchObject({ bankName: 'MBBank', bankBin: null });
    expect(view.qrImageUrl).toBeNull();
  });

  it('đổi ngân hàng nhưng giữ số TK theo SĐT: bản chụp MBBank không BIN, hồ sơ VPBank cùng số → null', async () => {
    const row = base();
    row.bankBin = null;
    row.customer = {
      ...(row.customer as object),
      bankName: 'VPBank',
      bankAccount: '0901234567',
      bankBin: '970432',
    };
    const view = await viewOf(row);
    expect(view.bank).toMatchObject({ bankName: 'MBBank', bankBin: null });
    expect(view.qrImageUrl).toBeNull();
  });

  it('bản chụp thiếu BIN + hồ sơ đã đổi số TK → null (không ghép BIN mới với TK cũ)', async () => {
    const row = base();
    row.bankBin = null;
    row.customer = {
      ...(row.customer as object),
      bankName: 'Vietcombank',
      bankAccount: '1012345678',
      bankBin: '970436',
    };
    const view = await viewOf(row);
    expect(view.bank).toMatchObject({ bankAccount: '0901234567' });
    expect(view.qrImageUrl).toBeNull();
  });

  it('chưa có bản chụp → QR theo hồ sơ; hồ sơ thiếu BIN → null', async () => {
    const noSnapshot: Record<string, unknown> = {
      ...base(),
      bankName: null,
      bankAccount: null,
      bankHolder: null,
      bankBin: null,
    };
    const withBin = await viewOf(noSnapshot);
    expect(withBin.qrImageUrl).toContain('/image/970422-0901234567-');

    const view = await viewOf({
      ...noSnapshot,
      customer: { ...(noSnapshot.customer as object), bankBin: null },
    });
    expect(view.bank).toMatchObject({ bankAccount: '0901234567' });
    expect(view.qrImageUrl).toBeNull();
  });

  it('lệnh PAID → null', async () => {
    const view = await viewOf({ ...base(), status: 'PAID' });
    expect(view.qrImageUrl).toBeNull();
  });

  it('lệnh chưa tới hạn chi (isEligible = false) → null', async () => {
    const view = await viewOf({
      ...base(),
      eligibleAt: new Date(Date.now() + 3 * 86_400_000),
    });
    expect(view.isEligible).toBe(false);
    expect(view.qrImageUrl).toBeNull();
  });

  it.each([
    ['có ký tự chèn URL', '0123456789-compact2.png?amount=50000000#'],
    ['có dấu cách (dữ liệu cũ)', '0123 456 789'],
    ['có dấu gạch ngang (dữ liệu cũ)', '1903-1234-5678'],
  ])('số TK trong DB %s → null', async (_, bankAccount) => {
    const view = await viewOf({ ...base(), bankAccount });
    expect(view.bank).toMatchObject({ bankAccount });
    expect(view.qrImageUrl).toBeNull();
  });

  it.each([
    ['ngoài danh sách GET /banks', '999999'],
    ['không phải 6 số', '97042'],
  ])('BIN trong DB %s → null', async (_, bankBin) => {
    const view = await viewOf({ ...base(), bankBin });
    expect(view.qrImageUrl).toBeNull();
  });

  it('lệnh trả vườn (PAYOUT) đã tới hạn, bản chụp có BIN → QR tài khoản vườn, "<mã đơn> TIEN CONG"', async () => {
    const view = await viewOf({
      ...base(),
      type: 'PAYOUT',
      amount: '412000',
      customerId: null,
      customer: null,
      providerId: 'prov-1',
      provider: {
        displayName: 'Vườn Lan Xanh',
        bankName: 'Vietcombank',
        bankAccount: '1012345678',
        bankHolder: 'VUON LAN XANH',
        bankBin: '970436',
      },
      bankName: 'Vietcombank',
      bankAccount: '1012345678',
      bankHolder: 'VUON LAN XANH',
      bankBin: '970436',
    });
    expect(view.recipient).toBe('PROVIDER');
    expect(view.qrImageUrl).toBe(
      'https://img.vietqr.io/image/970436-1012345678-compact2.png' +
        '?amount=412000&addInfo=LCH2611ABC123%20TIEN%20CONG' +
        '&accountName=VUON%20LAN%20XANH',
    );
  });

  it('lệnh trả vườn chưa có bản chụp → QR theo hồ sơ vườn (BIN của chính hồ sơ đó)', async () => {
    const view = await viewOf({
      ...base(),
      type: 'PAYOUT',
      customerId: null,
      customer: null,
      providerId: 'prov-1',
      provider: {
        displayName: 'Vườn Lan Xanh',
        bankName: 'Vietcombank',
        bankAccount: '1012345678',
        bankHolder: 'VUON LAN XANH',
        bankBin: '970436',
      },
      bankName: null,
      bankAccount: null,
      bankHolder: null,
      bankBin: null,
    });
    expect(view.bank).toMatchObject({ bankAccount: '1012345678' });
    expect(view.qrImageUrl).toContain('/image/970436-1012345678-compact2.png');
  });

  it('lệnh không gắn đơn (UNMATCHED_REFUND) → "LANCARE HOAN TIEN"', async () => {
    const view = await viewOf({
      ...base(),
      type: 'UNMATCHED_REFUND',
      serviceOrderId: null,
      serviceOrder: null,
    });
    expect(view.qrImageUrl).toContain('addInfo=LANCARE%20HOAN%20TIEN&');
  });
});

describe('disbursementAddInfo — nhãn theo loại lệnh chi', () => {
  it.each([
    ['PAYOUT', 'LCH2611ABC123 TIEN CONG'],
    ['OVERPAY_RETURN', 'LCH2611ABC123 TRA TIEN DU'],
    ['COMPENSATION', 'LCH2611ABC123 DEN BU'],
    ['SECURITY_RETURN', 'LCH2611ABC123 TRA BAO DAM'],
    ['DECLARED_RETURN', 'LCH2611ABC123 TRA BAO DAM KHAI GIA'],
    ['DECLARED_FORFEIT', 'LCH2611ABC123 BAO DAM KHAI GIA'],
  ] as const)('%s → %s', (type, expected) => {
    expect(disbursementAddInfo(type, 'LCH2611ABC123')).toBe(expected);
  });

  it('không gắn đơn → tiền tố LANCARE', () => {
    expect(disbursementAddInfo('REFUND', null)).toBe('LANCARE HOAN TIEN');
  });
});

describe('disbursementQrUrl', () => {
  const input = {
    status: 'PENDING' as const,
    isEligible: true,
    type: 'REFUND' as const,
    amount: '530000',
    orderCode: 'LCH2611ABC123',
    payoutCode: null as string | null,
    bank: {
      bankName: 'MBBank',
      bankAccount: '0901234567',
      bankHolder: 'NGUYEN THI LAN',
      bankBin: '970422',
    },
  };

  it('đủ điều kiện → URL VietQR', () => {
    expect(disbursementQrUrl(input)).toContain(
      '/image/970422-0901234567-compact2.png?amount=530000&',
    );
  });

  it('không có tài khoản / thiếu BIN / chưa tới hạn → null', () => {
    expect(disbursementQrUrl({ ...input, bank: null })).toBeNull();
    expect(
      disbursementQrUrl({ ...input, bank: { ...input.bank, bankBin: null } }),
    ).toBeNull();
    expect(disbursementQrUrl({ ...input, isEligible: false })).toBeNull();
  });

  it('lệnh có mã → nội dung CK là "<mã lệnh> <NHÃN>" (mã đầu chuỗi); lệnh cũ không mã → nội dung cũ', () => {
    expect(
      disbursementQrUrl({ ...input, payoutCode: 'GIAINGAN5E6F7A8B' }),
    ).toContain('addInfo=GIAINGAN5E6F7A8B%20HOAN%20TIEN');
    expect(disbursementQrUrl(input)).toContain(
      'addInfo=LCH2611ABC123%20HOAN%20TIEN',
    );
  });
});

describe('disbursementTransferContent', () => {
  it('có mã → mã + nhãn; không mã → mã đơn + nhãn như cũ', () => {
    expect(
      disbursementTransferContent(
        'PAYOUT',
        'GIAINGAN5E6F7A8B',
        'LANCARE7A2B9C1D',
      ),
    ).toBe('GIAINGAN5E6F7A8B TIEN CONG');
    expect(disbursementTransferContent('PAYOUT', null, 'LANCARE7A2B9C1D')).toBe(
      'LANCARE7A2B9C1D TIEN CONG',
    );
  });
});
