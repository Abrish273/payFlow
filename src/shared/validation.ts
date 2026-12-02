import Joi from 'joi';

export const uuidParamSchema = Joi.object({
  id: Joi.string().uuid({ version: 'uuidv4' }).required()
})
  .unknown(false)
  .prefs({ abortEarly: false });

export const paginationQuerySchema = Joi.object({
  limit: Joi.number().integer().min(1).max(100).default(20),
  offset: Joi.number().integer().min(0).max(100000).default(0)
})
  .unknown(false)
  .prefs({ abortEarly: false });

export interface PaginationParams {
  readonly limit: number;
  readonly offset: number;
}

export interface PaginatedResult<T> {
  readonly data: readonly T[];
  readonly pagination: {
    readonly limit: number;
    readonly offset: number;
    readonly total: number;
  };
}
