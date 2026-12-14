"use client"

import { twoFactorClient } from "better-auth/client/plugins"
import { createAuthClient } from "better-auth/react"

export const BASE_PATH = process.env.NEXT_PUBLIC_BASE_PATH ?? ""

export const authClient = createAuthClient({
  basePath: `${BASE_PATH}/api/auth`,
  plugins: [twoFactorClient()],
})
