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

export class SellerError extends Error {}

export function slugify(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60) || "item"
}

/** Finds a free slug by appending -2, -3 ... */
export async function uniqueSlug(pool: Pool, table: "seller_accounts" | "horses" | "sale_events", base: string): Promise<string> {
  const root = slugify(base)
  const { rows } = await pool.query<{ slug: string }>(`select slug from ${table} where slug = $1 or slug like $2`, [root, `${root}-%`])
  const taken = new Set(rows.map((r) => r.slug))
  if (!taken.has(root)) return root
  for (let i = 2; ; i++) if (!taken.has(`${root}-${i}`)) return `${root}-${i}`
}

export async function createSellerAccount(
  pool: Pool,
  userId: string,
  input: { displayName: string; accountType: string; locationText?: string; bio?: string },
): Promise<MySeller> {
  const name = input.displayName.trim()
  if (name.length < 2) throw new SellerError("Enter the name buyers will see")
  if (!["individual", "trainer", "stud", "enterprise"].includes(input.accountType)) throw new SellerError("Choose a seller type")
  if (await mySellerAccount(pool, userId)) throw new SellerError("You already have a seller profile")
  const slug = await uniqueSlug(pool, "seller_accounts", name)
  await pool.query(
    `insert into seller_accounts (owner_user_id, slug, display_name, account_type, location_text, bio, verification_status)
     values ($1, $2, $3, $4, $5, $6, 'pending')`,
    [userId, slug, name, input.accountType, input.locationText?.trim() || null, input.bio?.trim() || null],
  )
  return (await mySellerAccount(pool, userId))!
}
