import type { Pool } from "pg"

export interface MySeller {
  id: string
  slug: string
  displayName: string
  verificationStatus: string
  horseCount: number
}

export async function mySellerAccount(pool: Pool, userId: string): Promise<MySeller | null> {
  const { rows } = await pool.query<MySeller>(
    `select s.id, s.slug, s.display_name as "displayName", s.verification_status as "verificationStatus",
            (select count(*) from horses h where h.seller_account_id = s.id and h.status <> 'withdrawn')::int as "horseCount"
       from seller_accounts s where s.owner_user_id = $1`,
    [userId],
  )
  return rows[0] ?? null
}
