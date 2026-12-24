import { Link } from 'react-router';
import { PageHeading } from './page-heading.js';

export function NotFound() {
  return (
    <section>
      <PageHeading title="Page not found" description="There is no page at this address." />
      <p>
        <Link to="/">Back to Home</Link>
      </p>
    </section>
  );
}
