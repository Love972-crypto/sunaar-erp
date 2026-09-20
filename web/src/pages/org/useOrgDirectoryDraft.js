import { useOwnedDraft } from '../../hooks/useOwnedDraft.js';
export { createOwnedDraftSession as createOrgDraftSession } from '../../hooks/useOwnedDraft.js';

// Compatibility boundary: existing Org keys, callers and tests are unchanged.
export const orgDirectoryDraftKey = (actorKey, directory) => ['org', 'directory-draft', actorKey, directory];
export const useOrgDirectoryDraft = (actorKey, directory, empty, sanitize) =>
    useOwnedDraft(orgDirectoryDraftKey(actorKey, directory), empty, sanitize, ['org', 'directory-draft']);