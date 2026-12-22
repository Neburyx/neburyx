import { assistantTurnAnswerSchema, sentencesOfBlocks } from '@neburyx/contracts';
import { finishAll, startRig, type HttpAnswer, type Rig, type RigOptions, type Route } from './rig.js';

export interface ExpandTiming {
  /** Milliseconds of the suite's clock from the start of the manual expand to its answer. */
  readonly expandMs: number;
  /** How many AI requests held or waited for a slot of the person or the source when the expand started. */
  readonly aiInFlight: number;
  /** What each AI request was answered once the expand was done, with the kind of the request: the status and, for an answer with a status of its own, that status. */
  readonly aiAnswers: readonly { readonly kind: Route; readonly status: number; readonly outcome: string; readonly body: unknown }[];
}

export interface LoadScenario {
  /** AI requests in flight when the manual expand starts, by default half Ask questions and half summary clicks, whose reads the core marks as AI reads. */
  readonly aiRequests: number;
  /** How long the scripted source takes to answer a read, in the suite's clock. */
  readonly readMs: number;
  /** The share of each pool of slots AI reads may hold; absent, all of it. */
  readonly aiShare?: number;
  /** The kinds of AI request, used in turn; absent, Ask questions and summary clicks. */
  readonly kinds?: readonly Route[];
}

const DEFAULT_KINDS: readonly Route[] = ['ask', 'summary'];

/**
 * Waits until every request not yet answered is at the person's slots, waiting for one or holding one with its read at the source. From there nothing moves until the test answers a read or moves the
 * clock, so what a run measures does not depend on how long loopback I/O, the model or a check worker took.
 */
async function atRest(rig: Rig, unanswered: () => number): Promise<void> {
  await rig.until(() => {
    const { held, waiting } = rig.personHolds();
    return rig.held.length === held && held + waiting === unanswered();
  }, 'every unanswered request is at the slots');
}

/** Answers every read held at the source, then lets `readMs` of the suite's clock pass, each once the requests are at rest. */
async function pass(rig: Rig, readMs: number, unanswered: () => number): Promise<void> {
  await atRest(rig, unanswered);
  for (const read of rig.held.splice(0)) read.answer();
  await atRest(rig, unanswered);
  await rig.advance(readMs);
}

/** The status an answer body states, or the code of its error. */
function outcomeOf(body: HttpAnswer['body']): string {
  if (typeof body !== 'object' || body === null) return 'none';
  if ('status' in body && typeof body.status === 'string') return body.status;
  return 'error' in body && typeof body.error === 'object' && body.error !== null && 'code' in body.error && typeof body.error.code === 'string' ? body.error.code : 'none';
}

let lastRun = (): string => 'no manual expand was started';

/** The step the latest timed manual expand reached and what its rig holds: a case that ends on its time limit says nothing else of where it was. */
export const whereTheLastRunWas = (): string => lastRun();

/** Times one manual expand of the person's own while `aiRequests` AI requests of the same person are running. `base` gives the rig the extension, the summarizer and the classifier. */
export async function timeManualExpand(base: RigOptions, scenario: LoadScenario): Promise<ExpandTiming> {
  let step = 'starting the rig';
  let state = (): string => '';
  lastRun = () => `${scenario.aiRequests} AI requests, read time ${scenario.readMs}: ${step}${state()}`;
  const rig = await startRig({ ...base, summary: true, ...(scenario.aiShare === undefined ? {} : { aiShare: scenario.aiShare }) });
  try {
    const kinds = scenario.kinds ?? DEFAULT_KINDS;
    let sent = 0;
    let done = 0;
    const unanswered = (): number => sent - done;
    state = () => `; ${unanswered()} unanswered, ${rig.held.length} reads held at the source, slots ${JSON.stringify(rig.personHolds())}`;
    const send = (route: Route): Promise<HttpAnswer> => {
      sent += 1;
      return rig.http(undefined, route).then((answer) => ((done += 1), answer));
    };
    const ai = Array.from({ length: scenario.aiRequests }, (_, index) => send(kinds[index % kinds.length] ?? 'ask'));
    step = 'waiting for the AI requests to reach the slots';
    await atRest(rig, unanswered);
    const person = rig.personHolds();
    const aiInFlight = person.held + person.waiting;
    const startedAt = rig.now();
    let answered = false;
    const expand = send('expand').then((answer) => ((answered = true), answer));
    for (let turn = 0; turn < 400 && !answered; turn += 1) {
      step = `answering reads for the manual expand, pass ${turn}`;
      await pass(rig, scenario.readMs, unanswered);
    }
    if (!answered) throw new Error('the manual expand was not answered');
    const expandMs = rig.now() - startedAt;
    const answer = await expand;
    if (answer.status !== 200) throw new Error(`the manual expand was answered ${answer.status}`);
    step = 'ending the AI requests';
    await finishAll(rig, ai);
    const aiAnswers = (await Promise.all(ai)).map((each, index) => ({ kind: kinds[index % kinds.length] ?? 'ask', status: each.status, outcome: outcomeOf(each.body), body: each.body }));
    return { expandMs, aiInFlight, aiAnswers };
  } finally {
    step = `closing the rig, after ${step}`;
    await rig.close();
    step = 'closed';
  }
}

/** What is wrong with the assistant turns among AI requests answered, as lines to assert on (none when every one reached the answer check): a turn must be answered 200 with the checked sentence of the stand-in model and its citation, after both of its reads. */
export function assistantTurnProblems(answers: ExpandTiming['aiAnswers']): string[] {
  return answers
    .filter((answer) => answer.kind === 'assistant')
    .flatMap((answer, index) => {
      const parsed = assistantTurnAnswerSchema.safeParse(answer.body);
      if (answer.status !== 200 || !parsed.success) return [`turn ${index}: status ${answer.status}, ${answer.outcome}`];
      const turn = parsed.data;
      if (turn.status !== 'answered' || !('blocks' in turn) || !('reads' in turn) || turn.reads === undefined) return [`turn ${index}: ${turn.status} by ${'route' in turn ? turn.route : 'no route'}`];
      const sentences = sentencesOfBlocks(turn.blocks);
      const checked = sentences.length === 1 && sentences[0]?.text === 'A node is listed.' && sentences[0].cites.join() === 'r1' && turn.citations.some((citation) => citation.key === 'r1');
      const reads = turn.reads.map((read) => (read.read ? read.subject : undefined));
      const readsInOrder = reads.length === 2 && reads[0] === 'H-1' && reads[1] === 'H-2';
      return readsInOrder && checked ? [] : [`turn ${index}: reads ${JSON.stringify(reads)}, ${sentences.length} sentences`];
    });
}
