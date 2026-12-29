import type { ProviderProfile } from './entities/provider-profile.entity';
import { canServeAcceptedOrders } from './provider-access';

type Row = [
  string,
  ProviderProfile['verificationStatus'],
  string | null,
  boolean,
];

describe('canServeAcceptedOrders', () => {
  it.each<Row>([
    ['đã duyệt', 'APPROVED', 'ACTIVE', true],
    ['đã duyệt, tài khoản chưa mở (duyệt tay)', 'APPROVED', 'PENDING', true],
    ['đã duyệt, quên nạp account', 'APPROVED', null, true],
    ['tự sửa hồ sơ, chờ duyệt lại', 'PENDING', 'ACTIVE', true],
    ['bị từ chối rồi nộp lại', 'PENDING', 'PENDING', false],
    ['chờ duyệt, tài khoản bị khoá', 'PENDING', 'SUSPENDED', false],
    ['bị từ chối', 'REJECTED', 'PENDING', false],
    ['bị từ chối, tài khoản còn mở', 'REJECTED', 'ACTIVE', false],
    ['quên nạp account', 'PENDING', null, false],
  ])('%s', (_ten, verificationStatus, status, expected) => {
    expect(
      canServeAcceptedOrders({
        verificationStatus,
        account: status ? { status } : null,
      }),
    ).toBe(expected);
  });
});
