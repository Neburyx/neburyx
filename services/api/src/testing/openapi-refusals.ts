import { buildOpenApiDocument } from '@neburyx/contracts';
import { z } from 'zod';

const operationSchema = z.object({ responses: z.record(z.string(), z.looseObject({ description: z.string() })) });
const paths = buildOpenApiDocument().paths;

/** Whether the document says of the route, written as `GET /v1/x/{id}` or `GET /v1/x/:id`, that the record of the type rules can refuse it: that it differs under 503, and that it cannot be read under 500. */
export function documentsRulesRefusal(route: string): readonly [boolean, boolean] {
  const [method = '', path = ''] = route.split(' ');
  const methods = z.record(z.string(), z.unknown()).parse(paths[path.replace(/:(\w+)/g, '{$1}')]);
  const { responses } = operationSchema.parse(methods[method.toLowerCase()]);
  const says = (status: string): boolean => responses[status]?.description.includes('recorded type rules') === true;
  return [says('503'), says('500')];
}
