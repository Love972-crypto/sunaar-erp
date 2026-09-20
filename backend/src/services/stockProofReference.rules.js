/* Pure stock-proof reference rules (no database import).

   OQ-08 interim completeness: a showroom whose stock fetch returned rows but
   has no source manifest may order; every capacity scope stamped from such a
   publication carries a source reference that starts with
   INTERIM_STOCK_REFERENCE_PREFIX (stockStorage.service.js writes it). Pure
   rule modules such as orderCapacity.rules.js read the prefix from here, so
   they never pull in config/db.js (and its dotenv read) just for a string
   check.

   stockSnapshotProof.service.js RE-EXPORTS both from here, so there is one
   definition; backend/test/orderCapacity.test.js asserts the two names still
   resolve to the same binding. */

export const INTERIM_STOCK_REFERENCE_PREFIX = 'interim-completeness:';

/** True for a scope or event source reference written under the interim policy. */
export const isInterimStockReference = (reference) => typeof reference === 'string'
    && reference.startsWith(INTERIM_STOCK_REFERENCE_PREFIX);
