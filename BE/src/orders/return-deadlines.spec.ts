import {
  ABSENCE_MAX_DISTANCE_M,
  canAbandon,
  canReportSecondAbsence,
  formatVnHourDay,
  hasPhotoWithin,
  redeliveryWindow,
  rescheduleChooseBy,
  type AbandonFacts,
} from './return-deadlines';

// Giờ mẫu: vườn báo khách vắng 18:00 01/12 (giờ Việt Nam, UTC+7); khách chọn giao lại 19:00 02/12.
const at = (hhmm: string, day = '01') =>
  new Date(`2026-12-${day}T${hhmm}:00+07:00`);
const ABSENT_AT = at('18:00');
const REDELIVERY = at('19:00', '02');

const facts = (over: Partial<AbandonFacts> = {}): AbandonFacts => ({
  customerAbsentCount: 1,
  absentReportedAt: ABSENT_AT,
  redeliveryAt: null,
  ...over,
});

describe('return-deadlines', () => {
  describe('canAbandon — khoá cứng Admin "khách bỏ cây"', () => {
    it('chưa vắng lần nào → không cho', () => {
      expect(
        canAbandon(
          facts({ customerAbsentCount: 0, absentReportedAt: null }),
          at('09:00', '10'),
        ),
      ).toBe(false);
    });

    it('vắng 2 lần → cho ngay, không cần chờ', () => {
      expect(
        canAbandon(
          facts({ customerAbsentCount: 2, redeliveryAt: REDELIVERY }),
          at('19:10', '02'),
        ),
      ).toBe(true);
    });

    it('vắng 1 lần, chưa chọn giờ: đúng 48 giờ (18:00 03/12) chưa cho, 48 giờ + 1 phút thì cho', () => {
      expect(canAbandon(facts(), at('18:00', '03'))).toBe(false);
      expect(canAbandon(facts(), at('18:01', '03'))).toBe(true);
    });

    it('vắng 1 lần trong 48 giờ → không cho (ABANDON_NOT_ALLOWED)', () => {
      expect(canAbandon(facts(), at('09:00', '02'))).toBe(false);
    });

    it('vắng 1 lần nhưng khách ĐÃ chọn giờ giao lại → không cho dù quá 48 giờ', () => {
      expect(
        canAbandon(facts({ redeliveryAt: REDELIVERY }), at('09:00', '04')),
      ).toBe(false);
    });
  });

  describe('redeliveryWindow — khoảng giờ giao lại khách được chọn', () => {
    it('sớm nhất = lúc chọn + 3 giờ, muộn nhất = báo vắng + 48 giờ', () => {
      expect(redeliveryWindow(ABSENT_AT, at('10:00', '02'))).toEqual({
        earliest: at('13:00', '02'),
        latest: at('18:00', '03'),
      });
    });

    it('mốc +3 giờ: chọn lúc 10:00 thì 12:59 quá sớm, 13:00 được', () => {
      const { earliest } = redeliveryWindow(ABSENT_AT, at('10:00', '02'));
      expect(at('12:59', '02') < earliest).toBe(true); // +2h59 → REDELIVERY_TOO_SOON
      expect(at('13:00', '02') >= earliest).toBe(true); // +3h → OK
    });

    it('mốc báo vắng + 48 giờ: 18:00 03/12 được, 18:01 quá muộn', () => {
      const { latest } = redeliveryWindow(ABSENT_AT, at('10:00', '02'));
      expect(at('18:00', '03') <= latest).toBe(true);
      expect(at('18:01', '03') > latest).toBe(true); // → REDELIVERY_TOO_LATE
    });

    it('chọn quá sát hạn (16:00 03/12) → earliest vượt latest, không còn giờ hợp lệ', () => {
      const { earliest, latest } = redeliveryWindow(
        ABSENT_AT,
        at('16:00', '03'),
      );
      expect(earliest > latest).toBe(true);
    });
  });

  describe('canReportSecondAbsence — báo vắng lần 2 từ giờ giao lại 19:00 trở đi, không có mốc trên', () => {
    it.each([
      ['18:59', false],
      ['19:00', true],
      ['19:30', true],
      ['19:31', true],
      ['21:00', true],
    ])('%s → %s', (hhmm, expected) => {
      expect(canReportSecondAbsence(REDELIVERY, at(hhmm, '02'))).toBe(expected);
    });
  });

  describe('hasPhotoWithin — ảnh báo vắng phải có ít nhất 1 tấm ≤ 500 m', () => {
    it('không ảnh → false', () => {
      expect(hasPhotoWithin([], ABSENCE_MAX_DISTANCE_M)).toBe(false);
    });

    it('chỉ ảnh 800 m hoặc ảnh không GPS → false (ABSENCE_GPS_TOO_FAR)', () => {
      expect(hasPhotoWithin([800, null], ABSENCE_MAX_DISTANCE_M)).toBe(false);
    });

    it('có 1 ảnh 300 m → true; đúng 500 m vẫn tính', () => {
      expect(hasPhotoWithin([800, 300], ABSENCE_MAX_DISTANCE_M)).toBe(true);
      expect(hasPhotoWithin([500], ABSENCE_MAX_DISTANCE_M)).toBe(true);
      expect(hasPhotoWithin([501], ABSENCE_MAX_DISTANCE_M)).toBe(false);
    });
  });

  describe('rescheduleChooseBy + formatVnHourDay — câu báo vắng gửi khách', () => {
    it('báo vắng 18:00 01/12 → chọn trước 15:00 03/12 (báo vắng + 45 giờ)', () => {
      const chooseBy = rescheduleChooseBy(ABSENT_AT);
      expect(chooseBy).toEqual(at('15:00', '03'));
      expect(formatVnHourDay(chooseBy)).toBe('15:00 03/12');
    });

    it('in theo giờ Việt Nam, kể cả mốc qua nửa đêm UTC', () => {
      expect(formatVnHourDay(new Date('2026-12-01T17:05:00Z'))).toBe(
        '00:05 02/12',
      );
    });
  });
});
