import Joi from 'joi';

export const createPaymentBodySchema = Joi.object({
  amount: Joi.number().integer().min(1).max(Number.MAX_SAFE_INTEGER).required(),
  currency: Joi.string().valid('ETB').required(),
  reference: Joi.string().trim().min(1).max(100).required()
})
  .unknown(false)
  .prefs({ convert: false, abortEarly: false });

export const createPaymentHeadersSchema = Joi.object({
  'idempotency-key': Joi.string().trim().min(1).max(128).required()
})
  .unknown(true)
  .prefs({ abortEarly: false });

export interface CreatePaymentBody {
  readonly amount: number;
  readonly currency: 'ETB';
  readonly reference: string;
}
