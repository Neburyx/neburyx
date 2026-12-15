import { ExtensionRefusal, localLoginRequestSchema, localLoginResponseSchema, localMfaRequestSchema, type SignInRequest, type SignInRoute } from '@neburyx/contracts';
import { clearedCookie, cookieName, readCookie, setCookie } from '../request-proof/cookies.js';
import { codeStep, passwordStep, refuseOutsider, type LocalSignIn, type SignInCaller } from './sign-in.js';

const BODY_LIMIT = 8 * 1024;

export interface LocalSignInSetting extends LocalSignIn {
  readonly https: boolean;
}

export function localSignInRoutes(installation: () => LocalSignInSetting | undefined): readonly SignInRoute[] {
  const held = (request: SignInRequest) => {
    const signIn = installation();
    const cookie = request.headers['cookie'];
    // the application has refused a request whose value is not proved or has lapsed; asking its age again could answer such a request another way
    const preSession = signIn === undefined ? undefined : readCookie(typeof cookie === 'string' ? cookie : undefined, cookieName('preSession', signIn.https), (text) => text !== '');
    if (signIn === undefined || preSession === undefined) throw new ExtensionRefusal({ code: 'NOT_FOUND' });
    const caller: SignInCaller = { preSession, clientAddress: request.clientAddress, traceId: request.traceId, ...(request.signal === undefined ? {} : { signal: request.signal }) };
    return { signIn, caller };
  };
  const refuseFirst: NonNullable<SignInRoute['refuseFirst']> = async (request) => {
    const signIn = installation();
    if (signIn !== undefined) await refuseOutsider(signIn, request);
  };
  const shared = { method: 'POST', permission: 'public', bodyLimit: BODY_LIMIT, refuseFirst } as const;
  return [
    {
      ...shared,
      url: '/v1/auth/local/login',
      requestSchema: localLoginRequestSchema,
      responseSchema: localLoginResponseSchema,
      handler: async (request) => {
        const { signIn, caller } = held(request);
        return { body: { challenge: await passwordStep(signIn, localLoginRequestSchema.parse(request.body), caller) } };
      },
    },
    {
      ...shared,
      url: '/v1/auth/local/mfa',
      requestSchema: localMfaRequestSchema,
      handler: async (request) => {
        const { signIn, caller } = held(request);
        const token = await codeStep(signIn, localMfaRequestSchema.parse(request.body), caller);
        return { cookies: [setCookie('session', token, signIn.https), clearedCookie('preSession', signIn.https)] };
      },
    },
  ];
}
