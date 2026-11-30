import { serveOptions } from './serve-options.ts';
import { createSupportServer } from './support-server.ts';

const [folder, port, mode = ''] = process.argv.slice(2);
if (folder === undefined || port === undefined || (mode !== '' && mode !== 'two-sources' && mode !== 'insurance')) throw new Error('usage: serve.ts <built web folder> <port> [two-sources|insurance]');
createSupportServer(serveOptions(folder, mode)).listen(Number(port), '127.0.0.1');
