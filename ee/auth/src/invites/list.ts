import { SYSTEM_ACTOR_ID, type InviteListRead, type InviteListRequest } from '@neburyx/contracts';
import type pg from 'pg';

interface Row {
  open: number;
  links: number;
  older: boolean;
  id: string | null;
  at: string;
  email: string | null;
  login_name: string;
  role: 'administrator' | 'investigator' | 'viewer';
  issuer_name: string | null;
  expires_at: Date;
  expired: boolean;
  used_at: Date | null;
}

/**
 * One page of the invites, newest first, in one statement, so the page and the counts are of one state. An invite taken back
 * before its end is in neither; one replaced after its end stays, as expired.
 */
export async function listInvites(pool: pg.Pool, { after, limit, days, issuedBy }: InviteListRequest): Promise<InviteListRead> {
  const answer = await pool.query<Row>(
    `WITH invites AS (
       SELECT i.id, i.created_at, i.email, i.login_name, i.role, i.created_by, i.expires_at, i.used_at, i.revoked_at,
              i.created_at >= statement_timestamp() - make_interval(days => $3) AS recent
         FROM user_invites i
        WHERE i.purpose = 'invite' AND (i.revoked_at IS NULL OR i.revoked_at >= i.expires_at) AND ($6::uuid IS NULL OR i.created_by = $6::uuid)
     )
     SELECT counted.open, counted.links, counted.older, page.id, page.created_at::text AS at, page.email, page.login_name, page.role,
            CASE WHEN page.created_by = $4::uuid THEN NULL ELSE issuer.display_name END AS issuer_name,
            page.expires_at, page.expires_at <= statement_timestamp() AS expired, page.used_at
       FROM (SELECT (SELECT COUNT(*) FROM invites WHERE used_at IS NULL AND revoked_at IS NULL AND expires_at > statement_timestamp())::integer AS open,
                    EXISTS (SELECT 1 FROM invites WHERE NOT recent) AS older,
                    (SELECT COUNT(*) FROM user_invites WHERE purpose <> 'invite' AND created_by = $6::uuid AND used_at IS NULL AND revoked_at IS NULL AND expires_at > statement_timestamp())::integer AS links) AS counted
       LEFT JOIN LATERAL (
         SELECT * FROM invites i
          WHERE i.recent AND ($1::timestamptz IS NULL OR (i.created_at, i.id) < ($1::timestamptz, $2::uuid))
          ORDER BY i.created_at DESC, i.id DESC
          LIMIT $5
       ) AS page ON true
       LEFT JOIN users issuer ON issuer.id = page.created_by
      ORDER BY page.created_at DESC, page.id DESC`,
    [after?.at ?? null, after?.id ?? null, days, SYSTEM_ACTOR_ID, limit, issuedBy ?? null],
  );
  const [first] = answer.rows;
  if (first === undefined) throw new Error('the invite read answered nothing');
  return {
    open: first.open,
    openRecoveryLinks: first.links,
    older: first.older,
    invites: answer.rows.flatMap((row) => (row.id === null ? [] : [{ id: row.id, at: row.at, email: row.email, signInName: row.login_name, role: row.role, issuerName: row.issuer_name, expiresAt: row.expires_at, expired: row.expired, usedAt: row.used_at }])),
  };
}
