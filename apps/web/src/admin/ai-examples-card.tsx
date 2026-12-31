import type { AdminAiDataResponse } from '@neburyx/contracts';

export function ExamplesCard({ examples }: { readonly examples: NonNullable<AdminAiDataResponse['policy']>['examples'] }) {
  if (examples.length === 0) return null;
  return (
    <section className="ai-privacy-card" aria-labelledby="ai-examples-title">
      <h2 id="ai-examples-title">What the model receives</h2>
      <p>Made-up data, put together the way a real request is. Where a real request holds text from a file of yours, the example shows its name in square brackets. Which reads a tool step offers depends on the deployment, the source and the person, so the example of tool steps shows a sample.</p>
      {examples.map((example) => (
        <details key={example.title} className="ai-privacy-example">
          <summary>{example.title}</summary>
          {example.sections.map((section) => (
            <section key={section.title}>
              <h3>{section.title}</h3>
              <pre tabIndex={0} aria-label={`${example.title}: ${section.title}`} role="region">{section.text}</pre>
            </section>
          ))}
        </details>
      ))}
    </section>
  );
}
