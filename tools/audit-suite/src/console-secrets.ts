import { markerPaths } from '../../../services/api/src/testing/audit-markers.js';

/** One thing the console gives out or writes down, by where it was seen. */
export interface Surface {
  readonly where: string;
  readonly text: string;
}

/** The surfaces that hold one of the secrets, plainly, percent-encoded or in base64, with the names of the secrets held. */
export function secretsIn(surfaces: readonly Surface[], secrets: Readonly<Record<string, string>>): string[] {
  return surfaces.flatMap(({ where, text }) =>
    Object.entries(secrets)
      .filter(([, value]) => markerPaths({ text }, [value]).length > 0)
      .map(([name]) => `${where} holds the ${name}`),
  );
}

interface Answered {
  readonly statusCode: number;
  readonly body: string;
  readonly headers: Readonly<Record<string, unknown>>;
}

const LINK = /"link":"[^"]*"/g;

const withoutConnections = (body: string): string => {
  const { items, ...others } = JSON.parse(body) as { items: Record<string, unknown>[] };
  return JSON.stringify({ ...others, items: items.map(({ connection: _allowed, ...item }) => item) });
};

/**
 * What an operation's answer and headers give out, without the two things allowed: the connection field of the list of sources, which only a granted Administrator is given, and the link in the
 * answer that issues it.
 */
export function surfacesOf(name: string, route: string, answer: Answered): Surface[] {
  const allowed = route === 'GET /v1/admin/sources' && answer.statusCode === 200 ? withoutConnections(answer.body) : answer.body;
  return [
    { where: `the answer to ${name} (${answer.statusCode})`, text: allowed.replace(LINK, '"link":""') },
    { where: `the headers of ${name} (${answer.statusCode})`, text: JSON.stringify(answer.headers) },
  ];
}
