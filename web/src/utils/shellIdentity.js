/* Who is signed in, for the shell (SH-01). Showroom PCs are shared by many
   staff, so the old sidebar footer and top-bar chip always named the account:
   its full name, and its role label when the account has one. The same two
   fields the access-denied page already shows ("Signed in as …").

   No role label means no role at all (the old rule: an empty chip drew a
   blank capsule beside Sign out), and nothing is ever made up from the raw
   role string. With neither field there is nothing to show: null. */
const text = (value) => (typeof value === 'string' ? value.trim() : '');

export const shellIdentity = (user) => {
    const name = text(user?.full_name);
    const role = text(user?.role_display);
    if (!name && !role) return null;
    return { name, role, label: [name, role].filter(Boolean).join(' · ') };
};
