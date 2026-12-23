import { entityFields } from '../../common/decorators/sparse-fields.decorator';
import { Payment } from './payment.entity';
import { Refund } from './refund.entity';

/** Paths accepted by `?fields=` wherever payments are returned. */
export const PAYMENT_FIELDS = [...entityFields(Payment), 'metadata.*'];
export const REFUND_FIELDS = entityFields(Refund);
export const PAYMENT_DETAIL_FIELDS = [
  ...PAYMENT_FIELDS,
  'refunds',
  ...entityFields(Refund, 'refunds.'),
];
