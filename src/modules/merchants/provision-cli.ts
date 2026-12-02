import { loadConfig } from '../../config/env';
import { createDatabasePool } from '../../infrastructure/database/pool';
import { provisionMerchant } from './merchant.service';

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const nameIdx = args.indexOf('--name');
  const name = nameIdx >= 0 ? args[nameIdx + 1] : undefined;

  if (!name || name.trim().length === 0) {
    process.stderr.write('Usage: npm run provision -- --name "Merchant Name"\n');
    process.exitCode = 1;
    return;
  }

  const config = loadConfig();
  const pool = createDatabasePool({
    connectionString: config.databaseUrl,
    max: 2,
    idleTimeoutMillis: config.dbIdleTimeoutMs,
    connectionTimeoutMillis: config.dbConnectionTimeoutMs,
    statementTimeoutMillis: config.dbStatementTimeoutMs
  });

  try {
    const result = await provisionMerchant(pool, { name: name.trim(), env: 'test' });
    process.stdout.write(
      JSON.stringify(
        {
          merchantId: result.merchant.id,
          name: result.merchant.name,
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
