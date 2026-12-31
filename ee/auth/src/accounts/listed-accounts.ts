/** Which rows of `users` are accounts of the identity mode: `$mode` and `$issuer` are the numbers of the query parameters. The seeded local workspace account is never one. */
export const accountsOfMode = (mode: number, issuer: number): string =>
  `(u.issuer, u.subject) <> ('local', 'local')
        AND (($${mode}::text = 'user_based' AND u.issuer = 'local' AND NOT u.break_glass)
          OR ($${mode}::text = 'sso' AND (u.issuer = $${issuer} OR u.break_glass)))`;
