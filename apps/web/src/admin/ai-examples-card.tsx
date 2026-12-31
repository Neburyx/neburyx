import type { AdminAiDataResponse } from '@neburyx/contracts';

export function ExamplesCard({ examples }: { readonly examples: NonNullable<AdminAiDataResponse['policy']>['examples'] }) {
  if (examples.length === 0) return null;
  return (
    <section className="ai-privacy-card" aria-labelledby="ai-examples-title">
      <h2 id="ai-examples-title">Example requests</h2>
      <p>Made-up data, put together the way a real request is. Where a real request holds text from a file of yours, the example shows its name in square brackets.</p>
      {examples.map((example) => (
        <details key={example.title} className="ai-privacy-example">
          <summary>{example.title}</summary>
          {example.sections.map((section) => (
            <section key={section.title}>
              <h3>{section.title}</h3>
              <pre>{section.text}</pre>
            </section>
          ))}
        </details>
      ))}
    </section>
  );
}
