const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');
const assert = require('node:assert/strict');

const html = fs.readFileSync(require('node:path').join(__dirname, '..', 'index.html'), 'utf8');
function sourceOf(name) {
  const start = html.indexOf('function ' + name + '(');
  assert.notEqual(start, -1, 'missing app function: ' + name);
  const next = html.indexOf('\nfunction ', start + 10);
  return html.slice(start, next < 0 ? undefined : next);
}
const typeConstants = html.slice(html.indexOf('const EXPENSE_TYPES='), html.indexOf('const CORE_EXPENSE_TYPES='));
const normalizerStart = html.indexOf('const normalizeExpenseType=');
const normalizer = html.slice(normalizerStart, html.indexOf(';', normalizerStart) + 1);
function makeApi(state) {
  const sandbox = { state };
  const exposed = '\nglobalThis.api={EXPENSE_TYPES,CORE_EXPENSE_TYPES,normalizeExpenseType,ensureExpenseClassifications,classifyRuleMatch,matchingExpenseRule,autoClassifyExpense,expenseTypeTotals};';
  vm.runInNewContext(typeConstants + 'const CORE_EXPENSE_TYPES=EXPENSE_TYPES.slice(0,4).map(x=>x.id);' + normalizer + sourceOf('ensureExpenseClassifications') + sourceOf('classifyRuleMatch') + sourceOf('matchingExpenseRule') + sourceOf('autoClassifyExpense') + sourceOf('expenseTypeTotals') + exposed, sandbox);
  return sandbox.api;
}

test('legacy expenses start pending without changing amount, date or category', () => {
  const movement = { type: 'expense', amount: 1250, date: '2026-11-03', category: 'Comida', description: 'Supermercado' };
  const api = makeApi({ transactions: [movement], expenseRules: [] });
  api.ensureExpenseClassifications({ transactions: [movement], expenseRules: [] });
  assert.equal(movement.expenseType, 'pending');
  assert.equal(movement.classificationSource, 'pending');
  assert.deepEqual([movement.amount, movement.date, movement.category], [1250, '2026-11-03', 'Comida']);
});

test('rule conditions combine description, category and amount with AND', () => {
  const api = makeApi({ expenseRules: [] });
  const rule = { enabled: true, descriptionMode: 'contains', description: 'ypf', category: 'Combustible', min: 100, max: 500, expenseType: 'essential' };
  assert.equal(api.classifyRuleMatch({ description: 'YPF Rosario', category: 'Combustible', amount: 250 }, rule), true);
  assert.equal(api.classifyRuleMatch({ description: 'YPF Rosario', category: 'Comida', amount: 250 }, rule), false);
  assert.equal(api.classifyRuleMatch({ description: 'YPF Rosario', category: 'Combustible', amount: 501 }, rule), false);
});

test('exact, starts-with and any-description rules match as configured', () => {
  const api = makeApi({ expenseRules: [] });
  const movement = { description: 'Nafta YPF', category: 'Combustible', amount: 90 };
  assert.equal(api.classifyRuleMatch(movement, { enabled: true, descriptionMode: 'exact', description: 'nafta ypf', category: 'any', expenseType: 'essential' }), true);
  assert.equal(api.classifyRuleMatch(movement, { enabled: true, descriptionMode: 'starts', description: 'Nafta', category: 'any', expenseType: 'essential' }), true);
  assert.equal(api.classifyRuleMatch(movement, { enabled: true, descriptionMode: 'any', category: 'any', expenseType: 'essential' }), true);
});

test('highest-priority rule wins and manual decisions remain unchanged', () => {
  const state = { expenseRules: [
    { id: 'low', name: 'low', enabled: true, priority: 1, expenseType: 'optimizable', descriptionMode: 'any', category: 'any' },
    { id: 'high', name: 'high', enabled: true, priority: 8, expenseType: 'essential', descriptionMode: 'any', category: 'any' }
  ], transactions: [] };
  const api = makeApi(state);
  const auto = { type: 'expense', description: 'Luz', category: 'Servicios', amount: 100, expenseType: 'pending', classificationSource: 'pending' };
  api.autoClassifyExpense(auto, true);
  assert.equal(auto.expenseType, 'essential');
  assert.equal(auto.classificationRuleId, 'high');
  const manual = { ...auto, expenseType: 'discretionary', classificationSource: 'manual' };
  api.autoClassifyExpense(manual, true);
  assert.equal(manual.expenseType, 'discretionary');
  assert.equal(manual.classificationSource, 'manual');
});

test('extraordinary is never assigned by an automatic rule', () => {
  const state = { expenseRules: [{ id: 'extra', enabled: true, priority: 99, expenseType: 'extraordinary', descriptionMode: 'any', category: 'any' }], transactions: [] };
  const api = makeApi(state);
  const movement = { type: 'expense', description: 'Reparación', category: 'Hogar', amount: 9000, expenseType: 'pending', classificationSource: 'pending' };
  api.autoClassifyExpense(movement, true);
  assert.equal(movement.expenseType, 'pending');
  assert.equal(api.classifyRuleMatch(movement, state.expenseRules[0]), false);
});

test('monthly totals reconcile and habitual excludes extraordinary and pending', () => {
  const state = { expenseRules: [], transactions: [
    { type: 'expense', date: '2026-11-01', amount: 100, expenseType: 'essential' },
    { type: 'expense', date: '2026-11-02', amount: 50, expenseType: 'optimizable' },
    { type: 'expense', date: '2026-11-03', amount: 25, expenseType: 'extraordinary' },
    { type: 'expense', date: '2026-11-04', amount: 10, expenseType: 'pending' },
    { type: 'income', date: '2026-11-04', amount: 900, expenseType: 'pending' },
    { type: 'expense', date: '2026-10-30', amount: 999, expenseType: 'essential' }
  ] };
  const api = makeApi(state);
  const totals = api.expenseTypeTotals('2026-11');
  assert.equal(totals.total, 185);
  assert.equal(totals.habitual, 150);
  assert.equal(totals.extraordinary, 25);
  assert.equal(totals.pending, 10);
  assert.equal(totals.essential + totals.optimizable + totals.discretionary + totals.avoidable + totals.extraordinary + totals.pending, totals.total);
});
