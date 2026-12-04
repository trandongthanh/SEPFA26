import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { CreateOrderDto } from './create-order.dto';

// Chỉ xét câu lỗi của scheduledPickupAt (các field khác cố ý để trống).
const pickupMessages = (scheduledPickupAt: unknown) =>
  validateSync(plainToInstance(CreateOrderDto, { scheduledPickupAt }))
    .filter((error) => error.property === 'scheduledPickupAt')
    .flatMap((error) => Object.values(error.constraints ?? {}));

const MESSAGE =
  'scheduledPickupAt phải là ISO 8601 kèm múi giờ và là ngày giờ có thật (vd 2026-08-05T08:00:00+07:00)';

describe('CreateOrderDto.scheduledPickupAt', () => {
  it('ngày giờ có thật, có múi giờ → không lỗi', () => {
    expect(pickupMessages('2027-02-28T09:00:00+07:00')).toEqual([]);
  });

  it.each([
    '2027-02-31T09:00:00+07:00',
    '2027-13-45T25:00:00+07:00',
    '2027-02-28T09:00:00',
    ['2027-02-28T09:00:00+07:00'],
  ])('%j → đúng một câu lỗi', (value) => {
    expect(pickupMessages(value)).toEqual([MESSAGE]);
  });
});
