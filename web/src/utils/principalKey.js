/** Cache ownership ignores display-only /me changes and canonicalizes branch IDs. */
export const principalKey = user => JSON.stringify([
    user?.account_type ?? '', String(user?.id ?? user?.sub ?? ''), user?.role ?? '',
    [...new Set((Array.isArray(user?.branch_ids) ? user.branch_ids : []).map(String))].sort(),
]);
