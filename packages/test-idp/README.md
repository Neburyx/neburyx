# Test identity provider

An OpenID Connect provider with synthetic people, for the tests of single sign-on and for trying it by hand. It
listens on the loopback address only, keeps everything in memory and makes new signing keys at every start. It is
not part of any image, and no shipped package may depend on it.

```bash
pnpm dev:idp
```

It prints the issuer URL, the client ID and secret, the redirect URIs it accepts and the people. By default it
listens on port 9400 and accepts the usual addresses of the API (`localhost` and `127.0.0.1`, port 8080) and of the
web server (port 5173). `pnpm dev` picks a free port for each run unless `NEBURYX_DEV_WEB_PORT` fixes one: set it, and
give `http://localhost:<that port>` with `--public-url` (once for each address), as
[Run Neburyx locally](../../docs/run-locally.md#single-sign-on-against-the-test-provider) describes. `--port` changes
the provider's own port.

The client secret is a fixed value for development. Do not use this provider, or that value, anywhere else.

## In a test

```ts
const idp = await startTestIdp({ redirectUris: [callback] });
const back = await testBrowser(idp.issuer).signIn(authorizationUrl, 'ines.investigator');
idp.failNext('wrong-nonce'); // the next token response only
await idp.stop();
```

The faults are `wrong-issuer`, `wrong-audience`, `wrong-nonce`, `unpublished-key`, `expired` and `silent-token`.
