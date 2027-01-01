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

/** The operations whose success is the one answer an issued link is allowed in. */
const ISSUES_A_LINK: readonly string[] = ['POST /v1/admin/users', 'POST /v1/admin/users/:id/reset-password', 'POST /v1/admin/users/:id/reset-mfa'];

const withoutHosts = (body: string): string => {
  const { items, ...others } = JSON.parse(body) as { items: { connection?: Record<string, unknown> }[] };
  return JSON.stringify({
    ...others,
    items: items.map(({ connection, ...item }) => {
      if (connection === undefined) return item;
      const { host: _allowed, ...rest } = connection;
      return { ...item, connection: rest };
    }),
  });
};

const withoutIssuedLink = (body: string): string => {
  const { link: _allowed, ...others } = JSON.parse(body) as Record<string, unknown>;
  return JSON.stringify(others);
};

function searched(route: string, answer: Answered): string {
  if (answer.statusCode !== 200) return answer.body;
  if (route === 'GET /v1/admin/sources') return withoutHosts(answer.body);
  return ISSUES_A_LINK.includes(route) ? withoutIssuedLink(answer.body) : answer.body;
}

/**
 * What an operation's answer and headers give out, without the two things allowed: the host in the connection field of the list of sources, which only a granted Administrator is given, and the link
 * in the answer that issues it.
 */
export function surfacesOf(name: string, route: string, answer: Answered): Surface[] {
  return [
    { where: `the answer to ${name} (${answer.statusCode})`, text: searched(route, answer) },
    { where: `the headers of ${name} (${answer.statusCode})`, text: JSON.stringify(answer.headers) },
  ];
}
