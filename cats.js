/* Product categories for the Buy list: Skincare, Groceries, Cleaning…
 * - Kept in the year file's "Product Categories" sheet (Product | Category); a new year starts with last year's.
 * - A product with no category gets one guessed by the AI (one call for a whole batch), or by a word list
 *   when the AI is busy or over the daily limit. The person can change any of them.
 * - spendByMonth() is what Insights, Money and the Assistant use: the price paid for Buy list items bought
 *   each month, split by category. */
'use strict';

const Cats = (() => {
  const DEFAULTS = ['Toiletries', 'Skincare', 'Haircare', 'Groceries', 'Cleaning', 'Health', 'Clothing', 'Home', 'Gifts', 'Other'];
  const ICON = { Toiletries: 'bath', Skincare: 'sparkles', Haircare: 'brush', Groceries: 'basket', Cleaning: 'spray', Health: 'first-aid-kit',
    Clothing: 'shirt', Home: 'home', Gifts: 'gift', Other: 'dots' };
  const COLOR = { Toiletries: '#4f9dde', Skincare: '#e57aa8', Haircare: '#9b7be0', Groceries: '#4cae6e', Cleaning: '#3bb3b0', Health: '#e0625a',
    Clothing: '#e39b3c', Home: '#a88a5c', Gifts: '#d4b43c', Other: '#8a949e' };
  const EXTRA = ['#6c8ebf', '#c77d9e', '#7fa36b', '#b08968', '#5fa8a0', '#a07cc5'];
  // word list for guesses without the AI: first match wins
  const WORDS = [
    ['Haircare', /shampoo|conditioner|hair|comb|scalp|clinic plus|sunsilk|head ?& ?shoulders|parachute|indulekha/],
    ['Skincare', /sunscreen|spf|face ?wash|facewash|moistu?ri[sz]er|serum|cream|lotion|lip ?balm|toner|scrub|face|skin|cleanser|aloe/],
    ['Toiletries', /dettol|pears|dove|lux|lifebuoy|nivea|soap|body ?wash|toothpaste|tooth ?brush|brush|colgate|deo|deodorant|perfume|razor|sanitary|pad|tissue|hand ?wash|handwash|talc|powder puff/],
    ['Cleaning', /harpic|lizol|detergent|surf|ariel|tide|vim|dish|cleaner|phenyl|mop|broom|bleach|scrubber|garbage|bin bag/],
    ['Health', /tablet|medicine|syrup|vitamin|supplement|castor|vicks|balm|bandage|band-aid|thermometer|protein/],
    ['Groceries', /rice|dal|atta|flour|oil|ghee|milk|curd|sugar|salt|tea|coffee|spice|masala|turmeric|chilli|fruit|vegetable|egg|bread|biscuit|snack|nut|almond|jaggery|honey|seed/],
    ['Clothing', /shirt|kurti|saree|dress|jeans|shoe|chappal|sandal|sock|bag|jacket|shawl|top|leggings/],
    ['Home', /lamp|bulb|bucket|mug|bottle|towel|bedsheet|pillow|curtain|mat|hanger|plate|cup|box|container|umbrella/],
    ['Gifts', /gift|sweets box|present/]
  ];
  const C = { asking: new Set(), timer: null };

  const items = () => (S.data.categories ||= { items: {}, defaults: DEFAULTS }).items;
  const keyOf = name => Object.keys(items()).find(k => norm(k) === norm(name));
  /** category of a product, or '' */
  const of = name => { const k = keyOf(name); return k ? items()[k] : ''; };
  /** the person's categories: the starting set plus any they typed */
  const list = () => { const all = [...DEFAULTS]; Object.values(items()).forEach(c => { if (!all.some(x => norm(x) === norm(c))) all.push(c); }); return all; };
  const iconOf = c => ICON[c] || 'tag';
  const colorOf = c => { if (COLOR[c]) return COLOR[c]; const extra = list().filter(x => !COLOR[x]); return EXTRA[Math.max(0, extra.indexOf(c)) % EXTRA.length]; };
  const guessLocal = name => { const n = norm(name); for (const [c, re] of WORDS) if (re.test(n)) return c; return 'Other'; };

  /** every product name the person has: Products sheet, one-time buys, Buy list items of every month */
  function allProducts() {
    const seen = new Map();
    const add = n => { n = String(n || '').trim(); if (n && !seen.has(norm(n))) seen.set(norm(n), n); };
    (S.idx.products?.items || []).forEach(add);
    (S.data.oneTime || []).forEach(o => add(o.product));
    Object.values(S.data.sheets.buy?.months || {}).forEach(l => (l || []).forEach(i => add(i.product)));
    return [...seen.values()].sort((a, b) => a.localeCompare(b));
  }

  function applyLocal(action, p) {
    if (action !== 'setCategories') return;
    const it = items();
    for (const { product, category } of p.items || []) {
      const k = keyOf(product);
      if (!category) { if (k) delete it[k]; continue; }
      it[k || product] = category;
    }
  }

  async function save(pairs) {
    if (!pairs.length || S.readOnly) return;
    await sendQuick('setCategories', { items: pairs });   // updates the screen first, then the sheet
  }
  /** sets one product's category (from a picker) */
  async function set(product, category) {
    await save([{ product, category }]);
    afterChange();
  }
  function afterChange() {
    if (S.tab === 'buy') { renderBought(); renderCatsCard(); }
    if (S.tab === 'analysis') renderAnalysis?.();
    if (S.tab === 'money' && typeof Money !== 'undefined') Money.render();
  }

  /** gives every product without a category one: the AI's guess, or the word list. force = all uncategorised now. */
  async function ensure(names, { force = false } = {}) {
    if (S.readOnly || !S.data) return 0;
    const todo = [...new Set((names || allProducts()).map(n => String(n).trim()).filter(n => n && !of(n) && !C.asking.has(norm(n))))];
    if (!todo.length) return 0;
    todo.forEach(n => C.asking.add(norm(n)));
    let done = 0;
    try {
      for (let i = 0; i < todo.length; i += 80) {
        const chunk = todo.slice(i, i + 80);
        let map = {};
        if (!S.demo) {
          try { map = (await api('categorize', { products: chunk, categories: list() })).map || {}; }
          catch (err) { if (force) toast(`The AI could not sort these (${err.message}). Used a quick guess instead.`, true); }
        }
        const pairs = chunk.filter(n => !of(n)).map(n => ({ product: n, category: map[n] || guessLocal(n) }));
        await save(pairs);
        done += pairs.length;
      }
    } finally { todo.forEach(n => C.asking.delete(norm(n))); }
    if (done) afterChange();
    return done;
  }
  /** called after anything that may add a product; waits a moment so several adds go in one call */
  function soon(names) {
    clearTimeout(C.timer);
    C.pending = [...new Set([...(C.pending || []), ...(names || [])])];
    C.timer = setTimeout(() => { const n = C.pending; C.pending = []; ensure(n.length ? n : null); }, 1500);
  }

  /** price paid for Buy list items bought each month, by category: { January: { total, cats:{Skincare: 850}, items:[{product, cost, category}] }, … } */
  function spendByMonth() {
    const out = {};
    for (const m of MONTHS) {
      const row = out[m] = { total: 0, cats: {}, items: [] };
      for (const it of S.data.sheets.buy?.months[m] || []) {
        if (!(Number(it.cost) > 0) || !boughtInMonth(it.product, m)) continue;
        const c = of(it.product) || 'Not sorted', cost = Number(it.cost);
        row.total += cost; row.cats[c] = (row.cats[c] || 0) + cost;
        row.items.push({ product: it.product, cost, category: c });
      }
    }
    return out;
  }

  /** a small <select> to change a product's category */
  function picker(product, onPick) {
    const cur = of(product);
    const sel = h('select', { class: 'cat-select', 'aria-label': `Category of ${product}` },
      cur ? null : h('option', { value: '' }, 'Pick a category'),
      list().map(c => h('option', { value: c }, c)),
      h('option', { value: '__new' }, '+ New category…'));
    sel.value = cur || '';
    sel.addEventListener('change', () => {
      let v = sel.value;
      if (v === '__new') {
        v = (prompt('Name of the new category') || '').trim().slice(0, 30);
        if (!v) { sel.value = cur || ''; return; }
      }
      if (onPick) onPick(v); else set(product, v);
    });
    return sel;
  }
  /** a coloured chip with the category's icon */
  const chip = (c, extra) => h('span', { class: 'cat-chip', style: `--cat:${colorOf(c)}` }, icon(iconOf(c)), ' ', c, extra || null);

  return { DEFAULTS, of, list, iconOf, colorOf, guessLocal, allProducts, applyLocal, set, ensure, soon, spendByMonth, picker, chip };
})();
