/* Read-only source norms with deterministic, synthetic demonstration actuals. */
(() => {
  'use strict';
  const data = window.NORMS_DATA;
  const cache = new Map();
  const branchCache = new Map();
  const aggregateCache = new Map();
  // Non-CHK branches assume the same source norms; all actuals are demo samples.
  const sxShops = Array.isArray(window.MERCH_BRANCHES) && window.MERCH_BRANCHES.length ? window.MERCH_BRANCHES
    : ['CHK', 'MMK', 'DLK', 'PRA', 'DRG', 'JMI', 'N18', 'GBA'].map(id => ({id, name: id === 'CHK' ? 'Sector 22' : id}));
  const branches = freeze(sxShops.map(shop => ({id: shop.id, name: shop.name || shop.id, isDemo: shop.id !== 'CHK'})));
  const number = value => typeof value === 'number' && Number.isFinite(value) ? value : null;
  const label = value => String(value ?? '').trim();
  const same = (left, right) => label(left).toUpperCase() === label(right).toUpperCase();
  const sumKnown = values => {
    const known = values.filter(value => number(value) !== null);
    return known.length ? known.reduce((sum, value) => sum + value, 0) : null;
  };
  const compare = (norm, actual) => norm === null ? 'unavailable' : actual < norm ? 'below' : actual > norm ? 'above' : 'equal';
  const difference = (norm, actual) => norm === null ? null : actual - norm;

  const sxBranchNorms = (category, branchId) => {
    const all = category && category.branchNorms;
    if (!all) return category;
    const own = all[branchId] || null;
    const slabNorm = index => own ? (own.slabs[index] ?? null) : null;
    return {...category,
      normPcs: own ? own.normPcs : null,
      slabs: category.slabs.map((slab, index) => ({...slab, normPcs: slabNorm(index)})),
      designRows: (category.designRows || []).map((row, index) => {
        const norms = row.norms.map((_, slab) => own && own.rows[index] ? (own.rows[index][slab] ?? null) : null);
        const known = norms.filter(value => typeof value === 'number');
        return {...row, norms, normTotal: known.length ? known.reduce((a, b) => a + b, 0) : null};
      })};
  };
  function randomFor(key) {
    let seed = 2166136261;
    for (const char of 'Anvatrix demo actuals v1|' + key) seed = Math.imul(seed ^ char.charCodeAt(0), 16777619);
    return () => {
      seed = (seed + 0x6D2B79F5) | 0;
      let value = Math.imul(seed ^ seed >>> 15, seed | 1);
      value ^= value + Math.imul(value ^ value >>> 7, value | 61);
      return ((value ^ value >>> 14) >>> 0) / 4294967296;
    };
  }
  // Largest remainders keep all demo counts whole and preserve the requested total.
  function distribute(total, weights, eligible, random) {
    const result = weights.map(() => 0);
    if (total <= 0 || !eligible.length) return result;
    let selected = weights.map((weight, index) => eligible.includes(index) ? Math.max(0, weight) : 0);
    if (!selected.some(weight => weight > 0)) selected = weights.map((_, index) => eligible.includes(index) ? .5 + random() : 0);
    const weightTotal = selected.reduce((sum, value) => sum + value, 0);
    const shares = selected.map((weight, index) => {
      const exact = total * weight / weightTotal;
      result[index] = Math.floor(exact);
      return {index, fraction: exact - result[index], tie: random()};
    }).filter(item => eligible.includes(item.index));
    let remainder = total - result.reduce((sum, value) => sum + value, 0);
    shares.sort((a, b) => b.fraction - a.fraction || a.tie - b.tie);
    for (let index = 0; remainder > 0; index++, remainder--) result[shares[index % shares.length].index]++;
    return result;
  }
  function demoSlabActuals(group, category, categoryIndex) {
    const random = randomFor(group.id + '|' + category.name);
    const norms = category.slabs.map(slab => number(slab.normPcs));
    const eligible = norms.map((norm, index) => norm === null ? -1 : index).filter(index => index >= 0);
    const normTotal = number(category.normPcs);
    let actualTotal = 0;
    if (normTotal > 0 && eligible.length) {
      const change = Math.max(1, Math.round(normTotal * (.08 + random() * .18)));
      // Alternating directions make the first populated category cards demonstrate both colors.
      actualTotal = categoryIndex % 2 ? normTotal + change : Math.max(0, normTotal - change);
    } else if (normTotal === 0 && eligible.length && categoryIndex % 2) actualTotal = 1 + Math.floor(random() * 3);
    const weights = norms.map(norm => norm === null ? 0 : norm * (.65 + random() * .7));
    // Unset targets receive zero demo actuals; they never become numeric norms.
    return distribute(actualTotal, weights, eligible, random);
  }
  function sourceDesignRows(category) {
    if (Array.isArray(category.designRows) && category.designRows.length) {
      return category.designRows.map(row => ({
        manufacturer: row.manufacturer || 'Category total',
        design: row.design || 'Design split not provided',
        norms: category.slabs.map((_, index) => number(row.norms[index]))
      }));
    }
    const sheets = data?.workbook?.sheets || [];
    for (const sheet of sheets) {
      if (!/^PJWS\s/i.test(sheet.name)) continue;
      const rows = sheet.rows || [];
      const source = rows.findIndex(row => row[2] === 'SOURCE' && same(row[3], category.name));
      if (source < 0) continue;
      const header = rows[source - 1] || [];
      const designColumn = header.findIndex(value => same(value, 'design'));
      const firstSlab = designColumn >= 0 ? designColumn + 1 : 4;
      const allocations = [];
      let manufacturer = '';
      let design = '';
      for (let index = source + 1; index < rows.length; index++) {
        const row = rows[index];
        if (/\bTOTAL$/i.test(label(row[0])) || /^PJWS\s*[—–-]/i.test(label(row[0]))) break;
        const norms = category.slabs.map((_, slab) => number(row[firstSlab + slab]));
        if (!label(row[2]) && !label(row[3]) && norms.every(value => value === null)) continue;
        // Blank label cells in Excel's merged manufacturer/design groups carry down.
        manufacturer = label(row[2]) || manufacturer;
        design = label(row[3]) || design;
        allocations.push({manufacturer: manufacturer || 'Category total', design: design || 'Design split not provided', norms});
      }
      const hasDesign = allocations.some(row => !/^(?:Category only|Not provided|UNALLOCATED|Category total)$/i.test(row.manufacturer));
      if (allocations.length && hasDesign) return allocations;
      break;
    }
    return [{manufacturer: 'Category total', design: 'Design split not provided', norms: category.slabs.map(slab => number(slab.normPcs))}];
  }
  function makeMatrix(group, category, slabs) {
    const allocations = sourceDesignRows(category);
    const actualColumns = slabs.map((slab, slabIndex) => {
      const random = randomFor(group.id + '|' + category.name + '|matrix|' + slabIndex);
      const norms = allocations.map(row => row.norms[slabIndex]);
      const eligible = norms.map((norm, index) => norm === null ? -1 : index).filter(index => index >= 0);
      const weights = norms.map(norm => norm === null ? 0 : norm * (.7 + random() * .6));
      return distribute(slab.actualPcs, weights, eligible, random);
    });
    const rows = allocations.map((row, rowIndex) => {
      const norms = row.norms.slice();
      const actuals = slabs.map((_, slabIndex) => actualColumns[slabIndex][rowIndex]);
      const normTotal = sumKnown(norms);
      const actualTotal = actuals.reduce((sum, value) => sum + value, 0);
      return {manufacturer: row.manufacturer, design: row.design, norms, actuals, normTotal, actualTotal, difference: difference(normTotal, actualTotal), status: compare(normTotal, actualTotal)};
    });
    return {slabs: slabs.map(slab => slab.range), rows, normTotal: sumKnown(rows.map(row => row.normTotal)), actualTotal: rows.reduce((sum, row) => sum + row.actualTotal, 0)};
  }
  function freeze(value) {
    if (value && typeof value === 'object' && !Object.isFrozen(value)) {
      Object.values(value).forEach(freeze);
      Object.freeze(value);
    }
    return value;
  }
  function getChkCategory(groupId, categoryName) {
    const group = data?.groups?.find(item => item.id === groupId);
    const categoryIndex = group?.categories?.findIndex(item => same(item.name, categoryName)) ?? -1;
    if (!group || categoryIndex < 0) return null;
    const category = sxBranchNorms(group.categories[categoryIndex], 'CHK');
    const key = group.id + '|' + category.name;
    if (cache.has(key)) return cache.get(key);
    const actuals = demoSlabActuals(group, category, categoryIndex);
    const slabs = category.slabs.map((slab, index) => {
      const normPcs = number(slab.normPcs);
      const actualPcs = actuals[index];
      return {range: slab.range ?? slab.slab ?? '', normPcs, actualPcs, difference: difference(normPcs, actualPcs), status: compare(normPcs, actualPcs)};
    });
    const normPcs = number(category.normPcs);
    const actualPcs = slabs.reduce((sum, slab) => sum + slab.actualPcs, 0);
    const normWeight = number(category.normWeight);
    const weightRandom = randomFor(key + '|weight');
    const actualWeight = normWeight === null ? null : Math.round((normPcs > 0 ? normWeight * actualPcs / normPcs : actualPcs === 0 ? 0 : Math.max(normWeight, actualPcs * (group.weightUnit === 'ct' ? .2 + weightRandom() : 8 + weightRandom() * 12))) * 1000) / 1000;
    const result = {normPcs, actualPcs, difference: difference(normPcs, actualPcs), status: compare(normPcs, actualPcs), normWeight, actualWeight, weightUnit: group.weightUnit, slabs};
    if (group.id === 'pjws' || category.designRows?.length) result.matrix = makeMatrix(group, category, slabs);
    cache.set(key, freeze(result));
    return result;
  }
  function getCategory(groupId, categoryName, branchId = 'CHK') {
    const branch = branches.find(item => item.id === branchId);
    if (!branch) return null;
    // Keep the original CHK values, shape, random seed, and cache behavior intact.
    if (branchId === 'CHK') return getChkCategory(groupId, categoryName);
    const group = data?.groups?.find(item => item.id === groupId);
    const categoryIndex = group?.categories?.findIndex(item => same(item.name, categoryName)) ?? -1;
    if (!group || categoryIndex < 0) return null;
    const sourceCategory = sxBranchNorms(group.categories[categoryIndex], branchId);
    const key = group.id + '|' + sourceCategory.name + '|' + branchId;
    if (branchCache.has(key)) return branchCache.get(key);
    const normPcs = number(sourceCategory.normPcs);
    const normWeight = number(sourceCategory.normWeight);
    const category = sourceCategory;
    const syntheticGroup = {...group, id: group.id + '|' + branchId};
    const actuals = demoSlabActuals(syntheticGroup, category, categoryIndex + branches.indexOf(branch));
    const slabs = category.slabs.map((slab, index) => {
      const normPcs = number(slab.normPcs);
      const actualPcs = actuals[index];
      return {range: slab.range ?? slab.slab ?? '', normPcs, actualPcs, difference: difference(normPcs, actualPcs), status: compare(normPcs, actualPcs)};
    });
    const actualPcs = slabs.reduce((sum, slab) => sum + slab.actualPcs, 0);
    const random = randomFor(key + '|weight');
    const actualWeight = normWeight === null ? null : Math.round((normPcs > 0 ? normWeight * actualPcs / normPcs : actualPcs === 0 ? 0 : Math.max(normWeight, actualPcs * (group.weightUnit === 'ct' ? .2 + random() : 8 + random() * 12))) * 1000) / 1000;
    const result = {normPcs, actualPcs, difference: difference(normPcs, actualPcs), status: compare(normPcs, actualPcs), normWeight, actualWeight, weightUnit: group.weightUnit, slabs, branchId, isDemo: true};
    if (group.id === 'pjws' || category.designRows?.length) result.matrix = makeMatrix(syntheticGroup, category, slabs);
    branchCache.set(key, freeze(result));
    return result;
  }
  const partialNorm = values => values.some(value => number(value) === null) && values.some(value => number(value) !== null);
  function aggregateMatrix(results, ranges) {
    const matrices = results.map(result => result.matrix);
    if (!matrices.some(Boolean)) return undefined;
    const designs = new Map();
    for (const matrix of matrices) for (const row of matrix?.rows || []) {
      const key = JSON.stringify([row.manufacturer, row.design]);
      if (!designs.has(key)) designs.set(key, {manufacturer: row.manufacturer, design: row.design});
    }
    const rows = Array.from(designs, ([key, design]) => {
      const branchRows = matrices.map(matrix => ({matrix, row: matrix?.rows.find(row => JSON.stringify([row.manufacturer, row.design]) === key)}));
      const normColumns = ranges.map(range => branchRows.map(({matrix, row}) => {
        const index = matrix?.slabs.indexOf(range) ?? -1;
        return index < 0 || !row ? null : row.norms[index];
      }));
      const norms = normColumns.map(sumKnown);
      const actuals = ranges.map(range => branchRows.reduce((sum, {matrix, row}) => {
        const index = matrix?.slabs.indexOf(range) ?? -1;
        return sum + (index < 0 || !row ? 0 : row.actuals[index]);
      }, 0));
      const normTotal = sumKnown(norms);
      const actualTotal = actuals.reduce((sum, value) => sum + value, 0);
      const hasPartialNorm = partialNorm(branchRows.map(({row}) => row?.normTotal ?? null)) || normColumns.some(partialNorm);
      return {...design, norms, actuals, normTotal, actualTotal, difference: difference(normTotal, actualTotal), status: compare(normTotal, actualTotal), hasPartialNorm};
    });
    const normTotal = sumKnown(rows.map(row => row.normTotal));
    const actualTotal = rows.reduce((sum, row) => sum + row.actualTotal, 0);
    return {slabs: ranges.slice(), rows, normTotal, actualTotal, difference: difference(normTotal, actualTotal), status: compare(normTotal, actualTotal), hasPartialNorm: rows.some(row => row.hasPartialNorm)};
  }
  function getAggregate(groupId, categoryName, branchIds = branches.map(branch => branch.id)) {
    if (!Array.isArray(branchIds) || !branchIds.length || branchIds.some(id => !branches.some(branch => branch.id === id))) return null;
    const selected = branches.filter(branch => branchIds.includes(branch.id));
    const results = selected.map(branch => getCategory(groupId, categoryName, branch.id));
    if (results.some(result => !result)) return null;
    const group = data.groups.find(item => item.id === groupId);
    const category = group.categories.find(item => same(item.name, categoryName));
    const key = groupId + '|' + category.name + '|' + selected.map(branch => branch.id).join(',');
    if (aggregateCache.has(key)) return aggregateCache.get(key);
    const ranges = Array.from(new Set(results.flatMap(result => result.slabs.map(slab => slab.range))));
    const slabs = ranges.map(range => {
      const branchSlabs = results.map(result => result.slabs.find(slab => slab.range === range));
      const normValues = branchSlabs.map(slab => slab?.normPcs ?? null);
      const normPcs = sumKnown(normValues);
      const actualPcs = branchSlabs.reduce((sum, slab) => sum + (slab?.actualPcs ?? 0), 0);
      return {range, normPcs, actualPcs, difference: difference(normPcs, actualPcs), status: compare(normPcs, actualPcs), hasPartialNorm: partialNorm(normValues)};
    });
    const normPcs = sumKnown(results.map(result => result.normPcs));
    const actualPcs = results.reduce((sum, result) => sum + result.actualPcs, 0);
    const normWeightSum = sumKnown(results.map(result => result.normWeight));
    const actualWeightSum = sumKnown(results.map(result => result.actualWeight));
    const normWeight = normWeightSum === null ? null : Math.round(normWeightSum * 1000) / 1000;
    const actualWeight = actualWeightSum === null ? null : Math.round(actualWeightSum * 1000) / 1000;
    const hasPartialNorm = partialNorm(results.map(result => result.normPcs)) || partialNorm(results.map(result => result.normWeight)) || slabs.some(slab => slab.hasPartialNorm);
    const result = {normPcs, actualPcs, difference: difference(normPcs, actualPcs), status: compare(normPcs, actualPcs), normWeight, actualWeight, weightUnit: results[0].weightUnit, slabs, hasPartialNorm, branchIds: selected.map(branch => branch.id), isDemo: selected.some(branch => branch.isDemo), branchResults: selected.map((branch, index) => ({branch, branchId: branch.id, isDemo: branch.isDemo, ...results[index]}))};
    const matrix = aggregateMatrix(results, ranges);
    if (matrix) result.matrix = matrix;
    aggregateCache.set(key, freeze(result));
    return result;
  }
  window.NORMS_COMPARISON = Object.freeze({branches, getCategory, getAggregate});
})();
