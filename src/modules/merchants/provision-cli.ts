import { loadConfig } from '../../config/env';
import { createDatabasePool } from '../../infrastructure/database/pool';
import { provisionMerchant } from './merchant.service';

function readArg(args: readonly string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  return idx >= 0 ? args[idx + 1] : undefined;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const name = readArg(args, '--name');
  const rawEnv = readArg(args, '--env') ?? 'test';
  const rawScopes = readArg(args, '--scopes');

  if (!name || name.trim().length === 0 || (rawEnv !== 'test' && rawEnv !== 'live')) {
    process.stderr.write(
      'Usage: npm run provision -- --name "Merchant Name" [--env test|live] [--scopes payments:write,payments:read]\n'
    );
    process.exitCode = 1;
    return;
  }

  const scopes = rawScopes
    ? rawScopes
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
    : undefined;

  const config = loadConfig();
  const pool = createDatabasePool({
    connectionString: config.databaseUrl,
    max: 2,
    idleTimeoutMillis: config.dbIdleTimeoutMs,
    connectionTimeoutMillis: config.dbConnectionTimeoutMs,
    statementTimeoutMillis: config.dbStatementTimeoutMs
  });

  try {
    const result = await provisionMerchant(pool, {
      name: name.trim(),
      env: rawEnv,
      ...(scopes && scopes.length > 0 ? { scopes } : {})
    });
    process.stdout.write(
      JSON.stringify(
        {
          merchantId: result.merchant.id,
          name: result.merchant.name,
          status: result.merchant.status,
          apiKey: result.rawKey,
          keyPrefix: result.keyPrefix,
          payableAccountId: result.payableAccountId
        },
        null,
        2
      ) + '\n'
    );
  } finally {
    await pool.close();
  }
}

void main();
