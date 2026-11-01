import { reportingDateRange } from './reportingDates.js';
import { parseRso } from './rso.js';

export const SALES_REPORT_PROJECTION_REVISION = 'sunaar.sales.transactions.v1';
export const SALES_REPORT_MAX_ROWS = 100000;
export const SALES_REPORT_MAX_TEXT_LENGTH = 4000;

// Explicit wire names map one-to-one to the existing Sales storage columns.
// Every field must be supplied. Nullable means explicit null, never omission
// or invented zero. Derived branch/category helpers belong to the ERP.
export const SALES_REPORT_TEXT_FIELDS = Object.freeze([
    'ordertype','invdate','tagno','mastercat','productcat','cat','rawmaterial','dmdcolor','dmdclarity',
    'solcolor','solclarity','mkgcharcode','vendortagno','rsoname','vendorname','sourcename','size',
    'design','mfg_type','gender','grndate',
]);
const number = (precision, scale, nullable = true) => Object.freeze({ type: 'decimal', precision, scale, nullable });
const integer = (nullable = true) => Object.freeze({ type: 'integer', min: '-2147483648', max: '2147483647', nullable });
export const SALES_REPORT_METRIC_FIELDS = Object.freeze({
    gw:number(14,3),nw:number(14,3),qty:integer(false),goldrate:number(14,2),bodgoldrate:number(14,2),invgoldprice:number(14,2),
    dmdwt:number(14,3),dmdprice:number(14,2),cswt:number(14,3),csprice:number(14,2),kundwt:number(14,3),kundprice:number(14,2),
    solwt:number(14,3),solprice:number(14,2),makingper:number(10,2),making:number(14,2),netmaking:number(14,2),
    discpercent:number(10,2),itemleveldisc:number(14,2),billleveldisc:number(14,2),slsdisc:number(14,2),loyaltydisc:number(14,2),
    drawdisc:number(14,2),discvoucher:number(14,2),totaldiscount:number(14,2),taxamount:number(14,2),
    mrpwithouttax:number(14,2),mrpwithtax:number(14,2),finalsalepricewithouttax:number(14,2),finalsalepricewithtax:number(14,2,false),
    farnciessalevaluewithouttax:number(14,2),farnciessalevaluewithtax:number(14,2),age:integer(),age_in_ho:integer(),
    mfgrate:number(10,2),stock_value:number(14,2),margin:number(10,2),pswt1:number(14,3),
});
export const SALES_REPORT_FIELD_SPEC = Object.freeze({
    revision: SALES_REPORT_PROJECTION_REVISION,
    identity: Object.freeze({ sale_date:'YYYY-MM-DD',invoice_no:'nonempty trimmed text, max 250',tag_id:'nonempty trimmed text, max 250',qty:'metrics.qty; signed integer string' }),
    attributes: Object.freeze(Object.fromEntries(SALES_REPORT_TEXT_FIELDS.map(name=>[name,Object.freeze({type:'text',nullable:true,maxLength:SALES_REPORT_MAX_TEXT_LENGTH})]))),
    metrics: SALES_REPORT_METRIC_FIELDS,
    requiredAttributeMarker: Object.freeze({ projection: SALES_REPORT_PROJECTION_REVISION }),
    derivedErpColumns: Object.freeze(['_branch_id','_main_category']),
    sourceIdentityColumns: Object.freeze({code:'branch_code',invno:'invoice_no',tagid:'tag_id'}),
});

const fail = () => { throw Object.assign(new Error('Sales source projection is incomplete, inconsistent or outside its storage bounds.'), {code:'SALES_VERIFIED_PROJECTION_INVALID'}); };
const object = value => value!==null && typeof value==='object' && !Array.isArray(value)
    && [Object.prototype,null].includes(Object.getPrototypeOf(value));
const namesEqual = (actual,expected) => actual.length===expected.length && actual.every(name=>expected.includes(name));
const text = (value,max=SALES_REPORT_MAX_TEXT_LENGTH) => typeof value==='string' && value.length>0 && value.length<=max
    && value===value.trim() && !/[\u0000-\u001f\u007f]/.test(value);
const decimal = value => typeof value==='string' && value.length<=80 && value!=='-0'
    && /^-?(?:0|[1-9]\d*)(?:\.\d*[1-9])?$/.test(value);
const checkMetric = (value,spec) => {
    if(value===null) {if(!spec.nullable)fail();return;}
    if(!decimal(value))fail();
    if(spec.type==='integer') {
        if(value.includes('.')||BigInt(value)<BigInt(spec.min)||BigInt(value)>BigInt(spec.max))fail();
        return;
    }
    const [whole,fraction='']=(value.startsWith('-')?value.slice(1):value).split('.');
    if(whole.length>spec.precision-spec.scale||fraction.length>spec.scale)fail();
};

/** Exact full projection, not a raw-HO normalizer. Decimal strings remain
 * strings through JSON/PG NUMERIC; excessive scale is rejected, not rounded.
 * The caller must also validate the branded envelope and current roster. */
export const projectVerifiedSalesRows = (rows,{branchId,branchCode,fromDate,toDate}={}) => {
    try {reportingDateRange(fromDate,toDate);}catch{fail();}
    if(!Array.isArray(rows)||rows.length>SALES_REPORT_MAX_ROWS||!Number.isSafeInteger(branchId)||branchId<1
        ||!/^[A-Z0-9][A-Z0-9_-]{0,39}$/.test(branchCode||'')||typeof fromDate!=='string'||typeof toDate!=='string')fail();
    const keys=new Set(),metricNames=Object.keys(SALES_REPORT_METRIC_FIELDS),attributeNames=['projection',...SALES_REPORT_TEXT_FIELDS];
    return rows.map(row=>{
        if(!object(row)||row.branch_id!==branchId||row.branch_code!==branchCode||!text(row.invoice_no,250)||!text(row.tag_id,250)
            ||!object(row.metrics)||!object(row.attributes)||row.attributes.projection!==SALES_REPORT_PROJECTION_REVISION
            ||!namesEqual(Object.keys(row.metrics),metricNames)||!namesEqual(Object.keys(row.attributes),attributeNames))fail();
        try {reportingDateRange(row.sale_date,row.sale_date);}catch{fail();}
        if(typeof row.sale_date!=='string'||row.sale_date<fromDate||row.sale_date>toDate)fail();
        for(const [name,spec] of Object.entries(SALES_REPORT_METRIC_FIELDS))checkMetric(row.metrics[name],spec);
        for(const name of SALES_REPORT_TEXT_FIELDS)if(row.attributes[name]!==null&&!text(row.attributes[name]))fail();
        const owner=parseRso(row.attributes.rsoname);
        if(owner.emp_code!==null&&(!Number.isSafeInteger(owner.emp_code)||owner.emp_code<0||owner.emp_code>2147483647))fail();
        const key=JSON.stringify([row.sale_date,branchCode,row.invoice_no,row.tag_id,row.metrics.qty]);
        if(keys.has(key))fail();keys.add(key);
        return {sale_date:row.sale_date,code:branchCode,invno:row.invoice_no,tagid:row.tag_id,
            ...Object.fromEntries(SALES_REPORT_TEXT_FIELDS.map(name=>[name,row.attributes[name]])),...row.metrics,_branch_id:branchId};
    });
};

/** PostgreSQL NUMERIC::text carries declared trailing zeroes. Canonicalize
 * text exactly for source-hash readback without ever using Number(). */
export const canonicalSalesDecimal = value => {
    if(value===null)return null;
    if(typeof value!=='string'||!/^[-]?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value))fail();
    const result=value.includes('.')?value.replace(/0+$/,'').replace(/\.$/,''):value;
    return /^-?0$/.test(result)?'0':result;
};
