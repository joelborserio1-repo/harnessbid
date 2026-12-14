/**
 * What Sentry may collect: nothing about the person. No user fields, cookies, headers,
 * query strings or request/response bodies (bodies would include bid amounts and
 * sign-in details). Errors keep their stack trace, URL path and our own tags.
 */
export const SENTRY_DATA_COLLECTION = {
  userInfo: false,
  cookies: false,
  httpHeaders: false,
  httpBodies: [],
  urlQueryParams: false,
} as const
