import type Joi from 'joi';
import type { ErrorDetail } from '../../shared/errors';
import { ValidationError } from '../../shared/errors';

export interface RouteValidationSchemas {
  readonly headers?: Joi.ObjectSchema;
  readonly params?: Joi.ObjectSchema;
  readonly query?: Joi.ObjectSchema;
  readonly body?: Joi.Schema;
}

function formatJoiDetails(error: Joi.ValidationError, source: string): ErrorDetail[] {
  return error.details.map((detail) => ({
    field: detail.path.length > 0 ? `${source}.${detail.path.join('.')}` : source,
    message: detail.message.replace(/"/g, "'")
  }));
}

/**
 * Validates a single request part against a Joi schema and returns the coerced value.
 */
export function validateWithJoi<T>(
  schema: Joi.Schema,
  value: unknown,
  source: 'headers' | 'params' | 'query' | 'body'
): T {
  const allowUnknown = source === 'headers';
  const result = schema.validate(value, {
    abortEarly: false,
    ...(source === 'body' ? {} : { convert: true }),
    allowUnknown
  });

  if (result.error) {
    throw new ValidationError(
      `Invalid request ${source}`,
      formatJoiDetails(result.error, source)
    );
  }

  return result.value as T;
}
