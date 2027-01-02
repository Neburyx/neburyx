import type { Socket } from 'node:net';

/** What a listener that stands where a source should be does. */
export type Behaviour =
  | 'nothing listens'
  | 'answers in another protocol'
  | 'never answers'
  | 'breaks off after the sign-in'
  | 'refuses the sign-in'
  | 'has no such database'
  | 'refuses the read'
  | 'times the transaction out'
  | 'fails the statement'
  | 'fails part way through a result';

const CODES: Partial<Record<Behaviour, string>> = {
  'refuses the sign-in': 'Neo.ClientError.Security.Unauthorized',
  'has no such database': 'Neo.ClientError.Database.DatabaseNotFound',
  'refuses the read': 'Neo.ClientError.Security.Forbidden',
  'times the transaction out': 'Neo.ClientError.Transaction.TransactionTimedOut',
  'fails the statement': 'Neo.ClientError.Statement.SyntaxError',
  'fails part way through a result': 'Neo.ClientError.Statement.ArithmeticError',
};

const [HELLO, GOODBYE, RESET, RUN, BEGIN, PULL, SUCCESS, RECORD, IGNORED, FAILURE] = [0x01, 0x02, 0x0f, 0x10, 0x11, 0x3f, 0x70, 0x71, 0x7e, 0x7f] as const;

const text = (value: string): Buffer => {
  const bytes = Buffer.from(value);
  const head = bytes.length < 16 ? [0x80 + bytes.length] : bytes.length < 256 ? [0xd0, bytes.length] : [0xd1, bytes.length >> 8, bytes.length & 0xff];
  return Buffer.concat([Buffer.from(head), bytes]);
};
const map = (entries: Readonly<Record<string, string>>): Buffer => Buffer.concat([Buffer.from([0xa0 + Object.keys(entries).length]), ...Object.entries(entries).flatMap(([key, value]) => [text(key), text(value)])]);

/** One message of the protocol: a structure with its signature and, but for "ignored", one map, in one chunk. */
function message(signature: number, body?: Buffer): Buffer {
  const held = Buffer.concat([Buffer.from([body === undefined ? 0xb0 : 0xb1, signature]), ...(body === undefined ? [] : [body])]);
  return Buffer.concat([Buffer.from([held.length >> 8, held.length & 0xff]), held, Buffer.from([0, 0])]);
}

/** A list of the one text `x`, for the field names and the one row of a result. */
const one = (): Buffer => Buffer.concat([Buffer.from([0x91]), text('x')]);

/** Speaks version 4.4 of the Neo4j wire protocol as far as it takes to fail in the named way, with `words` as the server's message; `sentFailure` is told of each failure it sends. */
export function fakeBolt(socket: Socket, behaviour: Behaviour, words: string, sentFailure: () => void): void {
  if (behaviour === 'never answers') return;
  if (behaviour === 'answers in another protocol') {
    socket.once('data', () => socket.end(`HTTP/1.1 400 Bad Request\r\n\r\n${words}`));
    return;
  }
  const failure = message(FAILURE, map({ code: CODES[behaviour] ?? '', message: words }));
  let held = Buffer.alloc(0);
  let agreed = false;
  let failed = false;
  let parts: Buffer[] = [];
  const fail = (): void => {
    failed = true;
    sentFailure();
    socket.write(failure);
  };
  const answer = (signature: number): void => {
    if (signature === GOODBYE) socket.end();
    else if (signature === RESET) {
      failed = false;
      socket.write(message(SUCCESS, map({})));
    } else if (failed) socket.write(message(IGNORED));
    else if (signature === HELLO) {
      if (behaviour === 'refuses the sign-in') fail();
      else socket.write(message(SUCCESS, map({ server: 'Neo4j/4.4.0', connection_id: 'bolt-1' })));
    } else if (behaviour === 'breaks off after the sign-in') socket.destroy();
    else if (behaviour === 'fails part way through a result' && signature === RUN) socket.write(message(SUCCESS, Buffer.concat([Buffer.from([0xa1]), text('fields'), one()])));
    else if (behaviour === 'fails part way through a result' && signature === PULL) {
      socket.write(message(RECORD, one()));
      fail();
    } else if ((signature === BEGIN && behaviour === 'has no such database') || (signature === RUN && behaviour !== 'has no such database')) fail();
    else socket.write(message(SUCCESS, map({})));
  };
  socket.on('data', (data) => {
    held = Buffer.concat([held, data]);
    if (!agreed) {
      if (held.length < 20) return;
      agreed = true;
      held = held.subarray(20);
      socket.write(Buffer.from([0, 0, 4, 4]));
    }
    while (held.length >= 2) {
      const size = held.readUInt16BE(0);
      if (held.length < size + 2) return;
      const part = held.subarray(2, size + 2);
      held = held.subarray(size + 2);
      // an empty chunk ends a message; one with nothing before it only keeps the connection open
      if (size > 0) parts.push(part);
      else if (parts.length > 0) {
        const signature = Buffer.concat(parts)[1] ?? 0;
        parts = [];
        answer(signature);
      }
    }
  });
}
