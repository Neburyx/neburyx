import { Link } from 'react-router';
import { PageHeading } from './page-heading.js';

export function NotFound({ hideSource = false }: { readonly hideSource?: boolean }) {
  return (
    <section>
      <PageHeading source={hideSource ? null : undefined} title="Page not found" description="There is no page at this address." />
      <p>
        <Link to="/">Back to Home</Link>
      </p>
    </section>
  );
}
