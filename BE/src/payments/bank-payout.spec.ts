import type { EntityManager } from 'typeorm';
import { CustomerProfile } from '../customers/entities/customer-profile.entity';
import { ProviderProfile } from '../providers/entities/provider-profile.entity';
import { applyBankPayout, snapshotBankIfMissing } from './bank-payout';
import type { Disbursement } from './entities/disbursement.entity';

const NOW = new Date('2026-12-04T08:00:00Z');
const CODE = 'GIAINGAN5E6F7A8B';
// Nội dung đúng kiểu MB gửi về ở chiều tiền ra (thử thật 04/12).
const CONTENT = `${CODE} TIEN CONG - Ma giao dich/ Trace 577093`;

const BANK = {
  bankName: 'MBBank',
  bankAccount: '0123456789',
  bankHolder: 'VUON LAN',
  bankBin: '970422',
};

// Lệnh chi mẫu: tiền công 412.000 cho vườn của đơn mẫu, đã tới hạn, đã có bản chụp tài khoản.
function payout(overrides: Partial<Disbursement> = {}): Disbursement {
  return {
    id: 'd-1',
    serviceOrderId: 'o-1',
    customerId: null,
    providerId: 'p-1',
    type: 'PAYOUT',
    amount: '412000',
    eligibleAt: new Date(NOW.getTime() - 60_000),
    ...BANK,
    status: 'PENDING',
    payoutCode: CODE,
    paidSource: null,
    bankTxnId: null,
    transferCode: null,
    paidAt: null,
    paidByAccountId: null,
    ...overrides,
  } as Disbursement;
}

// Hồ sơ trả theo ĐÚNG class: lấy nhầm hồ sơ vườn cho lệnh của khách (hoặc ngược lại) thì test phải đỏ.
function managerWith(
  row: Disbursement | null,
  profiles: { customer?: object; provider?: object } = {},
) {
  const findOne = jest.fn((entity: unknown, _options?: object) =>
    Promise.resolve(
      entity === CustomerProfile
        ? (profiles.customer ?? null)
        : entity === ProviderProfile
          ? (profiles.provider ?? null)
          : row,
    ),
  );
  const save = jest.fn((value: unknown) => Promise.resolve(value));
  return {
    manager: { findOne, save } as unknown as EntityManager,
    findOne,
    save,
  };
}

const input = (overrides: object = {}) => ({
  content: CONTENT,
  amount: 412000n,
  sepayTxnId: '104811083',
  referenceCode: 'FT26338604505282',
  now: NOW,
  ...overrides,
});

describe('applyBankPayout', () => {
  it('khớp đúng → PAID, nguồn BANK, mã GD = mã ngân hàng, gắn id SePay, khoá dòng theo mã', async () => {
    const row = payout();
    const { manager, findOne, save } = managerWith(row);
    const res = await applyBankPayout(manager, input());
    expect(res).toMatchObject({ outcome: 'PAID', early: false });
    expect(row).toMatchObject({
      status: 'PAID',
      paidSource: 'BANK',
      transferCode: 'FT26338604505282',
      bankTxnId: '104811083',
      paidAt: NOW,
      paidByAccountId: null,
    });
    expect(save).toHaveBeenCalledWith(row);
    expect(findOne).toHaveBeenCalledWith(expect.anything(), {
      where: { payoutCode: CODE },
      lock: { mode: 'pessimistic_write' },
    });
  });

  it('nội dung chữ thường vẫn khớp (mã đổi về chữ hoa trước khi tra)', async () => {
    const row = payout();
    const { manager, findOne } = managerWith(row);
    const res = await applyBankPayout(
      manager,
      input({ content: CONTENT.toLowerCase() }),
    );
    expect(res.outcome).toBe('PAID');
    expect(findOne.mock.calls[0][1]).toMatchObject({
      where: { payoutCode: CODE },
    });
  });

  it('thiếu referenceCode → mã GD SEPAY-<id>', async () => {
    const row = payout();
    const { manager } = managerWith(row);
    await applyBankPayout(manager, input({ referenceCode: '  ' }));
    expect(row.transferCode).toBe('SEPAY-104811083');
  });

  it('tiền ra trước hạn đối soát → vẫn PAID (tiền đã đi), cờ early', async () => {
    const row = payout({ eligibleAt: new Date(NOW.getTime() + 60_000) });
    const { manager } = managerWith(row);
    const res = await applyBankPayout(manager, input());
    expect(res).toMatchObject({ outcome: 'PAID', early: true });
    expect(row.status).toBe('PAID');
  });

  it('tiền ra khi lệnh đang bị giữ hoặc đã huỷ → vẫn PAID (tiền đã đi), cờ held để báo Admin', async () => {
    for (const over of [
      { holdReason: 'PICKUP_FEE_COMPLAINT' as const },
      { status: 'CANCELLED' as const },
    ]) {
      const row = payout(over);
      const res = await applyBankPayout(managerWith(row).manager, input());
      expect(res).toMatchObject({ outcome: 'PAID', held: true });
      expect(row.status).toBe('PAID');
    }
    const normal = await applyBankPayout(
      managerWith(payout()).manager,
      input(),
    );
    expect(normal.held).toBe(false);
  });

  it('không có mã / mã không có lệnh → OUT_NO_CODE / OUT_CODE_NOT_FOUND, không ghi gì', async () => {
    const empty = managerWith(null);
    expect(
      (
        await applyBankPayout(
          empty.manager,
          input({ content: 'TRAN DONG THANH chuyen tien' }),
        )
      ).outcome,
    ).toBe('OUT_NO_CODE');
    expect(empty.findOne).not.toHaveBeenCalled();
    expect((await applyBankPayout(empty.manager, input())).outcome).toBe(
      'OUT_CODE_NOT_FOUND',
    );
    expect(empty.save).not.toHaveBeenCalled();
  });

  it('lệch tiền → OUT_AMOUNT_MISMATCH, lệnh vẫn PENDING', async () => {
    const row = payout();
    const { manager, save } = managerWith(row);
    const res = await applyBankPayout(manager, input({ amount: 400000n }));
    expect(res.outcome).toBe('OUT_AMOUNT_MISMATCH');
    expect(row.status).toBe('PENDING');
    expect(save).not.toHaveBeenCalled();
  });

  it('admin đã bấm tay, ngân hàng báo đúng số → ATTACHED: gắn id SePay, giữ mã GD admin gõ', async () => {
    const row = payout({
      status: 'PAID',
      paidSource: 'ADMIN',
      transferCode: 'FT-ADMIN',
    });
    const { manager } = managerWith(row);
    const res = await applyBankPayout(manager, input());
    expect(res.outcome).toBe('ATTACHED');
    expect(row).toMatchObject({
      bankTxnId: '104811083',
      transferCode: 'FT-ADMIN',
      paidSource: 'ADMIN',
    });
  });

  it('admin đã bấm tay, ngân hàng báo lệch số → OUT_AMOUNT_MISMATCH, không gắn id', async () => {
    const row = payout({ status: 'PAID', paidSource: 'ADMIN' });
    const { manager } = managerWith(row);
    const res = await applyBankPayout(manager, input({ amount: 41200n }));
    expect(res.outcome).toBe('OUT_AMOUNT_MISMATCH');
    expect(row.bankTxnId).toBeNull();
  });

  it('cùng id SePay đã gắn → REPLAY; id khác → OUT_DUPLICATE (chuyển đúp)', async () => {
    const row = payout({
      status: 'PAID',
      paidSource: 'BANK',
      bankTxnId: '104811083',
    });
    const { manager, save } = managerWith(row);
    expect((await applyBankPayout(manager, input())).outcome).toBe('REPLAY');
    expect(
      (await applyBankPayout(manager, input({ sepayTxnId: '999' }))).outcome,
    ).toBe('OUT_DUPLICATE');
    expect(save).not.toHaveBeenCalled();
  });

  it('lệnh chưa có bản chụp tài khoản, hồ sơ cũng trống → vẫn PAID (không chặn như nút tay)', async () => {
    const row = payout({
      bankName: null,
      bankAccount: null,
      bankHolder: null,
      bankBin: null,
    });
    const { manager } = managerWith(row);
    const res = await applyBankPayout(manager, input());
    expect(res.outcome).toBe('PAID');
    expect(row.bankAccount).toBeNull();
  });
});

describe('snapshotBankIfMissing', () => {
  const empty = {
    bankName: null,
    bankAccount: null,
    bankHolder: null,
    bankBin: null,
  };

  it('đã có bản chụp → không đọc hồ sơ', async () => {
    const { manager, findOne } = managerWith(null);
    expect(await snapshotBankIfMissing(manager, payout())).toBeNull();
    expect(findOne).not.toHaveBeenCalled();
  });

  it('lệnh của vườn: chụp từ hồ sơ vườn; hồ sơ thiếu → PROVIDER_BANK_INFO_MISSING', async () => {
    const row = payout(empty);
    expect(
      await snapshotBankIfMissing(
        managerWith(null, { provider: BANK }).manager,
        row,
      ),
    ).toBeNull();
    expect(row.bankAccount).toBe('0123456789');
    expect(
      await snapshotBankIfMissing(
        managerWith(null, { customer: BANK }).manager,
        payout(empty),
      ),
    ).toBe('PROVIDER_BANK_INFO_MISSING');
  });

  it('lệnh của khách: chụp từ hồ sơ KHÁCH theo đúng id; chỉ vườn có TK → vẫn thiếu, không lấy chéo', async () => {
    const customerBank = { ...BANK, bankAccount: '9876543210' };
    const row = payout({ ...empty, customerId: 'c-1', providerId: null });
    const ok = managerWith(null, { customer: customerBank, provider: BANK });
    expect(await snapshotBankIfMissing(ok.manager, row)).toBeNull();
    expect(row.bankAccount).toBe('9876543210');
    expect(ok.findOne).toHaveBeenCalledWith(CustomerProfile, {
      where: { id: 'c-1' },
    });
    expect(ok.findOne).not.toHaveBeenCalledWith(
      ProviderProfile,
      expect.anything(),
    );
    expect(
      await snapshotBankIfMissing(
        managerWith(null, { provider: BANK }).manager,
        payout({ ...empty, customerId: 'c-1', providerId: null }),
      ),
    ).toBe('DISBURSEMENT_BANK_INFO_MISSING');
  });

  it('lệnh không người nhận thiếu TK → DISBURSEMENT_BANK_INFO_MISSING, không đọc hồ sơ nào', async () => {
    const { manager, findOne } = managerWith(null, {
      customer: BANK,
      provider: BANK,
    });
    expect(
      await snapshotBankIfMissing(
        manager,
        payout({ ...empty, providerId: null, type: 'UNMATCHED_REFUND' }),
      ),
    ).toBe('DISBURSEMENT_BANK_INFO_MISSING');
    expect(findOne).not.toHaveBeenCalled();
  });
});
