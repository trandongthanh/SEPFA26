import { generateTagCodes } from './plant-tag-code';

const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const TAG_PATTERN = /^LC-[A-HJKMNP-Z2-9]{4}$/;

/** RNG giả: trả lần lượt từng số trong dãy; hết dãy thì ném lỗi (test gọi thừa là lộ ngay). */
const fakeRandomInt = (sequence: number[]) => {
  let i = 0;
  return jest.fn((max: number) => {
    void max;
    if (i >= sequence.length) {
      throw new Error('RNG giả bị gọi quá số lần dự kiến');
    }
    return sequence[i++];
  });
};

describe('generateTagCodes', () => {
  it('n=50 với RNG thật → 50 mã đúng mẫu LC-XXXX, không trùng', () => {
    const codes = generateTagCodes(50);

    expect(codes).toHaveLength(50);
    for (const code of codes) {
      expect(code).toMatch(TAG_PATTERN);
    }
    expect(new Set(codes).size).toBe(50);
  });

  it('không bao giờ có ký tự dễ nhầm 0/O/1/I/L sau tiền tố', () => {
    for (const code of generateTagCodes(50)) {
      expect(code.slice(3)).not.toMatch(/[0O1IL]/);
    }
  });

  it('RNG giả 0×4, 0×4, 1×4 → mã trùng bị sinh lại: [LC-AAAA, LC-BBBB]', () => {
    const rng = fakeRandomInt([0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1]);

    expect(generateTagCodes(2, rng)).toEqual(['LC-AAAA', 'LC-BBBB']);
    expect(rng).toHaveBeenCalledTimes(12);
  });

  it('mỗi ký tự = ALPHABET[randomInt(31)]: luôn gọi với max = 31', () => {
    const rng = fakeRandomInt([0, 1, 2, 3]);

    expect(generateTagCodes(1, rng)).toEqual(['LC-ABCD']);
    expect(rng).toHaveBeenCalledTimes(4);
    for (const call of rng.mock.calls) {
      expect(call).toEqual([31]);
    }
  });

  it('bảng chữ đúng thứ tự: vị trí 7/8 là H/J (bỏ I), 9/10 là K/M (bỏ L), 11/12 là N/P (bỏ O), 22/23 là Z/2, 30 là 9', () => {
    expect(
      generateTagCodes(
        3,
        fakeRandomInt([7, 8, 9, 10, 11, 12, 22, 23, 30, 30, 29, 0]),
      ),
    ).toEqual(['LC-HJKM', 'LC-NPZ2', 'LC-998A']);
  });

  it('đi hết 31 ký tự của bảng chữ theo đúng chỉ số', () => {
    // 32 chỉ số = 8 mã; chỉ số 0..30 rồi thêm 0 cho đủ bội của 4.
    const sequence = [...Array.from({ length: 31 }, (_, i) => i), 0];
    const joined = generateTagCodes(8, fakeRandomInt(sequence))
      .map((code) => code.slice(3))
      .join('');

    expect(joined).toBe(`${ALPHABET}A`);
  });

  it('n=0 → [] và không gọi RNG', () => {
    const rng = fakeRandomInt([]);

    expect(generateTagCodes(0, rng)).toEqual([]);
    expect(rng).not.toHaveBeenCalled();
    expect(generateTagCodes(0)).toEqual([]);
  });

  it('n=1 → đúng 1 mã', () => {
    const codes = generateTagCodes(1);

    expect(codes).toHaveLength(1);
    expect(codes[0]).toMatch(TAG_PATTERN);
  });

  it('trùng nhiều lần liên tiếp vẫn sinh lại tới khi ra mã mới, giữ thứ tự sinh', () => {
    const rng = fakeRandomInt([
      ...[2, 2, 2, 2], // LC-CCCC
      ...[2, 2, 2, 2], // trùng → bỏ
      ...[2, 2, 2, 2], // trùng → bỏ
      ...[0, 0, 0, 0], // LC-AAAA
      ...[2, 2, 2, 2], // trùng mã đầu → bỏ
      ...[0, 0, 0, 1], // LC-AAAB
    ]);

    expect(generateTagCodes(3, rng)).toEqual(['LC-CCCC', 'LC-AAAA', 'LC-AAAB']);
    expect(rng).toHaveBeenCalledTimes(24);
  });
});
