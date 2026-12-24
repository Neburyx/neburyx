import type { AuditRule } from '../../../services/api/src/audit/route-rules.js';
import { PATHS, RELEASING_NOTHING } from './paths.ts';

export type Rules = Readonly<Record<string, Pick<AuditRule, 'releases'>>>;

export interface Listed {
  readonly paths: Readonly<Record<string, readonly string[]>>;
  readonly releasingNothing: Readonly<Record<string, string>>;
}

/** What is wrong with the list of read paths beside the routes the application registers, each with what its audit rule says it hands out. */
export function routeProblems(rules: Rules, { paths, releasingNothing }: Listed = { paths: PATHS, releasingNothing: RELEASING_NOTHING }): string[] {
  const registered = Object.keys(rules);
  const listed = [...Object.values(paths).flat(), ...Object.keys(releasingNothing)];
  return [
    ...registered.filter((route) => !listed.includes(route)).map((route) => `${route} is on no read path and is not listed as releasing nothing`),
    ...[...new Set(listed.filter((route, at) => listed.indexOf(route) !== at))].map((route) => `${route} is listed twice`),
    ...listed.filter((route) => !registered.includes(route)).map((route) => `${route} is listed and the application registers no such route`),
    ...Object.entries(releasingNothing).filter(([, why]) => why === '').map(([route]) => `${route} is listed as releasing nothing with no reason`),
    ...Object.keys(releasingNothing).filter((route) => rules[route]?.releases === 'source').map((route) => `${route} is listed as releasing nothing and its audit rule says it releases source data`),
  ];
}
