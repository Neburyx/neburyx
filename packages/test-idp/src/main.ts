import { runDevIdp } from './cli.js';

const idp = await runDevIdp(process.argv.slice(2), (text) => process.stdout.write(text));

for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => void idp.stop().then(() => process.exit(0)));
