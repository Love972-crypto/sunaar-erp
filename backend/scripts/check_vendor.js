import { pool } from '../src/config/db.js';

async function run() {
    console.log("Connecting to PG database...");
    
    try {
        // 1. Check stock columns
        const stockColsRes = await pool.query(`
            SELECT column_name, data_type 
            FROM information_schema.columns 
            WHERE table_schema = 'inventory' AND table_name = 'stock_snapshots'
        `);
        console.log("\n--- STOCK SNAPSHOTS COLUMNS ---");
        const stockCols = stockColsRes.rows.map(r => r.column_name);
        console.log("Total columns:", stockCols.length);
        console.log("Does 'VENDERNAME' exist?", stockCols.includes('VENDERNAME'));
        console.log("Does 'Mkg_Code' exist?", stockCols.includes('Mkg_Code'));
        console.log("Does 'AGE' exist?", stockCols.includes('AGE'));
        console.log("Does 'AGE_HO' exist?", stockCols.includes('AGE_HO'));
        
        // 2. Check sales columns
        const salesColsRes = await pool.query(`
            SELECT column_name, data_type 
            FROM information_schema.columns 
            WHERE table_schema = 'sales' AND table_name = 'transactions'
        `);
        console.log("\n--- SALES TRANSACTIONS COLUMNS ---");
        const salesCols = salesColsRes.rows.map(r => r.column_name);
        console.log("Total columns:", salesCols.length);
        console.log("Does 'vendorname' exist?", salesCols.includes('vendorname'));
        console.log("Does 'vendortagno' exist?", salesCols.includes('vendortagno'));
        console.log("Does 'sale_date' exist?", salesCols.includes('sale_date'));
        console.log("Does 'invdate' exist?", salesCols.includes('invdate'));
        console.log("Does 'grndate' exist?", salesCols.includes('grndate'));
        console.log("Does 'age' exist?", salesCols.includes('age'));
        console.log("Does 'age_in_ho' exist?", salesCols.includes('age_in_ho'));

        // 3. Get sample vendors in stock
        const stockVendorsRes = await pool.query(`
            SELECT 
                COALESCE("VENDERNAME", "Mkg_Code", '(UNKNOWN)') AS stock_vendor,
                COUNT(*) AS count
            FROM inventory.stock_snapshots
            GROUP BY stock_vendor
            ORDER BY count DESC
            LIMIT 5
        `);
        console.log("\n--- SAMPLE VENDORS IN STOCK SNAPSHOTS ---");
        console.table(stockVendorsRes.rows);

        // 4. Get sample vendors in sales
        const salesVendorsRes = await pool.query(`
            SELECT 
                COALESCE(vendorname, vendortagno, '(UNKNOWN)') AS sales_vendor,
                COUNT(*) AS count
            FROM sales.transactions
            GROUP BY sales_vendor
            ORDER BY count DESC
            LIMIT 5
        `);
        console.log("\n--- SAMPLE VENDORS IN SALES TRANSACTIONS ---");
        console.table(salesVendorsRes.rows);

        // 5. Inspect sample sales row to check dates
        const sampleSaleRes = await pool.query(`
            SELECT sale_date, invdate, grndate, age, age_in_ho, invno, tagid
            FROM sales.transactions
            WHERE sale_date IS NOT NULL
            LIMIT 5
        `);
        console.log("\n--- SAMPLE SALES TRANSACTIONS DATES & AGE ---");
        console.table(sampleSaleRes.rows);
        
    } catch (e) {
        console.error("Error executing query:", e);
    } finally {
        await pool.end();
        console.log("\nDisconnected from DB.");
    }
}

run();
