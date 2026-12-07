import { escapeLike, toSearchText } from './search-text';

describe('toSearchText', () => {
  it('bỏ dấu, chữ thường, đ → d', () => {
    expect(toSearchText('Phi Điệp tím')).toBe('phi diep tim');
    expect(toSearchText('ĐAI CHÂU')).toBe('dai chau');
    expect(toSearchText('Hoàng thảo hạc vỹ')).toBe('hoang thao hac vy');
  });

  it('gộp nhiều phần, bỏ phần rỗng và khoảng trắng thừa', () => {
    expect(
      toSearchText(
        'Phi điệp tím',
        null,
        '  Giả hạc ',
        undefined,
        'Dendrobium anosmum',
      ),
    ).toBe('phi diep tim gia hac dendrobium anosmum');
    expect(toSearchText('  ')).toBe('');
    expect(toSearchText()).toBe('');
  });

  it('chữ tổ hợp (NFD) và dựng sẵn (NFC) ra cùng kết quả', () => {
    const nfd = 'Thủy tiên'.normalize('NFD');
    expect(toSearchText(nfd)).toBe(toSearchText('Thủy tiên'));
  });
});

describe('escapeLike', () => {
  it('thoát \\ % _ để không thành ký tự đại diện', () => {
    expect(escapeLike('50%_a\\b')).toBe('50\\%\\_a\\\\b');
    expect(escapeLike('phi diep')).toBe('phi diep');
  });
});
