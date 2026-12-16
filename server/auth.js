import crypto from 'crypto';

// Fixed logins from env, the same variables funnel-op uses:
//   MASTER_USERNAME + MASTER_PASSWORD, and/or MASTER_USERS="name:password,name2:password2".
// Usernames ignore case; passwords may contain ':' but not ','.

export function parseUsers(value) {
    return String(value || '').split(',').map((entry) => {
        entry = entry.trim();
        const i = entry.indexOf(':');
        return i < 0 ? null : { username: entry.slice(0, i).trim(), password: entry.slice(i + 1) };
    }).filter((a) => a && a.username && a.password);
}

export function accountsFromEnv(env) {
    const first = env.MASTER_USERNAME && env.MASTER_PASSWORD
        ? [{ username: env.MASTER_USERNAME.trim(), password: env.MASTER_PASSWORD }] : [];
    return [...first, ...parseUsers(env.MASTER_USERS)];
}

const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest();
const sameText = (a, b) => crypto.timingSafeEqual(sha256(a), sha256(b));

// Returns the account's own username on a match, else null. Every account and both
// fields are compared so timing does not reveal which part was wrong.
export function checkCredentials(accounts, username, password) {
    if (typeof username !== 'string' || typeof password !== 'string') return null;
    const u = username.trim().toLowerCase();
    let match = null;
    for (const a of accounts) {
        const userOk = sameText(u, a.username.toLowerCase());
        const passOk = sameText(password, a.password);
        if (userOk && passOk && !match) match = a.username;
    }
    return match;
}

export const SESSION_COOKIE = 'autobot_session';
const COOKIE_MAX_AGE_S = 30 * 24 * 60 * 60;

export function readCookie(header, name) {
    for (const part of String(header || '').split(';')) {
        const i = part.indexOf('=');
        if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
    }
    return '';
}

export function sessionCookie(token, { secure }) {
    return `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${COOKIE_MAX_AGE_S}${secure ? '; Secure' : ''}`;
}

export function clearedSessionCookie({ secure }) {
    return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? '; Secure' : ''}`;
}
