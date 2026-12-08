/** What a page of the image sent and logged: the address of each request and each error the browser reported. */
export interface Traffic {
  readonly requests: readonly string[];
  readonly errors: readonly string[];
}

const PROVIDER = /anthropic|openai|generativelanguage|bedrock|azure|mistral|cohere/iu;

/** The requests that left the product's own origin, and of them the ones whose address names a model provider; addresses only, so a report holds no body. */
export function offOrigin(traffic: Traffic, origin: string): { readonly foreign: readonly string[]; readonly provider: readonly string[] } {
  const own = new URL(origin).origin;
  const foreign = traffic.requests.filter((address) => {
    const url = new URL(address);
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.origin !== own;
  });
  return { foreign, provider: traffic.requests.filter((address) => PROVIDER.test(new URL(address).hostname)) };
}
