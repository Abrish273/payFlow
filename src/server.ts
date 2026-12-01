import { bootstrap } from './bootstrap';

async function main(): Promise<void> {
  const app = await bootstrap();

  const handleSignal = (signal: NodeJS.Signals): void => {
    process.stdout.write(
      `${JSON.stringify({
        timestamp: new Date().toISOString(),
        level: 'info',
        message: 'signal_received',
        signal
      })}\n`
    );
    app
      .shutdown()
      .then(() => process.exit(0))
      .catch(() => process.exit(1));
  };

  process.on('SIGINT', () => handleSignal('SIGINT'));
  process.on('SIGTERM', () => handleSignal('SIGTERM'));
}

main().catch((err: unknown) => {
  process.stderr.write(
    `${JSON.stringify({
      timestamp: new Date().toISOString(),
      level: 'error',
      message: 'startup_failed',
      error: err instanceof Error ? err.message : 'Unknown error'
    })}\n`
  );
  process.exit(1);
});
