import type { ConsoleOperation } from '../../../services/api/src/testing/console-inventory.js';

/** Of each registered route, what says whether it is the console's. */
export type ConsoleRules = Readonly<Record<string, { readonly releases?: string; readonly events?: readonly { readonly name: string }[] }>>;

/** The record of an export of the audit log: its route serves every export, so neither its name nor its events say so. */
const AUDIT_EXPORT_RECORD = 'GET /v1/exports/:id';

/** A route that only an Administrator may use, as far as its name or its record says. */
const ofTheConsole = (route: string, rule: ConsoleRules[string]): boolean =>
  route === AUDIT_EXPORT_RECORD || route.split(' ')[1]?.startsWith('/v1/admin') === true || (rule.events ?? []).some((event) => event.name.endsWith('.oversight') || event.name.startsWith('audit.export.'));

/** What is wrong with the inventory of the console's operations beside the routes the application registers. */
export function consoleProblems(rules: ConsoleRules, operations: readonly Pick<ConsoleOperation, 'name' | 'route' | 'sent' | 'waits'>[]): string[] {
  const listed = new Set(operations.map((operation) => operation.route));
  const names = operations.map((operation) => operation.name);
  return [
    ...Object.entries(rules).filter(([route, rule]) => ofTheConsole(route, rule) && !listed.has(route)).map(([route]) => `${route} is a route of the console and is not in the inventory`),
    ...[...listed].filter((route) => rules[route] === undefined).map((route) => `${route} is in the inventory and the application registers no such route`),
    ...names.filter((name, at) => names.indexOf(name) !== at).map((name) => `${name} is listed twice`),
    ...operations.filter((operation) => !operation.route.startsWith('GET ') && operation.waits === undefined).map((operation) => `${operation.name} stores and names no test of a demotion while it waits`),
  ];
}
