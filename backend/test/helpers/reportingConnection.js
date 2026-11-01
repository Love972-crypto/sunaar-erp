// Adapter for existing offline SQL-contract fixtures. The actual PostgreSQL
// suite separately verifies transaction isolation and connection cleanup.
export const stubReportingConnection = (pool, roster) => {
    const connect=pool.connect;
    pool.connect=async()=>({
        query:async(sql,params=[])=>{
            if(/^(BEGIN|COMMIT|ROLLBACK)/.test(sql))return {rows:[]};
            if(sql.includes("to_regclass('integrations.sync_jobs')"))return {rows:[{jobs:false}]};
            if(roster && /SELECT id, code, name, active_since/.test(sql))
                return {rows:roster.filter(branch=>params[0]==null||params[0].includes(branch.id))};
            return pool.query(sql,params);
        },
        release(){},
    });
    return ()=>{pool.connect=connect;};
};

export const paginationRoster=[
    {id:7,code:'BR7',name:'Branch Seven',active_since:'2020-01-01'},
    {id:8,code:'BR8',name:'Branch Eight',active_since:'2020-01-01'},
];
