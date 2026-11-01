/** A configured authoritative writer owns financial publication exclusively.
 * A source outage must never silently fall back to legacy replacement. */
export const verifiedReportPublicationEnabled = (env = process.env) => env.REPORT_VERIFIED_SYNC_ENABLED === '1';

export const assertLegacyReportPublicationAllowed = (env = process.env) => {
    if (verifiedReportPublicationEnabled(env)) {
        throw Object.assign(new Error('Legacy financial publication is disabled while authoritative sync owns the data.'), {
            code: 'REPORT_LEGACY_PUBLICATION_DISABLED',
            status: 409,
        });
    }
};
