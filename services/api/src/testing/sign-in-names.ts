import type { SignInNames } from '@neburyx/ee-auth';

export const signInNames: SignInNames = {
  normalize: (name) => name.toLowerCase(),
  lock: async (client, name) => {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [JSON.stringify(['sign-in-name', name])]);
  },
};
