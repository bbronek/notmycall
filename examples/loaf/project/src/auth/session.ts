const DAY = 24 * 60 * 60;

export const SESSION_SECONDS = 30 * DAY;
export const SIGN_IN_LINK_SECONDS = 15 * 60;

export function sessionCookie(id: string): string {
  return `session=${id}; Max-Age=${SESSION_SECONDS}; HttpOnly; Secure; SameSite=Lax`;
}
