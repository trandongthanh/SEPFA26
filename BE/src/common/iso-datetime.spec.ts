import { parseIsoWithTz } from './iso-datetime';

describe('parseIsoWithTz', () => {
  it.each([
    ['2026-08-05T08:00:00+07:00', '2026-08-05T01:00:00.000Z'],
    ['2026-08-05T01:00:00Z', '2026-08-05T01:00:00.000Z'],
    ['2026-08-04T20:00:00-05:00', '2026-08-05T01:00:00.000Z'],
    ['2026-08-05T08:00+07:00', '2026-08-05T01:00:00.000Z'],
    ['2026-08-05T08:00:00.999999+07:00', '2026-08-05T01:00:00.999Z'],
    ['2028-02-29T09:00:00+07:00', '2028-02-29T02:00:00.000Z'],
    ['2026-12-31T23:59:59+07:00', '2026-12-31T16:59:59.000Z'],
  ])('ngày có thật %s → đúng mốc %s', (value, iso) => {
    expect(parseIsoWithTz(value)?.toISOString()).toBe(iso);
  });

  it.each([
    '2026-02-31T09:00:00+07:00',
    '2027-02-29T09:00:00+07:00',
    '2026-04-31T09:00:00+07:00',
    '2026-08-05T24:00:00+07:00',
  ])('ngày tràn (JS tự đổi sang ngày khác) %s → null', (value) => {
    expect(parseIsoWithTz(value)).toBeNull();
  });

  it.each([
    '2026-13-45T25:00:00+07:00',
    '2026-08-05T25:00:00+07:00',
    '2026-08-05T08:60:00+07:00',
    '2026-08-05T08:00:60+07:00',
    '2026-08-05T08:00:00+25:00',
  ])('không phải ngày giờ (Date ra NaN) %s → null', (value) => {
    expect(parseIsoWithTz(value)).toBeNull();
  });

  it.each([
    '2026-08-05T08:00:00',
    '2026-08-05',
    '',
    20260805,
    null,
    undefined,
    ['2026-08-05T08:00:00+07:00'],
  ])('thiếu múi giờ / không phải chuỗi %j → null', (value) => {
    expect(parseIsoWithTz(value)).toBeNull();
  });
});
