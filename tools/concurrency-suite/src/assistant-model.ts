import { createServer } from 'node:http';

/** A stand-in for the model service on the loopback address, for turns that run together. */
export interface AssistantModel {
  readonly baseUrl: string;
  /** How many requests carried the result of a read of the source: the next steps the model was asked for. */
  steps(): number;
  close(): Promise<void>;
}

type Json = Record<string, unknown>;

const isJson = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);

/** What a request holds of its turn: whether it offers tools, whether it offers `answer` alone, how many results of reads it carries and whether the answer was given. */
function stateOf(body: string): { tools: readonly string[] | undefined; results: number; answered: boolean } {
  const parsed: unknown = JSON.parse(body);
  const request = isJson(parsed) ? parsed : {};
  const tools = Array.isArray(request['tools']) ? request['tools'].filter(isJson).map((entry) => String(entry['name'])) : undefined;
  const messages = Array.isArray(request['messages']) ? request['messages'].filter(isJson) : [];
  const blocks = messages.flatMap((message) => (Array.isArray(message['content']) ? message['content'].filter(isJson) : []));
  const answered = blocks.some((block) => block['type'] === 'tool_use' && block['name'] === 'answer');
  const results = blocks.filter((block) => block['type'] === 'tool_result').length - (answered ? 1 : 0);
  return { tools, results, answered };
}

const toolUse = (id: number, name: string, input: Json): Json[] => [{ type: 'tool_use', id: `toolu_${name}_${id}`, name, input }];
const ANSWER = { blocks: [{ kind: 'sentences', sentences: [{ text: 'A node is listed.', cites: ['r1'] }] }] };

/**
 * The model of the assistant as a load sees it, answering each request from its own body and keeping nothing between requests, so that turns running together do not meet: the router sends every turn to the intent of the node H-1, the agent
 * reads once (the intent the router named), then the node H-2, then answers with a sentence that cites the first read, and ends with the closing text.
 */
export async function startAssistantModel(): Promise<AssistantModel> {
  let sent = 0;
  const bodies: string[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      bodies.push(body);
      sent += 1;
      const { tools, results, answered } = stateOf(body);
      let content: Json[];
      if (tools === undefined) content = [{ type: 'text', text: JSON.stringify({ route: 'ask', intent: 'nodeById', entities: { id: 'H-1' } }) }];
      else if (answered) content = [{ type: 'text', text: 'Done.' }];
      else if (tools.length === 1 && tools[0] === 'answer') content = toolUse(sent, 'answer', ANSWER);
      else if (results === 0) content = toolUse(sent, 'nodeById', { id: 'H-1' });
      else if (results === 1) content = toolUse(sent, 'nodeById', { id: 'H-2' });
      else content = toolUse(sent, 'answer', ANSWER);
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ id: `msg_${sent}`, type: 'message', role: 'assistant', model: 'claude-haiku-5-5', content, stop_reason: content.some((block) => block['type'] === 'tool_use') ? 'tool_use' : 'end_turn', usage: { input_tokens: 3, output_tokens: 4 } }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('the model stand-in has no port');
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    steps: () => bodies.filter((body) => stateOf(body).results > 0).length,
    close: () => {
      server.closeAllConnections();
      return new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
