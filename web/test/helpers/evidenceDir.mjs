/* Evidence directory for browser fixtures (U101 / U122 / U171).

   Every web/test/*.browser.mjs fixture writes its JSON report and screenshots
   to the directory named by SUNAAR_QA_EVIDENCE_DIR. Check runs point it at a
   scratch folder; only an explicit integration pass regenerates the canonical
   docs/implementation/evidence folder (untracked in git), and the
   fixture-harness owner decides who does that.

   SUNAAR_QA_OUTPUT and SUNAAR_QA_EVIDENCE are accepted as legacy aliases.
   Unset, the fixtures keep today's behaviour: docs/implementation/evidence
   (resolved from the working directory, i.e. the repository root). */
import fs from 'node:fs';
import path from 'node:path';

export const EVIDENCE_DIR_ENV = 'SUNAAR_QA_EVIDENCE_DIR';
export const DEFAULT_EVIDENCE_DIR = 'docs/implementation/evidence';

/** Resolved evidence directory (created if missing). With segments, a path
 *  inside it: evidenceDir('users-browser.json'). */
export const evidenceDir = (...segments) => {
    const root = path.resolve(
        process.env.SUNAAR_QA_EVIDENCE_DIR
        || process.env.SUNAAR_QA_OUTPUT
        || process.env.SUNAAR_QA_EVIDENCE
        || DEFAULT_EVIDENCE_DIR,
    );
    fs.mkdirSync(root, { recursive: true });
    return segments.length ? path.join(root, ...segments) : root;
};

/** True only when a run explicitly named an evidence directory. */
export const evidenceDirRequested = () => Boolean(
    process.env.SUNAAR_QA_EVIDENCE_DIR || process.env.SUNAAR_QA_OUTPUT || process.env.SUNAAR_QA_EVIDENCE,
);

/** Remove a failure screenshot left by an earlier run (U015). Each fixture
 *  calls this at start-up, before any browser launches, with the exact
 *  `<name>-failure.png` it writes on failure and the directory it writes to,
 *  so a passing run never leaves a stale failure screenshot beside a clean
 *  JSON report. A failing run still writes a fresh one. A missing file or an
 *  empty dir (evidence not requested) is a no-op. */
export const clearStaleFailure = (dir, fileName) => {
    if (!dir || !fileName) return;
    fs.rmSync(path.join(dir, fileName), { force: true });
};
