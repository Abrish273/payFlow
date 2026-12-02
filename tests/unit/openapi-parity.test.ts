import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import YAML from 'yaml';
import { createPaymentBodySchema } from '../../src/modules/payments/payment.schemas';
import { paginationQuerySchema } from '../../src/shared/validation';

interface OpenApiDoc {
  info: { version: string };
  paths: Record<string, Record<string, unknown>>;
  components: {
    schemas: {
      CreatePaymentRequest: {
        required: string[];
        additionalProperties: boolean;
        properties: {
          amount: { minimum: number; maximum: number; type: string };
          currency: { enum: string[] };
          reference: { minLength: number; maxLength: number };
        };
      };
    };
    parameters: {
      LimitParam: { schema: { minimum: number; maximum: number; default: number } };
      OffsetParam: { schema: { minimum: number; maximum: number; default: number } };
    };
  };
}

describe('Joi / OpenAPI 3.1 parity', () => {
  const specPath = path.resolve(process.cwd(), 'docs/openapi.yaml');
  const spec = YAML.parse(fs.readFileSync(specPath, 'utf8')) as OpenApiDoc;

  it('documents all v1.0.0 routes and version 1.0.0', () => {
    expect(spec.info.version).toBe('1.0.0');
    expect(Object.keys(spec.paths)).toEqual(
      expect.arrayContaining([
        '/health/live',
        '/health/ready',
        '/api/v1/payments',
        '/api/v1/payments/{id}',
        '/api/v1/payments/{id}/cancel',
        '/api/v1/transactions',
        '/api/v1/transactions/{id}',
        '/api/v1/accounts',
        '/api/v1/accounts/{id}/balance',
        '/api/v1/accounts/{id}/entries'
      ])
    );
  });

  it('matches CreatePaymentRequest constraints between Joi and OpenAPI', () => {
    const schema = spec.components.schemas.CreatePaymentRequest;
    expect(schema.additionalProperties).toBe(false);
    expect(schema.required).toEqual(['amount', 'currency', 'reference']);
    expect(schema.properties.amount.minimum).toBe(1);
    expect(schema.properties.amount.maximum).toBe(Number.MAX_SAFE_INTEGER);
    expect(schema.properties.currency.enum).toEqual(['ETB']);
    expect(schema.properties.reference.minLength).toBe(1);
    expect(schema.properties.reference.maxLength).toBe(100);

    // Joi rejects non-numeric string (convert: false), float, leading/trailing whitespace, unknown fields
    expect(
      createPaymentBodySchema.validate({
        amount: '1000',
        currency: 'ETB',
        reference: 'order-1'
      }).error
    ).toBeDefined();

    expect(
      createPaymentBodySchema.validate({
        amount: 100.5,
        currency: 'ETB',
        reference: 'order-1'
      }).error
    ).toBeDefined();

    expect(
      createPaymentBodySchema.validate({
        amount: 1000,
        currency: 'ETB',
        reference: ' order-1 '
      }).error
    ).toBeDefined();

    expect(
      createPaymentBodySchema.validate({
        amount: 1000,
        currency: 'ETB',
        reference: 'order-1',
        extra: true
      }).error
    ).toBeDefined();

    expect(
      createPaymentBodySchema.validate({
        amount: 1000,
        currency: 'ETB',
        reference: 'order-1'
      }).error
    ).toBeUndefined();
  });

  it('matches pagination query defaults and bounds between Joi and OpenAPI', () => {
    const limitSchema = spec.components.parameters.LimitParam.schema;
    const offsetSchema = spec.components.parameters.OffsetParam.schema;
    expect(limitSchema.minimum).toBe(1);
    expect(limitSchema.maximum).toBe(100);
    expect(limitSchema.default).toBe(20);
    expect(offsetSchema.minimum).toBe(0);
    expect(offsetSchema.default).toBe(0);

    const parsed = paginationQuerySchema.validate({}).value as {
      limit: number;
      offset: number;
    };
    expect(parsed).toEqual({ limit: 20, offset: 0 });
  });
});
