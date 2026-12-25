const OM = require(process.argv[2]);
let pass = 0, fail = 0; const fails = [];
function ok(cond, msg) { if (cond) pass++; else { fail++; fails.push(msg); } }
function near(a, b, tol, msg) { ok(Math.abs(a - b) <= tol, msg + ` (got ${a}, want ${b}±${tol})`); }

// 1. Mifflin-St Jeor
const base = { sex: 'male', age: 30, heightCm: 180, weightKg: 80, goalKg: 72, activity: 'desk', style: 'weights', days: [1, 3, 5], experience: 'beginner', equipment: 'gym', pace: 'standard', injuries: [], parq: [], diet: 'none', allergies: [], region: 'JM' };
let T = OM.calcTargets(base);
near(T.bmr, 1780, 0, 'Mifflin male 80kg/180cm/30y');
T = OM.calcTargets({ ...base, sex: 'female' });
near(T.bmr, 1614, 0, 'Mifflin female 80kg/180cm/30y');

// 2. Navy body fat vs published worked examples
const in2cm = x => x * 2.54;
near(OM.navyBodyFat({ sex: 'male', heightCm: in2cm(72), neckCm: in2cm(16), waistCm: in2cm(36) }), 19, 1, 'Navy male LiveStrong example ~19%');
near(OM.navyBodyFat({ sex: 'male', heightCm: 182.88, neckCm: 38.6, waistCm: 102.1 }), 26.8, 0.6, 'Navy male Omni example 26.8%');
near(OM.navyBodyFat({ sex: 'female', heightCm: in2cm(64), neckCm: in2cm(12), waistCm: in2cm(28), hipCm: in2cm(42) }), 34, 2, 'Navy female LiveStrong example ~34%');

// 3. Calorie logic & guardrails
T = OM.calcTargets(base);
ok(T.goalType === 'lose', 'goal type lose');
ok(T.kcal < T.tdee && T.kcal >= 1500, 'loss calories below TDEE and above male floor');
near(T.plannedWeeklyKg, -Math.min(80*0.0075, T.tdee*0.25*7/7700), 0.02, 'standard pace 0.75%/wk, capped at 25% of TDEE');
ok(T.protein >= 150 && T.protein <= 170, 'protein 2.0 g/kg for loss: ' + T.protein);
near(T.protein * 4 + T.fat * 9 + T.carbs * 4, T.kcal, 8, 'macros add up to calories');
const small = OM.calcTargets({ ...base, sex: 'female', age: 45, heightCm: 152, weightKg: 58, goalKg: 50, pace: 'faster', days: [] });
ok(small.kcal >= 1200, 'female floor: kcal >= 1200 (' + small.kcal + ')');
ok(small.floorApplied, 'floor flag shown');
const minor = OM.calcTargets({ ...base, age: 16 });
ok(minor.goalType === 'maintain' && Math.abs(minor.kcal - minor.tdee) < 10, 'under-18 held at maintenance');
const preg = OM.calcTargets({ ...base, sex: 'female', pregnant: true });
ok(preg.goalType === 'maintain', 'pregnancy held at maintenance');
const lowGoal = OM.calcTargets({ ...base, goalKg: 50 });
near(lowGoal.goalKg, 18.5 * 1.8 * 1.8, 0.01, 'goal capped at BMI 18.5');
ok(lowGoal.flags.some(f => /healthy BMI/.test(f.text)), 'low goal warning');
const gain = OM.calcTargets({ ...base, goalKg: 88 });
ok(gain.goalType === 'gain' && gain.kcal > gain.tdee && gain.kcal - gain.tdee <= 460, 'gain surplus 150-450');
const big = OM.calcTargets({ ...base, weightKg: 140, goalKg: 95, pace: 'faster' });
ok(big.tdee - big.kcal <= 1000.5 && big.tdee - big.kcal <= big.tdee * 0.25 + 5, 'deficit capped at 1000 & 25% TDEE');
ok(big.protein < 200, 'protein uses adjusted weight when BMI>=30: ' + big.protein);
ok(OM.calcTargets({ ...base, parq: [false, true] }).caution === true, 'PAR-Q yes -> caution');
ok(OM.calcTargets(base, -150).kcal === OM.calcTargets(base).kcal - 150, 'kcal adjustment applied');

// 4. Workouts: every combination
const eqs = ['gym', 'dumbbells', 'bodyweight'], styles = ['weights', 'mix', 'cardio'], exps = ['beginner', 'intermediate', 'advanced'];
const injSets = [[], ['knees'], ['back'], ['shoulders'], ['knees', 'back', 'shoulders']];
const LET = { knees: 'k', back: 'b', shoulders: 's' };
let wcount = 0, minM = 99, maxM = 0;
const dayPatterns = { 1: [3], 2: [2, 5], 3: [1, 3, 5], 4: [1, 2, 4, 5], 5: [1, 2, 3, 5, 6], 6: [1, 2, 3, 4, 5, 6], 7: [0, 1, 2, 3, 4, 5, 6] };
for (const n of Object.keys(dayPatterns)) for (const eq of eqs) for (const st of styles) for (const xp of exps) for (const inj of injSets) {
  const p = { ...base, days: dayPatterns[n], equipment: eq, style: st, experience: xp, injuries: inj };
  for (let i = 0; i < 14 * 3; i += 1) {
    const d = OM.addDays('2026-10-19', i * 3); // spread over ~18 weeks, all phases
    const w = OM.buildWorkout(d, p, '2026-10-19', false);
    wcount++;
    if (w.rest) { ok(w.minutes === 45, 'rest day 45'); continue; }
    minM = Math.min(minM, w.minutes); maxM = Math.max(maxM, w.minutes);
    ok(w.minutes >= 38 && w.minutes <= 47, `duration ${w.minutes} for ${n}d ${eq} ${st} ${xp} ${inj} ${w.key}`);
    const items = w.blocks.flatMap(b => b.items || []);
    ok(items.length >= 2, `has exercises ${n}d ${eq} ${st} ${w.key}`);
    const ids = items.map(it => it.ex.id);
    ok(new Set(ids).size === ids.length, 'no duplicate exercise in a session');
    for (const it of items) {
      ok(it.ex.eq.includes({ gym: 'g', dumbbells: 'd', bodyweight: 'b' }[eq]), `equipment respected ${it.ex.id} for ${eq}`);
      for (const j of inj) ok(!it.ex.avoid.includes(LET[j]), `injury respected ${it.ex.id} for ${j}`);
      ok(it.sets >= 1 && it.sets <= 5, 'sets in range');
    }
  }
}
const caut = OM.buildWorkout('2026-10-19', { ...base, style: 'mix' }, '2026-10-19', true);
ok(caut.blocks.some(b => b.cond && /conversation/.test(b.lines[0])), 'caution swaps intervals for steady cardio');
// progression phases
ok(OM.buildWorkout('2026-10-19', base, '2026-10-19').phase.name === 'Build', 'week1 build');
ok(OM.buildWorkout(OM.addDays('2026-10-19', 21), base, '2026-10-19').phase.name === 'Push', 'week4 push');
ok(OM.buildWorkout(OM.addDays('2026-10-19', 35), base, '2026-10-19').phase.deload, 'week6 deload');
// exercises rotate after a 6-week cycle
const a1 = OM.buildWorkout('2026-10-19', base, '2026-10-19').blocks[1].items.map(i => i.ex.id).join();
const a2 = OM.buildWorkout(OM.addDays('2026-10-19', 42), base, '2026-10-19').blocks[1].items.map(i => i.ex.id).join();
ok(a1 !== a2, 'exercise selection rotates each 6-week cycle');

// 4b. Arm isolation (2026-10-30): compound first, arms only from time left, upper and full-body days only
{
  const ARM = ['dbcurl', 'hammer', 'cablecurl', 'bagcurl', 'ohext', 'pushdown', 'cgpush'];
  for (const id of ARM) { const e = OM.EX.find(x => x.id === id); ok(e && e.kind === 'a' && e.cue && e.cue.length > 20, 'arm exercise with a plain cue: ' + id); }
  ok(OM.EX.find(x => x.id === 'ohext').avoid.includes('s'), 'overhead extension avoided with a shoulder injury');
  ok(!OM.EX.some(x => /dip/i.test(x.name)), 'no bench dips');
  const UPPER_ONLY = ['UP_A', 'UP_B', 'PUSH', 'PULL'], LOWER = ['LO_A', 'LO_B', 'LEGS', 'COND'];
  let armSessions = 0, upperChecked = 0, biWeeks = 0, triWeeks = 0, weeks = 0, supersets = 0;
  for (const n of Object.keys(dayPatterns)) for (const eq of eqs) for (const st of styles) for (const xp of exps) for (const inj of [[], ['shoulders'], ['knees', 'back', 'shoulders']]) for (const pro of [null, { phase: 'cut' }, { phase: 'bulk' }]) {
    if (pro && xp !== 'advanced') continue;
    const p = { ...base, days: dayPatterns[n], equipment: eq, style: st, experience: xp, injuries: inj };
    for (let wk = 0; wk < 7; wk++) {
      let wkBi = 0, wkTri = 0, wkUpper = 0;
      for (let d = 0; d < 7; d++) {
        const date = OM.addDays('2026-10-19', wk * 7 + d);
        const w = OM.buildWorkout(date, p, '2026-10-19', false, pro);
        if (w.rest) continue;
        const items = w.blocks.flatMap(b => b.items || []);
        const arms = items.filter(it => it.arm);
        ok(arms.every(it => ARM.includes(it.ex.id)), 'only arm exercises are flagged arm');
        ok(items.filter(it => ARM.includes(it.ex.id)).every(it => it.arm), 'arm exercises only come from arm work');
        if (LOWER.includes(w.key)) ok(arms.length === 0, `no arm isolation on lower or conditioning days (${w.key})`);
        if (inj.includes('shoulders')) ok(!arms.some(it => it.ex.id === 'ohext'), 'no overhead extension with a shoulder injury');
        if (eq === 'bodyweight') ok(arms.every(it => it.ex.id === 'bagcurl' || it.ex.id === 'cgpush'), 'bodyweight plans: backpack curl or close-grip push-up');
        if (xp === 'beginner' && !pro) ok(arms.length <= 1 && arms.every(it => it.optional), 'beginners: at most one arm exercise, marked optional');
        ok(arms.length <= 2 && arms.filter(it => it.ex.patterns[0] === 'bi').length <= 1 && arms.filter(it => it.ex.patterns[0] === 'tri').length <= 1, 'at most 1 biceps + 1 triceps');
        ok(arms.every(it => it.reps === '10–15' && it.sets >= 1 && it.sets <= 3), 'arm work 1–3 sets of 10–15');
        if (w.phase.deload) ok(arms.every(it => it.sets <= 2), 'deload: arm work 1–2 sets');
        else ok(arms.every(it => it.sets >= 2), 'arm work 2–3 sets outside deload');
        // compound first: arm work comes after every compound lift
        const lastC = items.map(it => it.ex.kind).lastIndexOf('c'), firstA = items.findIndex(it => it.arm);
        if (firstA >= 0) ok(firstA > lastC && items.slice(firstA).every(it => it.arm), 'arm work comes last, after the compound lifts');
        // compound lifts keep the sets they would have had without arm work (only extra top-up sets can go)
        const noArm = OM.buildWorkout(date, p, '2026-10-19', false, pro, true).blocks.flatMap(b => b.items || []);
        const target = it => { const exp = pro ? 'advanced' : xp; const bc = exp === 'advanced' ? 4 : exp === 'intermediate' ? 3 : (w.week - 1 < 2 ? 2 : 3); return Math.max(w.phase.deload ? 1 : 2, Math.min(5, bc + w.phase.addSet)); };
        for (const it of noArm.filter(it => it.ex.kind === 'c' && !it.fill)) {
          const m = items.find(x => x.ex.id === it.ex.id);
          ok(m && m.sets >= Math.min(it.sets, target(it)), `compound sets kept with arm work ${it.ex.id} ${w.key} ${eq} ${st} ${xp}`);
        }
        if (arms.length) { armSessions++; ok(w.minutes >= 40 && w.minutes <= 46, `session with arm work ${w.minutes} min (40–46)`); }
        ok(w.minutes <= 46, 'no session over 46 min');
        if (arms.some(it => it.superset)) {
          supersets++;
          ok(!!pro || xp !== 'beginner', 'supersets are for intermediate+ or PRO');
          ok(arms.length === 2 && arms[0].rest === 0 && arms[1].rest > 0, 'superset: straight into the second exercise, then rest');
        }
        if (pro && arms.length === 2 && !arms[0].circuit) ok(arms[0].superset, 'PRO does both arm exercises as a superset');
        if (UPPER_ONLY.includes(w.key) && xp !== 'beginner' && eq !== 'bodyweight' && st !== 'cardio') { upperChecked++; ok(arms.length >= 1, `upper day for intermediate+ has arm work ${w.key} ${eq} ${st} ${xp} ${inj}`); }
        if (UPPER_ONLY.includes(w.key) || /^FB/.test(w.key)) wkUpper++;
        wkBi += arms.filter(it => it.ex.patterns[0] === 'bi').length; wkTri += arms.filter(it => it.ex.patterns[0] === 'tri').length;
      }
      if (xp !== 'beginner' && eq === 'gym' && wkUpper >= 2 && ['4', '6'].includes(n)) { weeks++; if (wkBi) biWeeks++; if (wkTri) triWeeks++; }
    }
  }
  ok(armSessions > 1000, 'arm work appears in many sessions: ' + armSessions);
  ok(upperChecked > 500, 'upper days checked: ' + upperChecked);
  ok(biWeeks === weeks && triWeeks === weeks, `4- and 6-day gym weeks get both biceps and triceps work (${biWeeks}/${triWeeks} of ${weeks})`);
  ok(supersets > 0, 'supersets appear when both fit');
  // weekly sets count direct arm sets one each
  const p4 = { ...base, days: [1, 2, 4, 5], experience: 'intermediate' };
  const vol = OM.weeklyVolume('2026-10-19', p4, '2026-10-19', false, null), volNo = {};
  let bi = 0, tri = 0, biC = 0, triC = 0;
  for (let d = 0; d < 7; d++) { const w = OM.buildWorkout(OM.addDays('2026-10-19', d), p4, '2026-10-19', false, null); if (w.rest) continue; w.blocks.flatMap(b => b.items || []).forEach(it => { const pt = it.ex.patterns; if (pt.includes('bi')) bi += it.sets; if (pt.includes('tri')) tri += it.sets; if (pt.some(x => x === 'pull_h' || x === 'pull_v')) biC += it.sets; if (pt.some(x => x === 'push_h' || x === 'push_v')) triC += it.sets; }); }
  ok(bi > 0 && tri > 0, 'intermediate 4-day week has direct biceps and triceps sets');
  ok(vol.find(v => v.muscle === 'Biceps').sets === bi + biC, 'weekly Biceps sets = pulls + direct curls');
  ok(vol.find(v => v.muscle === 'Triceps').sets === tri + triC, 'weekly Triceps sets = presses + direct triceps work');
}

// 5. Meals: diets x allergies x regions
const diets = ['none', 'pescatarian', 'vegetarian', 'vegan'];
const allergySets = [[], ['egg'], ['fish'], ['shellfish'], ['peanut'], ['dairy'], ['gluten'], ['egg', 'gluten'], ['fish', 'shellfish'], ['soy']];
let kErrMain = [], kErrVegan = []; let mealDays = 0, kErr = [], pRatio = [], costs = { JM: [], US: [] };
for (const region of ['JM', 'US', 'OTHER']) for (const diet of diets) for (const al of allergySets) for (const budget of [1, 3]) {
  for (const prof of [base, { ...base, sex: 'female', weightKg: 65, heightCm: 160, goalKg: 60 }, { ...base, weightKg: 110, goalKg: 90 }, { ...base, goalKg: 88 }]) {
    const p = { ...prof, region, diet, allergies: al, budget };
    const T2 = OM.calcTargets(p);
    const pt = OM.priceTable(p, {});
    for (let i = 0; i < 7; i++) {
      const plan = OM.planDay(OM.addDays('2026-10-22', i), p, T2, pt, {});
      mealDays++;
      const ex = OM.excludedTags(p);
      for (const m of plan.meals) {
        ok(!m.empty, `slot ${m.slot.key} has options for ${diet} ${al}`);
        if (m.empty) continue;
        for (const it of m.items) {
          ok((OM.ING[it.id].tags || []).every(t => !ex.includes(t)), `diet/allergy respected: ${it.id} in ${diet}/${al}`);
          ok(isFinite(it.g) && it.g > 0 && isFinite(it.cost) && it.cost > 0, `valid amount/cost ${it.id}`);
        }
      }
      const ids = plan.meals.map(m => m.tpl && m.tpl.id); plan.meals.forEach(m => m.name && ok(!/\{[pcf]\}/.test(m.name), 'name filled'));
      plan.meals.forEach(m => { if (m.name && m.items && !m.custom) { ok(!/peanut butter/i.test(m.name) || m.items.some(it => it.id === 'pb'), `dish name only says peanut butter when it is in the meal (${m.name}, ${al})`); if (al.includes('peanut')) ok(!/peanut/i.test(m.name), `peanut allergy: no peanut in dish names (${m.name})`); } });
      ok(ids[1] !== ids[2], 'lunch differs from dinner');
      kErr.push((plan.tot.k - T2.kcal) / T2.kcal); if (diet !== 'vegan') kErrMain.push(Math.abs(plan.tot.k - T2.kcal) / T2.kcal); else kErrVegan.push(Math.abs(plan.tot.k - T2.kcal) / T2.kcal);
      pRatio.push(plan.tot.p / T2.protein);
      if (region !== 'OTHER' && diet === 'none' && !al.length && prof === base && budget === 1) costs[region].push(plan.tot.cost);
    }
  }
}
const absK = kErr.map(Math.abs).sort((a, b) => a - b);
const pct = (arr, q) => arr[Math.floor(arr.length * q)];
console.log(`Meal-days generated: ${mealDays}`);
console.log(`Calorie error vs target  median ${(pct(absK, .5) * 100).toFixed(1)}%  90th pct ${(pct(absK, .9) * 100).toFixed(1)}%  max ${(absK[absK.length - 1] * 100).toFixed(1)}%`);
const pr = pRatio.slice().sort((a, b) => a - b);
console.log(`Protein hit vs target   10th pct ${(pct(pr, .1) * 100).toFixed(0)}%  median ${(pct(pr, .5) * 100).toFixed(0)}%`);
kErrMain.sort((a,b)=>a-b); kErrVegan.sort((a,b)=>a-b);
console.log(`  non-vegan days: median ${(pct(kErrMain,.5)*100).toFixed(1)}%  90th ${(pct(kErrMain,.9)*100).toFixed(1)}%   vegan days: median ${(pct(kErrVegan,.5)*100).toFixed(1)}%  90th ${(pct(kErrVegan,.9)*100).toFixed(1)}%`);
ok(pct(kErrMain, .9) < 0.12, '90% of non-vegan days within 12% of calorie target');

// omnivore protein specifically
const omniP = []; for (let i = 0; i < 28; i++) { const T3 = OM.calcTargets(base); const pl = OM.planDay(OM.addDays('2026-10-22', i), base, T3, OM.priceTable(base, {}), {}); omniP.push(pl.tot.p / T3.protein); }
omniP.sort((a, b) => a - b); console.log(`Omnivore protein hit     10th pct ${(pct(omniP, .1) * 100).toFixed(0)}%  median ${(pct(omniP, .5) * 100).toFixed(0)}%`);
ok(pct(omniP, .5) * 2.0 >= 1.6, 'omnivore median protein >= 1.6 g/kg (muscle-gain plateau, Morton 2018)');

const avg = a => a.reduce((x, y) => x + y, 0) / a.length;
console.log(`Avg daily food cost (80 kg man, losing): Jamaica J$${avg(costs.JM).toFixed(0)}  USA $${avg(costs.US).toFixed(2)}`);

// swaps change the meal
const pt0 = OM.priceTable(base, {}), T0 = OM.calcTargets(base);
const p0 = OM.planDay('2026-10-22', base, T0, pt0, {});
const p1 = OM.planDay('2026-10-22', base, T0, pt0, { '2026-10-22': { l: 1 } });
ok(p0.meals[1].tpl.id !== p1.meals[1].tpl.id, 'swap changes lunch');
// custom prices flow through
const ptC = OM.priceTable(base, { rice: { pr: 360 } });
ok(ptC.items.rice.pr === 360 && ptC.items.rice.conf === 'yours', 'custom price applied');

// 6. Shopping list
const sl = OM.shoppingList('2026-10-22', 7, base, T0, pt0, {});
ok(sl.rows.length > 8, 'shopping rows');
ok(sl.total >= sl.eatenCost * 0.98, 'shopping total covers food eaten (rounded up to pack sizes)');
console.log(`7-day shop (Jamaica): J$${sl.total.toFixed(0)} to buy, J$${sl.eatenCost.toFixed(0)} of it eaten this week`);
sl.rows.forEach(r => { ok(r.qty > 0 && isFinite(r.cost), 'row valid ' + r.id); if (!r.price.weighed) ok(Number.isInteger(r.qty), 'whole packs for ' + r.id); else ok(r.qty * 2 === Math.round(r.qty * 2), 'half-pound steps for ' + r.id); });
// every price is a pack with a store and a date
for (const reg of ['JM', 'US']) for (const [id, it] of Object.entries(OM.PRICES[reg].items)) ok(it.u && it.g > 0 && it.pr > 0 && it.store && it.date && !/serving/i.test(it.u), `pack price ${reg} ${id}`);
ok(Object.keys(OM.PRICES.JM.items).length === Object.keys(OM.ING).length, 'every ingredient has a Jamaica price');
// plates keep a real portion of starch in main meals
{ const T1 = OM.calcTargets(base), pt1 = OM.priceTable(base, {});
  for (let i = 0; i < 30; i++) for (const m of OM.planDay(OM.addDays('2026-10-22', i), base, T1, pt1, {}).meals) {
    if (m.slot.key === 'l' || m.slot.key === 'd') { const c = m.items.find(x => x.role === 'carb'); ok(OM.ING[c.id].k * c.g / 100 >= 0.2 * m.kT, 'starch portion on ' + m.name); }
  } }
// custom price with store
const ptS = OM.priceTable(base, { egg: { pr: 1100, store: 'Hi-Lo', date: '23 Oct 2026' } });
ok(ptS.items.egg.store === 'Hi-Lo' && /Hi-Lo/.test(ptS.items.egg.src), 'store recorded on your price');
ok(OM.CHANGES.length >= 1 && OM.CHANGES[0].d >= OM.CHANGES[OM.CHANGES.length - 1].d, 'changes log newest first');
// What's new button: unseen count
{
  const C = OM.CHANGES, keys = C.map(OM.changeKey);
  ok(new Set(keys).size === keys.length, 'each What\'s new entry has a unique date + title');
  for (let i = 1; i < C.length; i++) ok(C[i - 1].d >= C[i].d, 'changes sorted newest first ' + i);
  for (const c of C) ok(/^\d{4}-\d{2}-\d{2}$/.test(c.d) && c.t && c.b.length >= 1 && c.b.length <= 4, 'change entry complete ' + c.t);
  ok(OM.unseenChanges(C, null) === C.length && OM.unseenChanges(C, '') === C.length, 'first visit: everything is new');
  ok(OM.unseenChanges(C, keys[0]) === 0, 'seen newest: nothing new');
  ok(OM.unseenChanges(C, keys[2]) === 2, 'two newer entries since last visit');
  ok(OM.unseenChanges(C) === C.length, 'defaults to the app\'s CHANGES');
  const L = [{ d: '2026-10-25', t: 'C' }, { d: '2026-10-24', t: 'B' }, { d: '2026-10-22', t: 'A' }];
  ok(OM.unseenChanges(L, '2026-10-23 Renamed') === 2, 'renamed entry falls back to the date');
  ok(OM.unseenChanges(L, '2026-10-25 Old title') === 0, 'renamed newest entry: nothing new');
}

// 6b. Budget levels, foods I buy, dish style by region, PRO protein top-up
{
  for (const reg of ['JM', 'US']) for (const [id, it] of Object.entries(OM.PRICES[reg].items)) ok(!it.tier || [1, 2, 3].includes(it.tier), `tier valid ${reg} ${id}`);
  ok(Object.keys(OM.PRICES.US.items).length === Object.keys(OM.ING).length, 'every ingredient has a US price');
  OM.LIKEABLE.forEach(id => ok(!!OM.ING[id], 'likeable food exists ' + id));
  {
    const was = OM.STORE.paused;
    OM.STORE.paused = false;
    ok(OM.priceTable({ region: 'JM' }, {}).items.whey.pr === OM.landed(OM.productById('on-whey-5')).price, 'JM whey priced from the OMGym Store while it is open');
    OM.STORE.paused = true;
    const wp = OM.priceTable({ region: 'JM' }, {}).items.whey;
    ok(wp.pr === 13800 && /Fitness Junkies/.test(wp.store) && wp.conf === 'store', 'JM whey priced from a local shop while the Store is paused');
    ok(OM.priceTable({ region: 'US' }, {}).items.whey.pr === OM.PRICES.US.items.whey.pr, 'US whey unaffected by the Store pause');
    OM.STORE.paused = was;
  }
  ok(OM.priceTable({ region: 'US' }, {}).items.bread.name === 'White sandwich bread', 'US shopping list uses US names');
  const tierOf = (pt, id) => pt.items[id].tier || 1;
  const allIds = p => { const pt = OM.priceTable(p, {}), T = OM.calcTargets(p); const ids = new Set(), tpls = new Set(); let prot = 0;
    for (let i = 0; i < 21; i++) { const d = OM.planDay(OM.addDays('2026-10-26', i), p, T, pt, {}); d.meals.forEach(m => { if (m.tpl) tpls.add(m.tpl); (m.items || []).forEach(it => ids.add(it.id)); ok(!/\{[pcf]\}/.test(m.name || ''), 'name placeholders filled'); }); prot += d.tot.p / T.protein; }
    return { ids, tpls, pt, prot: prot / 21 }; };
  for (const reg of ['JM', 'US']) {
    const b1 = allIds({ ...base, region: reg, budget: 1 });
    [...b1.ids].forEach(id => ok(tierOf(b1.pt, id) === 1, `Budget level (${reg}) only uses tier-1 foods: ${id}`));
    [...b1.tpls].forEach(t => ok(!t.cu || t.cu === (reg === 'JM' ? 'jm' : 'us'), `${reg} plan uses ${reg} dishes: ${t.id}`));
    const b2 = allIds({ ...base, region: reg, budget: 2 });
    [...b2.ids].forEach(id => ok(tierOf(b2.pt, id) <= 2, `Standard level (${reg}) stays within tier 2: ${id}`));
    const b3 = allIds({ ...base, region: reg, budget: 3 });
    ok([...b3.ids].some(id => tierOf(b3.pt, id) === 3), `Premium (${reg}) uses premium foods`);
    ok(b3.prot >= b1.prot - 0.03 && b2.prot >= b1.prot - 0.03, `higher budgets keep protein (${reg}: ${b1.prot.toFixed(2)} ${b2.prot.toFixed(2)} ${b3.prot.toFixed(2)})`);
    const likes = allIds({ ...base, region: reg, budget: 1, likes: ['greekyog', 'berries'] });
    ok(likes.ids.has('greekyog') && likes.ids.has('berries'), `foods I buy appear on a Budget plan (${reg})`);
    const mix = allIds({ ...base, region: reg, cuisine: 'mix' });
    ok([...mix.tpls].some(t => t.cu === 'jm') && [...mix.tpls].some(t => t.cu === 'us'), `"Both" dish style mixes Jamaican and American dishes (${reg})`);
  }
  ok(OM.cuisineOf({ region: 'US', cuisine: 'jm' }) === 'jm' && OM.cuisineOf({ region: 'US' }) === 'us' && OM.cuisineOf({ region: 'OTHER' }) === 'mix', 'dish style follows region unless chosen');
  // likes never override diet or allergies
  const vg = allIds({ ...base, region: 'US', diet: 'vegan', likes: ['greekyog', 'whey', 'chickbreast'] });
  ok(!['greekyog', 'whey', 'chickbreast', 'cottage'].some(id => vg.ids.has(id)), 'foods I buy never break a vegan diet');
  const df = allIds({ ...base, region: 'JM', budget: 3, allergies: ['dairy'], likes: ['greekyog'] });
  ok(!['greekyog', 'whey', 'cottage', 'milk'].some(id => df.ids.has(id)), 'foods I buy never break a dairy allergy');
  // weekly cost by level: Budget <= Premium
  for (const reg of ['JM', 'US']) { const p = { ...base, region: reg }; const w = OM.weekCostByTier('2026-10-26', p, OM.calcTargets(p), OM.priceTable(p, {}), {}); ok(w[1] > 0 && w[1] <= w[3], `Premium week costs more than Budget (${reg}: ${w[1].toFixed(0)} vs ${w[3].toFixed(0)})`); console.log(`Week of food eaten, ${reg}: Budget ${w[1].toFixed(0)}  Standard ${w[2].toFixed(0)}  Premium ${w[3].toFixed(0)}`); }
  // PRO: protein top-up lifts the cut plan toward 2.3 g/kg without overshooting calories
  for (const reg of ['JM', 'US']) for (const b of [1, 3]) {
    const p = { ...base, region: reg, budget: b, experience: 'advanced' }; const pt = OM.priceTable(p, {});
    const Tp = OM.calcTargets(p, 0, { phase: 'cut', rate: 0.0075 }); let pr = 0, kk = 0, tops = 0;
    for (let i = 0; i < 14; i++) { const d = OM.planDay(OM.addDays('2026-10-26', i), p, Tp, pt, {}); pr += d.tot.p / Tp.protein; kk += d.tot.k / Tp.kcal; d.meals.forEach(m => (m.items || []).forEach(it => { if (it.role === 'topup') { tops++; ok(OM.TOPUP[it.id] && it.g > 0, 'top-up valid'); } })); }
    ok(tops > 0, `PRO cut gets a protein top-up (${reg} level ${b})`);
    ok(pr / 14 >= 0.88, `PRO cut reaches 88%+ of its protein target (${reg} level ${b}: ${(pr / 14 * 100).toFixed(0)}%)`);
    ok(Math.abs(kk / 14 - 1) < 0.05, `PRO top-up keeps calories within 5% (${reg} level ${b})`);
  }
  // Vegetarian and vegan protein (2026-10-25): soya chunks and chickpeas
  {
    const S = OM.ING.soya, C = OM.ING.chickpeas;
    near(S.k, 327, 0, 'soya chunks kcal = USDA defatted soy flour'); near(S.p, 51.5, 0, 'soya chunks protein = USDA'); near(C.k, 138, 0, 'chickpeas kcal = USDA canned drained'); near(C.p, 7.04, 0, 'chickpeas protein = USDA');
    for (const id of ['soya', 'chickpeas']) { const I = OM.ING[id]; ok(Math.abs(I.p * 4 + I.c * 4 + I.f * 9 - I.k) / I.k < 0.15, 'macros roughly add up for ' + id); ok(OM.LIKEABLE.includes(id), id + ' can be ticked under Foods I buy'); }
    ok((S.tags || []).includes('soy'), 'soya tagged soy (allergy)');
    for (const reg of ['JM', 'US']) for (const id of ['soya', 'chickpeas']) { const it = OM.PRICES[reg].items[id]; ok(it && it.g > 0 && it.pr > 0 && it.store && it.date && it.conf, `pack price for ${id} (${reg})`); ok((it.tier || 1) === 1, `${id} is a Budget food (${reg})`); }
    ok(OM.PRICES.JM.items.soya.conf === 'estimate' && OM.PRICES.JM.items.chickpeas.conf === 'estimate', 'Jamaican soya and chickpea prices labelled as estimates');
    const med = a => a.slice().sort((x, y) => x - y)[Math.floor(a.length / 2)];
    const profs = [base, { ...base, sex: 'female', weightKg: 65, heightCm: 160, goalKg: 60 }, { ...base, goalKg: 88 }];
    for (const reg of ['JM', 'US']) for (const diet of ['vegetarian', 'vegan']) for (const budget of [1, 3]) {
      const pr = [], kr = []; let soya = 0, chick = 0;
      for (const pf of profs) { const p = { ...pf, region: reg, diet, budget }, T = OM.calcTargets(p), pt = OM.priceTable(p, {});
        for (let i = 0; i < 28; i++) { const d = OM.planDay(OM.addDays('2026-10-26', i), p, T, pt, {}); pr.push(d.tot.p / T.protein); kr.push(Math.abs(d.tot.k - T.kcal) / T.kcal); d.meals.forEach(m => (m.items || []).forEach(it => { if (it.id === 'soya') soya++; if (it.id === 'chickpeas') chick++; })); } }
      const want = diet === 'vegan' ? 0.65 : 0.6;
      ok(med(pr) >= want, `${diet} ${reg} level ${budget}: median protein ${(med(pr) * 100).toFixed(0)}% of target (was about 50% before soya and chickpeas; want ${want * 100}%+)`);
      ok(med(kr) < 0.06, `${diet} ${reg} level ${budget}: calories stay on target (median error ${(med(kr) * 100).toFixed(1)}%)`);
      ok(soya > 0 && chick > 0, `${diet} ${reg} level ${budget} plans use soya chunks and chickpeas`);
      if (budget === 1) console.log(`Plant protein, ${reg} ${diet}: median ${(med(pr) * 100).toFixed(0)}% of target`);
    }
    // soy allergy: never soya; omnivore plans unchanged (plant dishes stay for plant diets)
    for (const reg of ['JM', 'US']) {
      const sa = allIds({ ...base, region: reg, diet: 'vegan', allergies: ['soy'], likes: ['soya'] });
      ok(!sa.ids.has('soya'), `soy allergy keeps soya chunks out even when ticked (${reg})`);
      const om = allIds({ ...base, region: reg });
      ok(!om.ids.has('soya') && !om.ids.has('chickpeas'), `omnivore plans unchanged: no soya or chickpeas (${reg})`);
      const lk = allIds({ ...base, region: reg, diet: 'vegetarian', likes: ['chickpeas'] });
      ok(lk.ids.has('chickpeas'), `chickpeas ticked under Foods I buy appear (${reg})`);
    }
    // PRO vegan cut: soya chunk top-up
    { const p = { ...base, region: 'JM', diet: 'vegan', experience: 'advanced' }, pt = OM.priceTable(p, {}), Tp = OM.calcTargets(p, 0, { phase: 'cut', rate: 0.0075 }); let soyTop = 0;
      for (let i = 0; i < 14; i++) OM.planDay(OM.addDays('2026-10-26', i), p, Tp, pt, {}).meals.forEach(m => (m.items || []).forEach(it => { if (it.role === 'topup' && it.id === 'soya') soyTop++; }));
      ok(soyTop > 0, 'PRO vegan cut gets a soya chunk top-up'); }
    ok(OM.calcTargets({ ...base, diet: 'vegan' }).protein === OM.calcTargets(base).protein, 'diet does not change the protein target (only the foods)');
  }
  // dish names match the starch on the plate (owner spotted "with sweet potato" over yellow yam, 2026-10-25)
  { const pj = { ...base, region: 'JM' }, T = OM.calcTargets(pj), pt = OM.priceTable(pj, {}); let seen = 0;
    for (let i = 0; i < 60; i++) for (const m of OM.planDay(OM.addDays('2026-10-26', i), pj, T, pt, {}).meals) if (m.tpl && m.tpl.id === 'm_steamchicken') { seen++; ok(m.name.toLowerCase().includes(OM.ING[m.carbId].short), 'brown-stew chicken name matches its starch: ' + m.name); ok(!/steamed chicken/i.test(m.name), 'no "steamed chicken"'); }
    ok(seen > 0, 'brown-stew chicken appears on Jamaican plans'); }
  // Move my data: code round trip and plain errors
  { const st = { v: 1, profile: { ...base, name: 'Gilly Ü' }, startDate: '2026-10-19', weights: [{ d: '2026-10-19', kg: 80 }, { d: '2026-10-22', kg: 79.6 }], days: { '2026-10-20': { done: true }, '2026-10-21': {} }, loads: {}, swaps: {}, prices: { JM: { rice: { pr: 400 } } }, shopTicks: {}, cart: {} };
    const code = OM.exportCode(st); ok(code.startsWith('OMGYM1:'), 'data code has its prefix');
    const r = OM.parseDataCode('  ' + code.slice(0, 40) + '\n' + code.slice(40) + ' ');
    ok(r.ok && JSON.stringify(r.data) === JSON.stringify(st), 'data code round trip (spaces and line breaks ignored, accents kept)');
    ok(r.summary.name === 'Gilly Ü' && r.summary.weighIns === 2 && r.summary.workouts === 1, 'data code summary');
    ok(OM.parseDataCode('Here you go: ' + code).ok, 'code found inside a pasted message');
    ok(OM.parseDataCode('omgym1:' + code.slice(7)).ok && OM.parseDataCode('Omgym1: ' + code.slice(7)).ok, 'lower-cased prefix from iPhone paste still accepted');
    for (const bad of ['', 'hello', 'OMGYM1:abc', 'OMGYM1:' + Buffer.from('{"v":2}').toString('base64'), 'OMGYM1:' + Buffer.from(JSON.stringify({ v: 1, profile: { name: 'x' } })).toString('base64'), code.slice(0, code.length - 12)])
      { const b = OM.parseDataCode(bad); ok(!b.ok && typeof b.msg === 'string' && b.msg.length > 5, 'bad data code rejected with a message: ' + bad.slice(0, 20)); }
  }
  // Build my own meal
  { const T = OM.calcTargets(base), pt = OM.priceTable(base, {});
    near(OM.ING.tortilla.k, 297, 0, 'tortilla kcal = USDA FDC 167535'); near(OM.ING.tortilla.p, 8, 0, 'tortilla protein = USDA');
    const m = OM.builtMeal({ base: 'wrap', prot: ['chickbreast'], veg: ['cabbage', 'tomato'] }, base, T, pt, 'l');
    ok(m.ok && m.items.find(i => i.id === 'tortilla').g === 98 && m.items.find(i => i.id === 'chickbreast').g === 120, 'regular wrap: 2 wraps and 120 g chicken breast');
    near(m.tot.k, (297 * 0.98 + 120 * 1.2 + 25 * 0.6 + 18 * 0.6), 1, 'built meal calories add up from USDA values');
    ok(m.name === 'Chicken breast wrap' && /Warm the wraps/.test(m.how) && /chicken breast/i.test(m.how), 'name and how-to');
    ok(!OM.builtMeal({ prot: ['tuna'] }, base, T, pt, 'l').ok, 'no base: asks for one');
    const big = OM.builtMeal({ base: 'pasta', bs: 1.4, prot: ['beef', 'salmon'], ps: 1.4, extra: ['oil', 'pb'] }, base, T, pt, 'l');
    ok(!big.kcal.ok && big.kcal.key === 'over' && /more than a lunch/.test(big.kcal.text), 'oversized meal flagged for the goal');
    const small = OM.builtMeal({ base: 'sandwich', bs: 0.7, veg: ['tomato'] }, base, T, pt, 'd');
    ok(!small.protein.ok && /Add a protein/.test(small.protein.text), 'meal with no protein flagged');
    // fit to goal (PRO) lands within 15% of the slot's calories and 80%+ of its protein for every base and protein
    for (const b of OM.BUILD.bases) for (const pid of Object.keys(OM.BUILD.proteins)) for (const prof of [base, { ...base, sex: 'female', weightKg: 62, heightCm: 160, goalKg: 58 }, { ...base, goalKg: 88 }]) {
      const T2 = OM.calcTargets(prof), f = OM.builtMeal({ base: b.id, prot: [pid], veg: ['cabbage'], fit: true }, prof, T2, pt, 'd');
      ok(f.tot.k <= f.kT * 1.15 && (f.tot.k >= f.kT * 0.85 || (f.kcal.key === 'under' && /add a side/.test(f.kcal.text))), `fit to goal: ${b.id} + ${pid} within 15% or honestly flagged (${Math.round(f.tot.k)} vs ${Math.round(f.kT)})`);
      if (prof === base) ok(Math.abs(f.tot.k / f.kT - 1) <= 0.15, `fit to goal on a fat-loss plan: ${b.id} + ${pid} within 15% (${Math.round(f.tot.k)} vs ${Math.round(f.kT)})`);
      ok(f.items.every(i => i.g > 0 && isFinite(i.g)), 'fit to goal: valid amounts');
    }
    // diet and allergies decide the choices
    const vg = OM.buildChoices({ diet: 'vegan', allergies: ['gluten'] });
    ok(!vg.proteins.some(id => ['chickbreast', 'tuna', 'egg', 'cottage', 'beef'].includes(id)) && vg.proteins.includes('soya') && !vg.bases.some(b => ['wrap', 'sandwich', 'pasta'].includes(b.id)), 'vegan + gluten-free builder choices');
    ok(OM.cleanDef({ base: 'wrap', prot: ['tuna', 'egg', 'beef'] }, base).prot.length === 2, 'at most 2 proteins');
    ok(OM.cleanDef({ base: 'wrap', prot: ['chickbreast'] }, { ...base, diet: 'vegan' }).base === null || OM.cleanDef({ base: 'wrap', prot: ['chickbreast'] }, { ...base, diet: 'vegan' }).prot.length === 0, 'a saved meal never breaks a later diet change');
    // in the plan: a built lunch replaces lunch, adds to the shopping list, never the snack
    const sw = { '2026-10-26': { cl: { base: 'wrap', prot: ['chickbreast'], veg: ['cabbage'], fit: true }, cs: { base: 'bowl', prot: ['tuna'] } } };
    const Tp = OM.calcTargets(base, 0, { phase: 'cut', rate: 0.0075 });
    const d = OM.planDay('2026-10-26', base, Tp, pt, sw);
    ok(d.meals[1].custom && d.meals[1].name === 'Chicken breast wrap' && !d.meals[3].custom, 'built lunch shows in the plan; snack untouched');
    ok(OM.shoppingList('2026-10-26', 1, base, Tp, pt, sw).rows.some(r => r.id === 'tortilla'), 'built meal goes on the shopping list');
    ok(d.meals[1].items.every(i => i.role !== 'topup'), 'PRO top-up never edits a built meal');
  }
  // methods never mention a food the person avoids (peanut, dairy), and new Jamaican dishes behave
  { const NAMES = { peanut: /peanut/i, dairy: /\bmilk\b|yogurt|cheese/i };
    for (const al of ['peanut', 'dairy']) for (const reg of ['JM', 'US']) for (const budget of [1, 3]) { const p = { ...base, region: reg, budget, allergies: [al] }, T = OM.calcTargets(p), pt = OM.priceTable(p, {});
      for (let i = 0; i < 42; i++) OM.planDay(OM.addDays('2026-10-20', i), p, T, pt, {}).meals.forEach(m => { if (m.how && al === 'peanut') ok(!NAMES.peanut.test(m.how), `method avoids peanut (${m.name}): ${m.how.slice(0, 60)}`); }); }
    for (const id of ['tofu', 'quinoa', 'cornbeef', 'liver', 'kidney', 'stewbeef', 'fish', 'sourdough']) { const I = OM.ING[id]; ok(I && Math.abs(I.p * 4 + I.c * 4 + I.f * 9 - I.k) / I.k < 0.2, 'USDA macros roughly add up for ' + id); }
    near(OM.ING.liver.k, 135, 0, 'beef liver = USDA FDC 169451'); near(OM.ING.cornbeef.p, 27.1, 0, 'corned beef = USDA FDC 170602'); near(OM.ING.tofu.p, 17.3, 0, 'tofu = USDA FDC 172475');
    ok(!OM.MEALS.some(m => /brown-stew mackerel/i.test(m.name)), 'no "brown-stew mackerel"');
    const ids = new Set(); const pj = { ...base, region: 'JM', budget: 2 }, Tj = OM.calcTargets(pj), ptj = OM.priceTable(pj, {});
    for (let i = 0; i < 90; i++) for (let sw = 0; sw < 3; sw++) OM.planDay(OM.addDays('2026-10-26', i), pj, Tj, ptj, { [OM.addDays('2026-10-26', i)]: { b: sw, l: sw, d: sw } }).meals.forEach(m => m.tpl && ids.add(m.tpl.id));
    for (const id of ['m_stewbeef', 'm_bakedchicken', 'm_cornbeef', 'b_cornbeef', 'b_liver', 'b_kidney', 'm_brownfish', 'm_stirfry']) ok(ids.has(id), 'Jamaican Standard plans include ' + id);
    const vg = new Set(); const pv = { ...base, region: 'JM', diet: 'vegan' }, Tv = OM.calcTargets(pv), ptv = OM.priceTable(pv, {});
    for (let i = 0; i < 60; i++) OM.planDay(OM.addDays('2026-10-26', i), pv, Tv, ptv, {}).meals.forEach(m => m.tpl && vg.add(m.tpl.id));
    ok(vg.has('m_tofucurry') || vg.has('m_tofustir'), 'vegan plans include tofu dishes');
    const sa = new Set(); const ps = { ...base, region: 'JM', diet: 'vegan', allergies: ['soy'] }; for (let i = 0; i < 30; i++) OM.planDay(OM.addDays('2026-10-26', i), ps, OM.calcTargets(ps), OM.priceTable(ps, {}), {}).meals.forEach(m => (m.items || []).forEach(it => sa.add(it.id)));
    ok(!sa.has('tofu') && !sa.has('soya'), 'soy allergy keeps tofu out');
  }
  // standard plans never get a top-up
  { const pt = OM.priceTable(base, {}), T = OM.calcTargets(base); for (let i = 0; i < 14; i++) OM.planDay(OM.addDays('2026-10-26', i), base, T, pt, {}).meals.forEach(m => (m.items || []).forEach(it => ok(it.role !== 'topup', 'no top-up without PRO'))); }
}

// 7. Trend / adaptive
const ws = []; for (let i = 0; i < 21; i += 2) ws.push({ d: OM.addDays('2026-10-01', i), kg: 80 - i * 0.02 });
const tr = OM.trend(ws, '2026-10-21');
near(tr.perWeek, -0.14, 0.01, 'trend slope');
const sug = OM.suggestAdjust(T0, tr, 80);
ok(sug && sug.delta === -150, 'slow loss suggests -150');
const fast = []; for (let i = 0; i < 21; i += 2) fast.push({ d: OM.addDays('2026-10-01', i), kg: 80 - i * 0.2 });
ok(OM.suggestAdjust(T0, OM.trend(fast, '2026-10-21'), 80).delta === 150, 'too-fast loss suggests +150');
ok(OM.trend(ws.slice(0, 3), '2026-10-21') === null, 'not enough data -> no trend');

// 8. Store pricing
{
  const cfg = OM.STORE;
  for (const pr of OM.PRODUCTS) {
    const l = OM.landed(pr);
    const goods = pr.usd * 1.07 * cfg.fx, freight = pr.lb * 600, cif = goods + freight, duty = cif * 0.2, gct = (cif + duty) * 0.15;
    const fees = cif * (0.003 + 0.0085) + (cif > 5500 ? 100 : 0), cost = goods + freight + duty + gct + fees;
    near(l.cost, cost, 0.01, 'landed cost ' + pr.id);
    ok(l.price >= cost * 1.15 && l.price < cost * 1.15 + 50, '15% markup, rounded up to J$50: ' + pr.id);
    ok(l.price % 50 === 0, 'price rounded ' + pr.id);
    ok(pr.lb > 0 && pr.usd > 0 && pr.name && pr.size, 'product complete ' + pr.id);
  }
  ok(cfg.freightPerLb === 600 && cfg.markup === 0.15 && cfg.duty === 0.2 && cfg.gct === 0.15, 'store settings match owner + Customs');
  ok(/^1\d{10}$/.test(cfg.whatsapp), 'WhatsApp number in international form');
  ok(typeof cfg.paused === 'boolean' && cfg.pauseNote.length > 40, 'Store pause switch and note present');
  const c4 = OM.PRODUCTS.find(x => x.stim);
  ok(OM.productView(c4, { age: 16 }).hidden, 'pre-workout hidden under 18');
  ok(OM.productView(c4, { age: 30, pregnant: true }).hidden, 'pre-workout hidden in pregnancy');
  ok(OM.productView(c4, { age: 30, parq: [true] }).hidden, 'pre-workout hidden after a health-screen yes');
  ok(!OM.productView(c4, { age: 30, parq: [false] }).hidden, 'pre-workout shown otherwise');
  const whey = OM.PRODUCTS.find(x => x.id === 'on-whey-5');
  ok(OM.productView(whey, { diet: 'vegan' }).conflict.includes('dairy'), 'whey flagged for vegans');
  ok(OM.productView(whey, { allergies: ['dairy'] }).conflict.includes('dairy'), 'whey flagged for dairy allergy');
  const o = OM.orderText({ 'on-whey-5': 2, 'jump-rope': 1 }, cfg, 'Kim');
  ok(o.count === 2 && o.total === OM.landed(whey).price * 2 + OM.landed(OM.PRODUCTS.find(x => x.id === 'jump-rope')).price, 'order total');
  ok(/Name: Kim/.test(o.text) && /2 × Optimum Nutrition/.test(o.text), 'order text');
  ok(OM.orderText({}, cfg).count === 0, 'empty bag');
  // price provenance: every Amazon price has a source, a valid date and a known confidence level
  for (const pr of OM.PRODUCTS) {
    ok(typeof pr.src === 'string' && pr.src.length > 10, 'price source ' + pr.id);
    ok(/^\d{4}-\d{2}-\d{2}$/.test(pr.date) && OM.dayNum(pr.date) <= OM.dayNum('2026-10-23'), 'price date ' + pr.id);
    ok(Object.keys(OM.PRICE_CONF).includes(pr.conf), 'price confidence ' + pr.id);
  }
  ok(/^\d{4}-\d{2}-\d{2}$/.test(cfg.fxDate) && cfg.fx >= 150 && cfg.fx <= 175, 'exchange rate dated and plausible');
  const pc = (conf, date, today) => OM.priceCheck({ conf, date }, today);
  ok(!pc('amazon', '2026-10-01', '2026-10-31').stale && !pc('amazon', '2026-10-01', '2026-10-31').confirm, 'fresh Amazon price needs no check');
  ok(pc('amazon', '2026-10-01', '2026-11-01').stale, 'Amazon price over 30 days old needs a check');
  ok(pc('tracker', '2026-10-20', '2026-10-23').confirm && !pc('tracker', '2026-10-20', '2026-10-23').stale, 'tracker price fresh but still to confirm');
  ok(pc('estimate', undefined, '2026-10-23').stale && pc('mystery', '2026-10-23', '2026-10-23').label === 'Estimate', 'missing date or unknown level treated as estimate');
  // whey 5 lb reflects the Oct 2026 tracker price, and the store never sells below landed cost
  ok(whey.usd === 114.99, 'whey 5 lb at Oct 2026 Amazon tracker price');
  for (const pr of OM.PRODUCTS) ok(OM.landed(pr).profit > 0, 'positive margin ' + pr.id);
  // flavours, Amazon links, order links
  ok(OM.cartKey('on-whey-5') === 'on-whey-5.drc' && OM.cartKey('jump-rope') === 'jump-rope', 'default flavour key');
  const merged = OM.normalizeCart({ 'on-whey-5': 1, 'on-whey-5.drc': 2, 'on-whey-5.nope': 1, 'ghost': 3, 'gloves.l': 0 });
  ok(merged['on-whey-5.drc'] === 4 && Object.keys(merged).length === 1, 'old bag keys merge into one line: ' + JSON.stringify(merged));
  const a1 = OM.amazonLink(whey, OM.variantOf(whey, 'vic'));
  ok(a1.exact && a1.url === 'https://www.amazon.com/dp/B000GISU1M', 'exact Amazon link for a flavour seen on Amazon');
  const iso = OM.productById('iso100-5'), a2 = OM.amazonLink(iso, OM.variantOf(iso, 'fbr'));
  ok(!a2.exact && /amazon\.com\/s\?k=/.test(a2.url) && /Fudge%20Brownie/.test(a2.url), 'search link includes the flavour');
  const gl = OM.productById('gloves'), a3 = OM.amazonLink(gl, OM.variantOf(gl, 'l'));
  ok(!/Large/.test(a3.url), 'glove size is not put in the search text');
  for (const pr of OM.PRODUCTS) { ok(pr.pic && pr.q, 'picture and Amazon search text for ' + pr.id); (pr.variants || []).forEach(v => ok(!v.asin || /^B0[0-9A-Z]{8}$/.test(v.asin), 'ASIN format ' + v.asin)); }
  const bag = { 'on-whey-5.vic': 2, 'jump-rope': 1, 'gloves.xl': 1 };
  const ot = OM.orderText(bag, cfg, ' Kim B ', '2026-10-23');
  ok(/order OM-1023-[A-Z2-9]{4}/.test(ot.text) && ot.text.includes('Vanilla Ice Cream') && ot.text.includes('XL') && ot.text.includes(ot.url), 'order message has number, flavours, sizes and link');
  ok(ot.url.startsWith('https://876lab.github.io/omgym/?o=') && !/[*~_\s]/.test(ot.url), 'order link is WhatsApp-safe (no * ~ _ or spaces)');
  ok(OM.orderText(bag, cfg, 'Kim B', '2026-10-23').id === ot.id && OM.orderText({ 'jump-rope': 2 }, cfg, 'Kim B', '2026-10-23').id !== ot.id, 'order number is stable for the same bag and changes with it');
  const po = OM.parseOrder(ot.url.split('?')[1]);
  ok(po.id === ot.id && po.name === 'Kim B' && po.lines.length === 3 && po.lines.find(l => l.pk.key === 'on-whey-5.vic').qty === 2, 'order link opens back into the same items');
  ok(OM.parseOrder('?o=' + encodeURIComponent('ghost.x.2,on-whey-5.drc.999,jump-rope.x.-1') + '&id=X').lines.length === 1, 'unknown items and silly quantities ignored');
  ok(OM.parseOrder('?foo=1') === null, 'no order in a normal link');
  const sum = OM.orderSummary(po.lines, cfg);
  near(sum.price, ot.total, 0.01, 'order sheet total matches the quote');
  near(sum.usd, 114.99 * 2 + 9.99 + 19.99, 0.01, 'Amazon subtotal');
  console.log('Store prices: ' + OM.PRODUCTS.map(x => x.id + ' J$' + OM.landed(x).price.toLocaleString()).join(', '));
}
// 9. PRO phases, training and check-ins
{
  const adv = { ...base, weightKg: 85, goalKg: 80, experience: 'advanced', days: [1, 2, 4, 5] };
  const cut = OM.calcTargets(adv, 0, { phase: 'cut', rate: 0.0075 });
  ok(cut.goalType === 'lose' && cut.pro === 'cut' && Math.abs(cut.protein - Math.round(85 * 2.3)) <= 1, 'PRO cut protein 2.3 g/kg: ' + cut.protein);
  ok(cut.tdee - cut.kcal <= cut.tdee * 0.25 + 10 && cut.kcal >= 1500, 'PRO cut keeps the deficit cap and floor');
  const tiny = OM.calcTargets({ ...adv, sex: 'female', weightKg: 52, heightCm: 155, age: 40, activity: 'desk', days: [1] }, 0, { phase: 'cut', rate: 0.01 });
  ok(tiny.kcal >= 1200, 'PRO cut never below 1,200 kcal for women: ' + tiny.kcal);
  const lb = OM.calcTargets(adv, 0, { phase: 'bulk', rate: 0.0015 }), sb = OM.calcTargets(adv, 0, { phase: 'bulk', rate: 0.0025 });
  ok(lb.goalType === 'gain' && lb.kcal - lb.tdee >= 95 && lb.kcal - lb.tdee <= lb.tdee * 0.15 + 10 && sb.kcal > lb.kcal, 'PRO bulk surplus 100 kcal to 15% of maintenance, faster > lean');
  ok(Math.abs(lb.protein - Math.round(85 * 2.0)) <= 1, 'PRO bulk protein 2.0 g/kg');
  const mt = OM.calcTargets(adv, 0, { phase: 'maintain' });
  ok(mt.goalType === 'maintain' && Math.abs(mt.kcal - mt.tdee) <= 10, 'PRO maintain at maintenance');
  ok(OM.calcTargets({ ...adv, age: 16 }, 0, { phase: 'cut' }).goalType === 'maintain', 'PRO ignored under 18');
  ok(OM.calcTargets({ ...adv, sex: 'female', pregnant: true }, 0, { phase: 'bulk' }).goalType === 'maintain', 'PRO ignored in pregnancy');
  ok(OM.calcTargets(adv, 0, { phase: 'nonsense' }).pro === null, 'unknown PRO phase ignored');
  const wPush = OM.buildWorkout(OM.addDays('2026-10-19', 21), adv, '2026-10-19', false, { phase: 'cut' });
  const comp = wPush.blocks.flatMap(b => b.items || []).filter(i => i.ex.kind === 'c');
  ok(wPush.pro && wPush.phase.rir === '0–1' && comp.every(i => i.reps === '5–8'), 'PRO cut push week: 0–1 reps in reserve, 5–8 reps');
  ok(OM.buildWorkout(OM.addDays('2026-10-19', 21), adv, '2026-10-19', true, { phase: 'cut' }).phase.rir === '1–2', 'health-screen caution keeps standard effort in PRO');
  // PRO effort limit (2026-12-11): health-screen yes, pregnancy and under-18 switch off near-failure sets and heavy 5–8 reps
  {
    ok(OM.proEffortLimit(adv, false) === null, 'no effort limit for a healthy adult');
    ok(OM.proEffortLimit(null, true) === null, 'no profile: no limit');
    const cases = [
      ['health', { ...adv, parq: [false, false, true] }, true],
      ['pregnant', { ...adv, sex: 'female', pregnant: true }, true],
      ['under18', { ...adv, age: 16 }, false],
      ['health', { ...adv, age: 16, parq: [true] }, true] // health-screen reason wins
    ];
    for (const [reason, prof, caution] of cases) {
      const L = OM.proEffortLimit(prof, caution);
      ok(L && L.reason === reason && L.title === 'PRO effort is limited', 'effort limit reason ' + reason);
      ok(/8–12 reps/.test(L.text) && /never close to failure/.test(L.text) && !/pain/.test(L.text), 'limit text names 8–12 reps and no failure: ' + reason);
      ok(reason === 'health' ? /doctor/.test(L.text) && /Health check/.test(L.text) : reason === 'pregnant' ? /midwife/.test(L.text) && /maintenance/.test(L.text) : /coach/.test(L.text) && /maintenance/.test(L.text), 'limit text says what to do: ' + reason);
      ok(reason === 'under18' ? !/intervals/.test(L.text) : /no hard intervals/.test(L.text), 'intervals mentioned only when caution swaps them: ' + reason);
      let trainSeen = 0, restSeen2 = 0;
      for (const ph of ['cut', 'bulk', 'maintain']) for (const eq of ['gym', 'dumbbells', 'bodyweight']) for (let i = 0; i < 42; i++) {
        const w = OM.buildWorkout(OM.addDays('2026-10-19', i), { ...prof, equipment: eq }, '2026-10-19', caution, { phase: ph });
        if (w.rest) { restSeen2++; ok(w.pro && w.title === 'PRO recovery day', 'limited PRO rest day still PRO'); continue; }
        trainSeen++;
        ok(w.pro && w.limit && w.limit.reason === reason, 'limited PRO workout carries the limit');
        ok(!/0–1/.test(w.phase.rir) && ['2–3', '1–2', '3–4'].includes(w.phase.rir), 'limited PRO never near failure: ' + w.phase.rir);
        const its = w.blocks.flatMap(b => b.items || []);
        ok(its.filter(x => x.ex.kind === 'c' && !x.fill).every(x => x.reps === '8–12'), 'limited PRO main lifts 8–12 reps');
        ok(its.every(x => x.reps !== '5–8'), 'no heavy 5–8 sets when limited');
        ok(w.minutes >= 38 && w.minutes <= 47, 'limited PRO session length ' + w.minutes);
        if (caution) ok(!w.blocks.some(b => b.cond && /hard/.test(b.lines[0])), 'limited PRO with caution: no hard intervals');
      }
      ok(trainSeen > 100 && restSeen2 > 50, 'limited PRO days checked: ' + trainSeen + '/' + restSeen2);
    }
    // healthy PRO unchanged, free plans never carry a limit
    for (let i = 0; i < 42; i++) {
      const d = OM.addDays('2026-10-19', i);
      const w = OM.buildWorkout(d, adv, '2026-10-19', false, { phase: 'cut' });
      if (!w.rest) ok(w.limit === null && w.blocks.flatMap(b => b.items || []).filter(x => x.ex.kind === 'c' && !x.fill).every(x => x.reps === '5–8'), 'healthy PRO cut keeps 5–8 reps');
      const f = OM.buildWorkout(d, { ...adv, parq: [true] }, '2026-10-19', true, null);
      if (!f.rest) ok(!f.limit && !f.pro, 'free plan with health-screen yes: no PRO limit object');
      const f2 = OM.buildWorkout(d, { ...adv, age: 16 }, '2026-10-19', false, null);
      if (!f2.rest) ok(!f2.limit, 'free under-18 plan: no PRO limit object');
    }
    // 3-set cap and the full-sets choice (owner decision 2026-12-14)
    {
      const hp = { ...adv, parq: [true] }, preg = { ...adv, sex: 'female', pregnant: true }, kid = { ...adv, age: 16 };
      ok(OM.LIMIT_SETS === 3, 'limit cap is 3 sets');
      ok(OM.proEffortLimit(hp, true, { phase: 'cut' }).maxSets === 3 && /capped at 3 sets/.test(OM.proEffortLimit(hp, true, { phase: 'cut' }).text), 'health-screen PRO capped at 3 sets');
      ok(OM.proEffortLimit(hp, true, { phase: 'cut' }).canOverride && OM.proEffortLimit(preg, true, { phase: 'cut' }).canOverride, 'adults may choose full sets');
      const kl = OM.proEffortLimit(kid, false, { phase: 'cut', fullSets: '2026-12-14' });
      ok(!kl.canOverride && kl.maxSets === 3 && !kl.fullSets, 'under 18: no full-sets choice, even if saved');
      const fl = OM.proEffortLimit(hp, true, { phase: 'cut', fullSets: '2026-12-14' });
      ok(fl.fullSets && fl.maxSets === null && /own risk/.test(fl.text) && /8–12 reps/.test(fl.text), 'full sets: cap lifted, effort limit kept');
      ok(/not medical advice/.test(OM.fullSetsDisclaimer('health')) && /own risk/.test(OM.fullSetsDisclaimer('health')) && /chest pain/.test(OM.fullSetsDisclaimer('health')) && !/bleeding/.test(OM.fullSetsDisclaimer('health')), 'disclaimer: not advice, own risk, stop signs');
      ok(/midwife/.test(OM.fullSetsDisclaimer('pregnant')) && /bleeding/.test(OM.fullSetsDisclaimer('pregnant')) && /contractions/.test(OM.fullSetsDisclaimer('pregnant')), 'pregnancy disclaimer adds ACOG warning signs');
      let seen = 0, over3 = 0;
      for (const [prof, caution] of [[hp, true], [preg, true], [kid, false]]) for (const ph of ['cut', 'bulk', 'maintain']) for (const eq of ['gym', 'dumbbells', 'bodyweight']) for (const style of ['weights', 'mix', 'cardio']) for (let i = 0; i < 42; i++) {
        const d = OM.addDays('2026-10-19', i), pp = { ...prof, equipment: eq, style };
        const w = OM.buildWorkout(d, pp, '2026-10-19', caution, { phase: ph });
        if (w.rest) continue; seen++;
        const main = w.blocks.flatMap(b => b.items || []).filter(x => x.ex.kind === 'c');
        ok(main.every(x => x.sets <= 3), 'limited PRO: main lifts at most 3 sets');
        ok(w.minutes >= 38 && w.minutes <= 47, 'capped PRO session length ' + w.minutes);
        const wf = OM.buildWorkout(d, pp, '2026-10-19', caution, { phase: ph, fullSets: '2026-12-14' });
        const mf = wf.blocks.flatMap(b => b.items || []).filter(x => x.ex.kind === 'c');
        ok(mf.every(x => x.sets <= 5) && wf.limit && !/0–1/.test(wf.phase.rir) && mf.filter(x => !x.fill).every(x => x.reps === '8–12'), 'full sets keep the effort limit');
        if (prof === kid) ok(mf.every(x => x.sets <= 3), 'under 18 stays at 3 sets with a saved full-sets choice');
        else if (mf.some(x => x.sets > 3)) over3++;
      }
      ok(seen > 500 && over3 > 100, 'capped PRO days checked: ' + seen + ', full-set days with 4+ sets: ' + over3);
      // healthy PRO ignores fullSets and keeps its usual sets
      let four = 0;
      for (let i = 0; i < 42; i++) {
        const d = OM.addDays('2026-10-19', i), hw = OM.buildWorkout(d, adv, '2026-10-19', false, { phase: 'cut' }), hw2 = OM.buildWorkout(d, adv, '2026-10-19', false, { phase: 'cut', fullSets: '2026-12-14' });
        ok(JSON.stringify(hw.blocks) === JSON.stringify(hw2.blocks), 'healthy PRO unchanged by a saved full-sets choice');
        if (!hw.rest && hw.blocks.flatMap(b => b.items || []).some(x => x.ex.kind === 'c' && x.sets >= 4)) four++;
      }
      ok(four >= 6, 'healthy PRO still gets 4+ set main lifts: ' + four);
    }
    // calories, floors and guardrails unchanged by the limit
    const hc = OM.calcTargets({ ...adv, parq: [true] }, 0, { phase: 'cut', rate: 0.0075 });
    ok(hc.pro === 'cut' && hc.caution && hc.kcal >= 1500 && hc.tdee - hc.kcal <= hc.tdee * 0.25 + 10, 'health-screen PRO cut keeps PRO calories inside the floor and cap');
  }
  for (const eq of ['gym', 'dumbbells', 'bodyweight']) for (const ph of ['cut', 'bulk', 'maintain']) for (let i = 0; i < 42; i += 3) {
    const w = OM.buildWorkout(OM.addDays('2026-10-19', i), { ...adv, equipment: eq }, '2026-10-19', false, { phase: ph });
    if (!w.rest) ok(w.minutes >= 38 && w.minutes <= 47, `PRO session length ${w.minutes} ${eq} ${ph}`);
  }
  // PRO rest days (2026-12-04): walk + mobility, 45 min, ACSM 60 s per muscle group, injury swaps, free plans unchanged
  {
    let restSeen = 0;
    for (const ph of ['cut', 'bulk', 'maintain']) for (let i = 0; i < 14; i++) {
      const d = OM.addDays('2026-10-19', i), w = OM.buildWorkout(d, adv, '2026-10-19', false, { phase: ph });
      if (!w.rest) continue; restSeen++;
      ok(w.pro && w.title === 'PRO recovery day', 'PRO rest day is marked PRO');
      ok(w.minutes === 45 && w.blocks.reduce((a, b) => a + b.minutes, 0) === 45, 'PRO rest day adds up to 45 min');
      const st = w.blocks.find(b => /stretch/i.test(b.title));
      ok(st && st.lines.length >= 6, 'PRO rest day has a stretch routine');
      ok(st.lines.filter(l => /× 30 s/.test(l)).every(l => /2 × 30 s/.test(l)), 'every held stretch is 2 × 30 s (about 60 s a muscle, ACSM)');
      ok(/60 s/.test(w.note) && /never pain/.test(w.note), 'PRO rest note: 60 s per muscle, never pain');
      const free = OM.buildWorkout(d, adv, '2026-10-19', false, null);
      ok(free.rest && !free.pro && free.title === 'Active recovery' && free.blocks.length === 2, 'free rest day unchanged');
      const bad = OM.buildWorkout(d, adv, '2026-10-19', false, { phase: 'nonsense' });
      ok(!bad.pro && bad.title === 'Active recovery', 'unknown PRO phase: free rest day');
      const all = (w2) => w2.blocks.flatMap(b => b.lines).join(' | ');
      const sh = all(OM.buildWorkout(d, { ...adv, injuries: ['shoulders'] }, '2026-10-19', false, { phase: ph }));
      ok(!/Doorway|Child/.test(sh) && /pain-free/.test(sh), 'shoulder injury: no doorway or overhead lat stretch');
      const kn = all(OM.buildWorkout(d, { ...adv, injuries: ['knees'] }, '2026-10-19', false, { phase: ph }));
      ok(!/Half-kneeling/.test(kn) && /Standing hip-flexor/.test(kn), 'knee injury: standing hip-flexor stretch');
      const bk = all(OM.buildWorkout(d, { ...adv, injuries: ['back'] }, '2026-10-19', false, { phase: ph }));
      ok(/Lying hamstring/.test(bk) && !/hinge at the hips/.test(bk), 'back injury: lying hamstring stretch');
      const cw = OM.buildWorkout(d, adv, '2026-10-19', true, { phase: ph });
      ok(cw.caution && /doctor/.test(cw.note), 'health-screen caution: PRO rest note says keep it easy');
    }
    ok(restSeen >= 6, 'PRO rest days checked: ' + restSeen);
  }
  const vol = OM.weeklyVolume('2026-10-19', adv, '2026-10-19', false, { phase: 'bulk' });
  ok(vol.length === 8 && vol.every(v => v.sets >= 0) && vol.reduce((a, v) => a + v.sets, 0) > 40, 'weekly sets per muscle');
  const T = OM.calcTargets(adv, 0, { phase: 'cut', rate: 0.0075 }), want = -0.0075 * 85;
  ok(OM.suggestAdjust(T, { perWeek: want }, 85) === null, 'PRO check-in: on target, no change');
  ok(OM.suggestAdjust(T, { perWeek: want + 0.4 }, 85).delta === -100, 'PRO check-in: losing too slowly, -100');
  ok(OM.suggestAdjust(T, { perWeek: want - 0.4 }, 85).delta === 100, 'PRO check-in: losing too fast, +100');
}
// 10. PRO payments: dates, invoices, proof messages, signed links, status
{
  const P = OM.PRO;
  ok(P.priceUsd === 10 && P.bank.number === '90605 000606999' && P.bank.holder === 'CARGILL BROWN' && P.bank.currency === 'JMD', 'PRO price and Scotiabank details');
  ok(P.publicKey.kty === 'EC' && P.publicKey.crv === 'P-256' && P.publicKey.x.length === 43 && !P.publicKey.d, 'app holds only the public key');
  near(OM.proJmd(10, 159.65), 1596.5, 0.001, 'J$ amount at BOJ rate');
  ok(OM.addMonths('2026-01-31', 1) === '2026-02-28' && OM.addMonths('2026-12-15', 1) === '2027-01-15' && OM.addMonths('2028-01-31', 1) === '2028-02-29', 'month maths');
  ok(/^[A-HJ-NP-Z2-9]{6}$/.test(OM.newProId()), 'PRO ID format');
  ok(OM.invoiceNo('K7Q2XM', '2026-10-23', 2) === 'PRO-2610-K7Q2XM-2', 'invoice number');
  const inv = { name: 'Kim *Big* B_', no: 'PRO-2610-K7Q2XM-1', id: 'K7Q2XM', start: '2026-10-23', until: '2026-11-23' };
  const txt = OM.proProofText(inv, 'bns');
  ok(new RegExp('J\\$' + (Math.round(10 * OM.PRO.boj.rate * 100) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).replace('.', '\\.')).test(txt) && /23 Oct 2026 to 23 Nov 2026/.test(txt) && /Ref: OMPRO\.K7Q2XM\.20261023\.20261123\.PRO-2610-K7Q2XM-1\.bns/.test(txt), 'proof message: amount, dates, ref');
  const pp = OM.parseProof('blah\n' + txt + '\nthanks');
  ok(pp && pp.id === 'K7Q2XM' && pp.start === '2026-10-23' && pp.until === '2026-11-23' && pp.no === inv.no && pp.method === 'bns' && pp.name === inv.name, 'PRO Desk reads the proof message');
  ok(OM.parseProof('hello') === null, 'no ref, no parse');
  // proStatus and grace
  const f = { id: 'K7Q2XM', s: '20261023', u: '20261123' };
  ok(OM.proStatus('2026-10-30', 'K7Q2XM', [f], null).active && !OM.proStatus('2026-11-24', 'K7Q2XM', [f], null).active, 'paid period starts and ends');
  ok(OM.proStatus('2026-11-20', 'K7Q2XM', [f], null).renewSoon && !OM.proStatus('2026-11-10', 'K7Q2XM', [f], null).renewSoon, 'renewal reminder in the last 5 days');
  ok(!OM.proStatus('2026-10-30', 'OTHERX', [f], null).active, 'unlock for another phone ignored');
  const g = OM.proStatus('2026-10-25', 'K7Q2XM', [], { start: '2026-10-23' });
  ok(g.active && g.via === 'grace' && g.until === '2026-10-26', 'early access for 3 days');
  ok(!OM.proStatus('2026-10-26', 'K7Q2XM', [], { start: '2026-10-23' }).active, 'early access ends after 3 days');
  ok(!OM.graceAllowed('2026-11-10', ['2026-10-23']) && OM.graceAllowed('2026-11-23', ['2026-10-23']), 'early access once every 30 days');
  ok(OM.nextPeriod('2026-11-20', '2026-11-23').start === '2026-11-23' && OM.nextPeriod('2026-12-01', '2026-11-23').start === '2026-12-01', 'renewal continues from the end date');
  ok(!/[*_~]/.test(OM.waSafe('a*b_c~d')), 'links never contain WhatsApp formatting marks');
  ok(P.paypal === 'Cargill.brown@gmail.com', 'PayPal address set');
  ok(JSON.stringify(OM.proPayMethods()) === (P.lynk ? (P.showBank ? '["lynk","bns","pp"]' : '["lynk","pp"]') : '["bns","pp"]'), 'payment options follow the settings');
  const keep = [P.lynk, P.showBank];
  P.lynk = 'omgym'; P.showBank = false;
  ok(JSON.stringify(OM.proPayMethods()) === '["lynk","pp"]', 'with Lynk set, bank details can be switched off');
  ok(new RegExp('J\\$' + (Math.round(10 * OM.PRO.boj.rate * 100) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).replace('.', '\\.')).test(OM.proProofText(inv, 'lynk')) && /Paid by: Lynk/.test(OM.proProofText(inv, 'lynk')) && OM.parseProof(OM.proProofText(inv, 'lynk')).method === 'lynk', 'Lynk proof message');
  P.lynk = keep[0]; P.showBank = keep[1];
}
const proSig = (async () => {
  const sb = globalThis.crypto.subtle;
  const kp = await sb.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const priv = await sb.exportKey('jwk', kp.privateKey), pub = await sb.exportKey('jwk', kp.publicKey);
  const f = { id: 'K7Q2XM', s: '20261023', u: '20261123', inv: 'PRO-2610-K7Q2XM-1', n: 'Kim *Big* B_', m: 'bns', amt: '10.00', cur: 'USD', pd: '20261024' };
  const link = OM.proLink(f, await OM.proSign(f, priv));
  ok(!/[*_~]/.test(link.split('?')[1]) && link.startsWith('https://876lab.github.io/omgym/?pro=1&'), 'unlock link safe for WhatsApp');
  const g = OM.parseProLink(link.split('?')[1]);
  ok(g.n === 'Kim *Big* B_', 'name survives the link');
  ok(await OM.proVerify(g, pub), 'signed link verifies');
  for (const k of ['id', 's', 'u', 'inv', 'n', 'm', 'amt', 'pd']) ok(!(await OM.proVerify({ ...g, [k]: k === 'id' ? 'AAAAAA' : g[k] + '9' }, pub)), 'edited ' + k + ' is rejected');
  ok(!(await OM.proVerify(g)), 'test signature fails against the real key');
  ok(!(await OM.proVerify({ ...g, sig: 'abcd' }, pub)), 'short signature rejected');
  ok(OM.parseProLink('?o=x') === null, 'not a PRO link');
})();
// Goal picker (2026-11-06): the pick is checked against the goal weight; targets never change because of it
(() => {
  const gb = { ...base, weightKg: 90, goalKg: 80, age: 34, pregnant: false, parq: [false, false, false, false, false, false, false] };
  ok(['lose', 'gain', 'maintain'].every(k => OM.GOAL_PICKS[k] && OM.GOAL_PICKS[k].label && OM.GOAL_PICKS[k].hint), 'three goal picks with labels and hints');
  ok(OM.GOAL_PICKS.lose.label === 'Lose fat' && OM.GOAL_PICKS.gain.label === 'Build muscle' && OM.GOAL_PICKS.maintain.label === 'Stay the same', 'goal labels as the owner asked');
  ok(OM.goalFromWeight(gb) === 'lose' && OM.goalFromWeight({ ...gb, goalKg: 92 }) === 'gain' && OM.goalFromWeight({ ...gb, goalKg: 90.8 }) === 'maintain' && OM.goalFromWeight({ ...gb, goalKg: 89 }) === 'maintain', 'goal weight direction uses the 1 kg band');
  ok(OM.goalFromWeight({ weightKg: 90 }) === null, 'no direction without a goal weight');
  // missing pick (saved before the picker) = worked out from the goal weight
  ok(OM.goalPickOf(gb) === 'lose' && OM.goalPickOf({ ...gb, goalKg: 95 }) === 'gain' && OM.goalPickOf({ ...gb, goalKg: 90 }) === 'maintain', 'missing goalPick is worked out from goal weight');
  ok(OM.goalPickOf({ ...gb, goalPick: 'gain' }) === 'gain' && OM.goalPickOf({ ...gb, goalPick: 'bogus' }) === 'lose', 'saved pick used; unknown values ignored');
  ok(OM.goalPickOf(null) === 'maintain', 'no profile: Stay the same');
  // agreement = no message
  ok(OM.goalCheck({ ...gb, goalPick: 'lose' }) === null && OM.goalCheck({ ...gb, goalPick: 'gain', goalKg: 93 }) === null && OM.goalCheck({ ...gb, goalPick: 'maintain', goalKg: 90 }) === null, 'matching pick and goal weight: no warning');
  ok(OM.goalCheck(gb) === null, 'no pick saved: no warning');
  // mismatches
  const c1 = OM.goalCheck({ ...gb, goalPick: 'gain' });
  ok(c1 && c1.level === 'warn' && c1.key === 'gain-lower' && /Build muscle/.test(c1.text) && /10 kg lower/.test(c1.text) && /deficit/.test(c1.text), 'Build muscle with a lower goal weight warns plainly');
  const c2 = OM.goalCheck({ ...gb, goalPick: 'lose', goalKg: 95 });
  ok(c2 && c2.level === 'warn' && c2.key === 'lose-higher' && /5 kg higher/.test(c2.text), 'Lose fat with a higher goal weight warns');
  const c3 = OM.goalCheck({ ...gb, goalPick: 'lose', goalKg: 90 });
  ok(c3 && c3.key === 'lose-same' && /maintenance/.test(c3.text), 'Lose fat at the same weight warns');
  const c4 = OM.goalCheck({ ...gb, goalPick: 'gain', goalKg: 90 });
  ok(c4 && c4.level === 'info' && c4.key === 'gain-same' && /maintenance/.test(c4.text), 'Build muscle at the same weight: info about recomposition');
  const c5 = OM.goalCheck({ ...gb, goalPick: 'maintain' }), c6 = OM.goalCheck({ ...gb, goalPick: 'maintain', goalKg: 95 });
  ok(c5 && c5.key === 'same-lose' && /lower/.test(c5.text) && c6 && c6.key === 'same-gain' && /higher/.test(c6.text), 'Stay the same with a different goal weight warns');
  ok(/22\.0 lb/.test(OM.goalCheck({ ...gb, goalPick: 'gain' }, null, kg => (kg * 2.20462).toFixed(1) + ' lb').text), 'amount shown in the person\'s units');
  // guardrails decide instead: no extra message for PRO, under-18 or pregnancy
  ok(OM.goalCheck({ ...gb, goalPick: 'gain', age: 16 }, OM.calcTargets({ ...gb, age: 16 })) === null, 'under-18: no goal message (maintenance guardrail speaks)');
  ok(OM.goalCheck({ ...gb, sex: 'female', goalPick: 'gain', pregnant: true }, OM.calcTargets({ ...gb, sex: 'female', pregnant: true })) === null, 'pregnancy: no goal message');
  ok(OM.goalCheck({ ...gb, goalPick: 'gain' }, OM.calcTargets(gb, 0, { phase: 'cut', rate: 0.0075 })) === null, 'PRO phase decides: no goal message');
  // the pick never changes calories, macros, floors or the direction
  let same = true;
  for (const sex of ['male', 'female']) for (const w of [55, 70, 90, 130]) for (const g of [w - 15, w - 1, w, w + 0.5, w + 4]) for (const pick of [undefined, 'lose', 'gain', 'maintain']) for (const age of [16, 30, 60]) {
    const p0 = { ...gb, sex, weightKg: w, goalKg: g, age }, a = OM.calcTargets(p0), b = OM.calcTargets({ ...p0, goalPick: pick });
    if (a.kcal !== b.kcal || a.protein !== b.protein || a.goalType !== b.goalType || a.fat !== b.fat || b.kcal < (sex === 'male' ? 1500 : 1200)) same = false;
  }
  ok(same, 'goal pick never changes targets; safety floors hold');
})();
// Goal picker, next step (2026-11-13, owner OK): one-tap fixes, and a slow gain for trained lifters who pick Build muscle at the same weight
(() => {
  const gb = { ...base, weightKg: 90, goalKg: 90, age: 34, pregnant: false, parq: [false, false, false, false, false, false, false] };
  // slow gain: intermediate and advanced only, goal within 1 kg, Build muscle picked
  for (const ex of ['intermediate', 'advanced']) for (const g of [89.2, 90, 90.9]) for (const sex of ['male', 'female']) {
    const p0 = { ...gb, sex, experience: ex, goalKg: g }, A = OM.calcTargets(p0), B = OM.calcTargets({ ...p0, goalPick: 'gain' });
    const want = Math.max(150, Math.min(450, 90 * { intermediate: 0.0025, advanced: 0.0015 }[ex] * 7700 / 7));
    ok(A.goalType === 'maintain' && !A.slowGain, 'no pick: maintenance as before (' + ex + ')');
    ok(B.goalType === 'gain' && B.slowGain === true && B.weeksToGoal === null, 'Build muscle at the same weight, ' + ex + ': slow gain with no goal date');
    near(B.kcal - B.tdee, want, 6, 'slow gain surplus uses the gain rate for ' + ex);
    ok(B.kcal - B.tdee >= 145 && B.kcal - B.tdee <= 455 && B.plannedWeeklyKg > 0 && B.plannedWeeklyKg <= 0.0026 * 90, 'slow gain stays small (' + ex + ')');
    ok(B.ppk === 1.8, 'slow gain uses the gain protein target');
  }
  ok(OM.calcTargets({ ...gb, experience: 'intermediate', goalPick: 'gain' }).kcal - OM.calcTargets({ ...gb, experience: 'intermediate' }).tdee <= 0.15 * OM.calcTargets(gb).tdee, 'slow gain under 15% above maintenance');
  // who does NOT get it
  const same = (a, b) => a.kcal === b.kcal && a.goalType === b.goalType && a.protein === b.protein;
  ok(same(OM.calcTargets({ ...gb, goalPick: 'gain' }), OM.calcTargets(gb)) && !OM.calcTargets({ ...gb, goalPick: 'gain' }).slowGain, 'beginners stay at maintenance (recomposition)');
  for (const pick of ['lose', 'maintain', undefined]) ok(same(OM.calcTargets({ ...gb, experience: 'advanced', goalPick: pick }), OM.calcTargets({ ...gb, experience: 'advanced' })), 'pick ' + pick + ': no slow gain');
  ok(OM.calcTargets({ ...gb, experience: 'advanced', goalPick: 'gain', age: 16 }).goalType === 'maintain', 'under-18 stays at maintenance');
  ok(OM.calcTargets({ ...gb, sex: 'female', experience: 'advanced', goalPick: 'gain', pregnant: true }).goalType === 'maintain', 'pregnancy stays at maintenance');
  ok(same(OM.calcTargets({ ...gb, experience: 'advanced', goalPick: 'gain' }, 0, { phase: 'maintain', rate: 0 }), OM.calcTargets({ ...gb, experience: 'advanced' }, 0, { phase: 'maintain', rate: 0 })), 'PRO phase decides, not the pick');
  ok(same(OM.calcTargets({ ...gb, experience: 'advanced', goalPick: 'gain', goalKg: 80 }), OM.calcTargets({ ...gb, experience: 'advanced', goalKg: 80 })), 'goal weight lower: still a cut (warning shown)');
  ok(same(OM.calcTargets({ ...gb, experience: 'advanced', goalPick: 'gain', goalKg: 95 }), OM.calcTargets({ ...gb, experience: 'advanced', goalKg: 95 })), 'goal weight higher: the usual gain');
  // floors still hold everywhere with a pick
  let floors = true;
  for (const sex of ['male', 'female']) for (const w of [45, 60, 90, 140]) for (const ex of ['beginner', 'intermediate', 'advanced']) for (const pick of ['lose', 'gain', 'maintain']) for (const d of [-20, -1, 0, 1, 5]) {
    const T2 = OM.calcTargets({ ...gb, sex, weightKg: w, goalKg: w + d, experience: ex, goalPick: pick, age: 70, activity: 'desk', days: [] });
    if (T2.kcal < (sex === 'male' ? 1500 : 1200) || (T2.goalType === 'lose' && T2.tdee - T2.kcal > Math.min(1000, T2.tdee * 0.25) + 5 && !T2.floorApplied)) floors = false;
  }
  ok(floors, 'floors and deficit caps hold with every goal pick');
  // goal message for trained lifters
  const s1 = OM.goalCheck({ ...gb, experience: 'intermediate', goalPick: 'gain' });
  ok(s1 && s1.level === 'info' && s1.key === 'gain-slow' && /small calorie surplus/.test(s1.text), 'trained lifter: slow-gain note');
  ok(OM.goalCheck({ ...gb, goalPick: 'gain' }).key === 'gain-same', 'beginner: recomposition note');
  // one-tap fixes: every mismatch offers at least one, and applying any fix leaves no warning
  const cases = [{ goalPick: 'gain', goalKg: 80 }, { goalPick: 'lose', goalKg: 95 }, { goalPick: 'lose', goalKg: 90 }, { goalPick: 'maintain', goalKg: 80 }, { goalPick: 'maintain', goalKg: 95 }, { goalPick: 'gain', goalKg: 90 }];
  for (const ex of ['beginner', 'advanced']) for (const c of cases) {
    const p0 = { ...gb, experience: ex, ...c }, chk = OM.goalCheck(p0);
    ok(chk && Array.isArray(chk.fixes) && chk.fixes.length >= 1 && chk.fixes.every(f => f.label && (f.goalPick || f.goalKg)), 'fixes offered for ' + JSON.stringify(c));
    for (const f of chk.fixes) {
      const after = OM.goalCheck({ ...p0, ...(f.goalPick ? { goalPick: f.goalPick } : {}), ...(f.goalKg ? { goalKg: f.goalKg } : {}) });
      ok(!after || after.level === 'info', 'fix "' + f.label + '" clears the warning for ' + JSON.stringify(c));
      if (f.goalKg) ok(f.goalKg >= 35 && f.goalKg <= 300 && Math.round(f.goalKg * 10) / 10 === f.goalKg, 'fix goal weight valid');
    }
  }
  const fx = OM.goalCheck({ ...gb, goalPick: 'gain', goalKg: 80 }).fixes;
  ok(fx[0].goalKg === 92 && /92 kg/.test(fx[0].label) && fx[1].goalPick === 'lose', 'Build muscle with a lower goal: set goal +2 kg or switch to Lose fat');
  ok(OM.goalCheck({ ...gb, goalPick: 'maintain', goalKg: 80 }).fixes[0].goalKg === 90, 'Stay the same: use my current weight');
  ok(/198\.4 lb/.test(OM.goalCheck({ ...gb, goalPick: 'maintain', goalKg: 80 }, null, kg => (kg * 2.20462).toFixed(1) + ' lb').fixes[0].label), 'fix label in the person\'s units');
})();
// Food pictures (2026-11-13 night): every dish and every builder base has one of our own drawn pictures
(function () {
  const types = Object.keys(OM.DISH_PICS);
  for (const t of ['bowl', 'wrap', 'plate', 'porridge', 'sandwich', 'stew', 'pasta', 'salad']) ok(types.includes(t), 'dish picture type ' + t);
  for (const m of OM.MEALS) ok(types.includes(OM.DISH_PIC[m.id]), 'meal ' + m.id + ' has a dish picture');
  for (const b of OM.BUILD.bases) ok(types.includes(OM.BASE_PIC[b.id]) && OM.dishPic({ def: { base: b.id } }) === OM.BASE_PIC[b.id], 'builder base ' + b.id + ' has a dish picture');
  ok(OM.dishPic({ def: { base: 'wrap' } }) === 'wrap' && OM.dishPic('pasta') === 'pasta' && OM.dishPic({ tpl: { id: 'b_oats' } }) === 'porridge' && OM.dishPic(null) === 'plate' && OM.dishPic({ tpl: { id: 'nope' } }) === 'plate', 'dishPic picks by template, base or falls back to plate');
  ok(OM.dishPic({ tpl: { id: 'm_curry' } }) === 'stew' && OM.dishPic({ tpl: { id: 'm_beefpasta' } }) === 'pasta' && OM.dishPic({ tpl: { id: 'm_tunasalad' } }) === 'salad' && OM.dishPic({ tpl: { id: 's_shake' } }) === 'shake', 'pictures match the dish');
  // planned meals across regions and diets all get a known picture
  let n = 0;
  for (const region of ['JM', 'US']) for (const diet of ['none', 'vegetarian', 'vegan', 'pescatarian']) {
    const p0 = { ...base, region, diet }, T0 = OM.calcTargets(p0), pt0 = OM.priceTable(p0, {});
    for (let i = 0; i < 7; i++) { const plan = OM.planDay(OM.addDays('2026-11-16', i), p0, T0, pt0, {}); for (const m of plan.meals) if (!m.empty) { n++; ok(types.includes(OM.dishPic(m)), 'planned meal picture ' + m.tpl.id); } }
  }
  ok(n > 100, 'checked pictures for ' + n + ' planned meals');
})();
// More dishes and cuisines (2026-11-20 night): Chinese-Jamaican, Indian-Caribbean, Mexican-style, breakfasts and snacks
(function () {
  const NEW = ['m_sweetsour', 'm_peppersteak', 'm_chowmein', 'm_curryroti', 'm_channaroti', 'm_burritobowl', 'm_fajita', 'b_omelette', 'b_eggwrap', 'b_tofuscramble', 's_peanutpunch', 's_eggsandwich', 's_roastchickpeas'];
  const byId = Object.fromEntries(OM.MEALS.map(m => [m.id, m]));
  ok(new Set(OM.MEALS.map(m => m.id)).size === OM.MEALS.length, 'dish ids are unique');
  for (const id of NEW) {
    const m = byId[id]; ok(!!m, 'new dish ' + id + ' exists');
    if (!m) continue;
    ok(m.how && m.how.length > 60, id + ' has a how-to');
    ok([...m.pr, ...m.cb, ...m.fx.map(f => f[0]), ...m.fx.filter(f => f[3]).map(f => f[3])].every(i => OM.ING[i] && OM.PRICES.JM.items[i] && OM.PRICES.US.items[i]), id + ' uses only priced foods (JM and US)');
  }
  ok(OM.MEALS.filter(m => m.slot === 'b').length >= 17 && OM.MEALS.filter(m => m.slot === 's').length >= 14 && OM.MEALS.filter(m => m.slot === 'ld').length >= 33, 'more breakfasts, snacks and main dishes');
  // who sees them, and the names match the food
  const seen = {}, seenUS = new Set();
  for (const region of ['JM', 'US']) for (const diet of ['none', 'vegetarian', 'vegan']) for (const budget of [1, 2, 3]) {
    const p = { ...base, region, diet, budget }, T0 = OM.calcTargets(p), pt0 = OM.priceTable(p, {});
    for (let i = 0; i < 60; i++) for (const m of OM.planDay(OM.addDays('2026-11-16', i), p, T0, pt0, {}).meals) {
      if (m.empty || !NEW.includes(m.tpl.id)) continue;
      seen[m.tpl.id] = (seen[m.tpl.id] || 0) + 1; if (region === 'US') seenUS.add(m.tpl.id);
      ok(!/[{}]/.test(m.name), 'name filled in: ' + m.name);
      ok(Math.abs(m.tot.k / m.kT - 1) < 0.15, m.tpl.id + ' sized to the meal (' + Math.round(m.tot.k) + ' of ' + Math.round(m.kT) + ' kcal)');
      if (m.tpl.id === 'm_channaroti') ok(m.protId === 'soya' ? /soya/.test(m.name) : /potato/.test(m.name), 'channa name matches the protein');
      if (m.tpl.id === 'm_chowmein') ok(m.protId === 'egg' ? /^Egg/.test(m.name) : /^Chicken/.test(m.name), 'chow mein name matches the protein');
      if (m.tpl.id === 'b_omelette' || m.tpl.id === 'b_tofuscramble') ok(/callaloo|spinach/i.test(m.name), 'greens named: ' + m.name);
    }
  }
  for (const id of NEW) ok(seen[id] > 0, 'new dish ' + id + ' turns up in plans');
  for (const id of ['m_sweetsour', 'm_peppersteak', 'm_curryroti', 'm_channaroti', 's_peanutpunch']) ok(!seenUS.has(id), id + ' stays on Jamaican-style plans');
  for (const id of ['m_chowmein', 'm_burritobowl', 'b_omelette', 's_eggsandwich']) ok(seenUS.has(id), id + ' also on US plans');
  // allergies and diets: roti, chow mein and wraps never for gluten-free; peanut punch never with a peanut or dairy allergy
  const ids = (p, n) => { const s2 = new Set(), T0 = OM.calcTargets(p), pt0 = OM.priceTable(p, {}); for (let i = 0; i < n; i++) OM.planDay(OM.addDays('2026-11-16', i), p, T0, pt0, {}).meals.forEach(m => { if (!m.empty) s2.add(m.tpl.id); }); return s2; };
  for (const region of ['JM', 'US']) {
    const gf = ids({ ...base, region, allergies: ['gluten'] }, 60); ok(!['m_curryroti', 'm_channaroti', 'm_chowmein', 'm_fajita', 'b_eggwrap', 's_eggsandwich'].some(i => gf.has(i)), 'no roti, noodles, wraps or bread dishes when gluten-free (' + region + ')');
    for (const al of ['peanut', 'dairy']) ok(!ids({ ...base, region, allergies: [al] }, 60).has('s_peanutpunch'), 'no peanut punch with ' + al + ' allergy (' + region + ')');
    const egg = ids({ ...base, region, allergies: ['egg'] }, 60); ok(!['b_omelette', 'b_eggwrap', 's_eggsandwich'].some(i => egg.has(i)), 'no egg dishes with an egg allergy (' + region + ')');
    const vg = ids({ ...base, region, diet: 'vegan' }, 60); ok(!['m_sweetsour', 'm_chowmein', 'm_burritobowl', 'b_omelette', 's_peanutpunch', 's_eggsandwich'].some(i => vg.has(i)), 'vegan plans get no meat, egg or milk dishes (' + region + ')');
    const soy = ids({ ...base, region, diet: 'vegan', allergies: ['soy'] }, 60); ok(!soy.has('b_tofuscramble'), 'no tofu scramble with a soy allergy (' + region + ')');
  }
  ok(ids({ ...base, region: 'JM', diet: 'vegan' }, 60).has('m_channaroti') && ids({ ...base, region: 'JM', diet: 'vegan', allergies: ['soy'] }, 90).has('m_channaroti'), 'curry channa for vegans, with chickpeas only when soy is out');
})();
// Next weight from the last logged weight (2026-11-27): ACSM 2009 2–10% rule, reps first when the step is too big, deload 80% (PRO 75%)
(() => {
  const ex = id => OM.EX.find(e => e.id === id);
  ok(OM.parseLoad('40 kg').w === 40 && OM.parseLoad('40 kg').u === 'kg', 'parse 40 kg');
  ok(OM.parseLoad('90lbs').u === 'lb' && OM.parseLoad('90').u === 'kg' && OM.parseLoad('90', 'lb').u === 'lb', 'parse units and default unit');
  ok(OM.parseLoad('22,5').w === 22.5, 'parse comma decimals');
  ok(OM.parseLoad('red band') === null && OM.parseLoad('') === null && OM.parseLoad('0') === null, 'no number, no suggestion');
  ok(OM.topReps('8–12') === 12 && OM.topReps('10-15') === 15 && OM.topReps('30–40 s') === 40, 'top of rep range');
  const base0 = { last: { v: '60 kg', d: '2026-11-20' }, prev: null, unit: 'kg', deload: false, lastDeload: false, setsDone: 3, setsPlanned: 3, reps: '8–12', pro: false };
  let r = OM.nextLoad({ ...base0, ex: ex('bench') });
  ok(r.kind === 'up' && r.w === 62.5 && /62\.5 kg/.test(r.text) && /12 reps/.test(r.text) && /stay at 60 kg/.test(r.text), 'bench 60 kg → try 62.5 kg: ' + r.text);
  r = OM.nextLoad({ ...base0, ex: ex('bbsquat'), last: { v: '100 kg' } });
  ok(r.kind === 'up' && r.w === 105, 'squat 100 kg → 105 kg (5% lower body): ' + r.w);
  r = OM.nextLoad({ ...base0, ex: ex('bbsquat'), last: { v: '135 lb' }, unit: 'kg' });
  ok(r.u === 'lb' && r.w === 140, 'pounds keep pounds, 5 lb steps: ' + r.w);
  r = OM.nextLoad({ ...base0, ex: ex('dbcurl'), last: { v: '10 kg' } });
  ok(r.kind === 'reps' && r.w === 10 && /12\.5 kg/.test(r.text), 'light dumbbell: add reps first (step over 10%): ' + r.text);
  r = OM.nextLoad({ ...base0, ex: ex('bench'), setsDone: 2 });
  ok(r.kind === 'same' && r.w === 60 && /all 3 sets/.test(r.text), 'missed sets → stay');
  r = OM.nextLoad({ ...base0, ex: ex('bench'), setsDone: null, setsPlanned: null });
  ok(r.kind === 'up', 'unknown sets → conditional increase');
  r = OM.nextLoad({ ...base0, ex: ex('bench'), deload: true });
  ok(r.kind === 'deload' && r.w === 47.5 && /80%/.test(r.text), 'deload 80% of 60 → 47.5: ' + r.w);
  r = OM.nextLoad({ ...base0, ex: ex('bench'), deload: true, pro: true });
  ok(r.kind === 'deload' && r.w === 45 && /75%/.test(r.text), 'PRO deload 75% of 60 → 45');
  r = OM.nextLoad({ ...base0, ex: ex('lateral'), last: { v: '2.5 kg' }, deload: true });
  ok(r.kind === 'deload' && r.w === 2.5 && /fewer sets/.test(r.text), 'tiny weight in deload keeps the weight');
  r = OM.nextLoad({ ...base0, ex: ex('bench'), last: { v: '47.5 kg' }, prev: { v: '60 kg' }, lastDeload: true });
  ok(r.kind === 'back' && r.w === 60, 'after deload → back to the usual weight');
  r = OM.nextLoad({ ...base0, ex: ex('bench'), last: { v: '47.5 kg' }, prev: null, lastDeload: true });
  ok(r.kind === 'same' && /before it/.test(r.text), 'after deload with no earlier weight → plain advice');
  ok(OM.nextLoad({ ...base0, ex: ex('plank') }) === null && OM.nextLoad({ ...base0, ex: ex('farmer') }) === null, 'no suggestion for core holds or carries');
  ok(OM.nextLoad({ ...base0, ex: ex('bench'), last: { v: 'heavy' } }) === null, 'no suggestion for text loads');
  // every increase is a real step and within the ACSM 2–10% range; every compound and isolation lift, kg and lb
  let n = 0;
  for (const e of OM.EX.filter(e => e.kind === 'c' || e.kind === 'a')) for (const u of ['kg', 'lb']) for (let w = u === 'lb' ? 5 : 2.5; w <= 300; w += u === 'lb' ? 5 : 2.5) {
    const q = OM.nextLoad({ ...base0, ex: e, last: { v: w + ' ' + u } }); n++;
    const step = u === 'lb' ? 5 : 2.5;
    if (q.kind === 'up') { ok(q.w > w && (q.w - w) / w <= 0.10 + 1e-9 && (q.w - w) / w >= 0.02 - 1e-9, `${e.id} ${w}${u} up within 2–10% (${q.w})`); ok(Math.abs(q.w / step - Math.round(q.w / step)) < 1e-9, 'increase lands on a plate step'); }
    else ok(q.kind === 'reps' && q.w === w, `${e.id} ${w}${u}: reps first`);
    const dq = OM.nextLoad({ ...base0, ex: e, last: { v: w + ' ' + u }, deload: true });
    ok(dq.kind === 'deload' && dq.w <= w, 'deload never heavier');
  }
  ok(n > 3000, 'next-weight sweep ran: ' + n);
})();
// PRO lagging-muscle focus (2026-12-18): focus lift first, one more set than the other main lifts when it fits,
// session length, caps and the effort limit unchanged; no focus = identical plan
(function () {
  const MS = Object.keys(OM.FOCUS_PATTERNS);
  ok(MS.length === 8 && MS.join() === 'Chest,Back,Shoulders,Quads,Hamstrings,Glutes,Biceps,Triceps', 'eight focus muscles');
  ok(OM.proFocus({ phase: 'cut', focus: 'Chest' }) === 'Chest' && OM.proFocus({ phase: 'cut' }) === null && OM.proFocus({ phase: 'cut', focus: 'toString' }) === null && OM.proFocus({ phase: 'cut', focus: 'Calves' }) === null && OM.proFocus(null) === null, 'proFocus accepts only known muscles');
  const fb = { sex: 'male', age: 30, heightCm: 180, weightKg: 80, goalKg: 72, activity: 'desk', experience: 'advanced', pace: 'standard', injuries: [], parq: [] };
  const mon = '2027-01-04';
  let n = 0, gained = 0, tried = 0, firstOk = 0, firstN = 0, moreOk = 0, moreN = 0;
  for (const days of [[1, 3, 5], [1, 2, 4, 5], [1, 2, 3, 4, 5], [1, 2, 3, 4, 5, 6]]) for (const style of ['mix', 'weights', 'cardio']) for (const equipment of ['gym', 'dumbbells', 'bodyweight']) for (const phase of ['cut', 'bulk', 'maintain']) {
    const p = { ...fb, days, style, equipment };
    for (let i = 0; i < 42; i++) {
      const d = OM.addDays(mon, i);
      const w0 = JSON.stringify(OM.buildWorkout(d, p, mon, false, { phase }));
      ok(JSON.stringify(OM.buildWorkout(d, p, mon, false, { phase, focus: 'Calves' })) === w0, 'unknown focus muscle changes nothing');
      for (const m of MS) {
        const w = OM.buildWorkout(d, p, mon, false, { phase, focus: m }); n++;
        if (w.rest) continue;
        ok(w.minutes >= 40 && w.minutes <= 46, `focus ${m} ${days.length}d ${style} ${equipment}: ${w.minutes} min`);
        const its = w.blocks.flatMap(b => b.items || []);
        its.forEach(it => ok(it.sets <= 5 && it.sets >= 1, 'sets 1–5 with focus'));
        const fi = its.filter(it => it.focus);
        const plain = OM.buildWorkout(d, p, mon, false, { phase });
        const cnt = (list) => list.reduce((a, it) => a + (it.ex.patterns.some(pt => (OM.FOCUS_PATTERNS[m].includes(pt) || (m === 'Glutes' && ['hinge', 'lunge', 'glute'].includes(pt)) || (m === 'Quads' && ['squat', 'lunge'].includes(pt)) || (m === 'Back' && /^pull_/.test(pt)) || (m === 'Chest' && pt === 'push_h') || (m === 'Shoulders' && pt === 'push_v'))) ? it.sets : 0), 0);
        ok(cnt(its) >= cnt(plain.blocks.flatMap(b => b.items || [])) || m === 'Hamstrings' || m === 'Biceps' || m === 'Triceps', `focus never lowers ${m} sets in a session`);
        ok(!!w.focus === fi.length > 0 && (!w.focus || w.focus === m), 'workout focus flag matches tagged items');
        const main = its.filter(it => it.ex.kind === 'c' && !it.fill);
        const ff = main.find(it => it.focus);
        if (ff && m !== 'Biceps' && m !== 'Triceps') {
          firstN++; if (main[0] === ff && its[0] === ff) firstOk++;
          ok(ff.ex.patterns.some(pt => OM.FOCUS_PATTERNS[m].includes(pt)), 'focus lift trains the focus muscle');
          if (!w.phase.deload) { const others = main.filter(it => it !== ff && !(it.pair && it.pair === ff.pair)); if (others.length) { moreN++; if (ff.sets >= Math.max(...others.map(it => it.sets))) moreOk++; } }
          else ok(ff.sets <= 3, 'deload: no extra focus sets');
        }
        if (m === 'Biceps' || m === 'Triceps') {
          const arms = its.filter(it => it.arm);
          if (arms.length) ok(arms[0].ex.patterns[0] === (m === 'Biceps' ? 'bi' : 'tri'), `${m} focus: that arm exercise comes first in the arm work`);
          ok(its.findIndex(it => it.arm) < 0 || its.findIndex(it => it.arm) > its.findIndex(it => it.ex.kind === 'c'), 'arm focus keeps compounds first');
        }
      }
    }
    if (phase === 'cut') {
      const v0 = OM.weeklyVolume(mon, p, mon, false, { phase });
      for (const m of MS) {
        const v1 = OM.weeklyVolume(mon, p, mon, false, { phase, focus: m });
        const a = v0.find(x => x.muscle === m).sets, b = v1.find(x => x.muscle === m).sets;
        ok(b >= a, `focus never lowers that muscle's weekly sets (${m} ${days.length}d ${style} ${equipment}: ${a}→${b})`);
        if (a > 0 && a < 20) { tried++; if (b > a) gained++; }
      }
    }
  }
  ok(firstN > 500 && firstOk === firstN, `focus lift is first in the session (${firstOk}/${firstN})`);
  ok(tried > 50 && gained / tried >= 0.6, `focus adds weekly sets in most plans (${gained}/${tried})`);
  ok(moreN > 500 && moreOk / moreN >= 0.8, `focus lift has the most sets in most sessions (${moreOk}/${moreN})`);
  console.log(`Focus: weekly sets up in ${gained}/${tried} plans; focus lift has the most sets in ${moreOk}/${moreN} sessions`);
  // effort limit and cap still apply with a focus muscle
  for (const lp of [{ ...fb, days: [1, 2, 4, 5], style: 'weights', equipment: 'gym', parq: [true] }, { ...fb, age: 16, days: [1, 3, 5], style: 'mix', equipment: 'dumbbells' }, { ...fb, sex: 'female', pregnant: true, days: [1, 2, 3, 4, 5, 6], style: 'weights', equipment: 'gym' }]) {
    for (let i = 0; i < 42; i++) for (const m of MS) {
      const w = OM.buildWorkout(OM.addDays(mon, i), lp, mon, !!(lp.parq || []).some(Boolean), { phase: 'cut', focus: m });
      if (w.rest) continue;
      ok(w.limit && w.limit.maxSets === 3, 'limit stays with focus');
      w.blocks.flatMap(b => b.items || []).forEach(it => { if (it.ex.kind === 'c') ok(it.sets <= 3, `limited + focus ${m}: main lifts ≤ 3 sets (${it.ex.id} ${it.sets})`); ok(!/0–1/.test(it.rir), 'limited + focus: never 0–1 RIR'); });
      ok(w.minutes >= 38 && w.minutes <= 47, 'limited + focus session length');
    }
  }
  // free plans ignore a focus field
  const free = { ...fb, days: [1, 3, 5], style: 'mix', equipment: 'gym' };
  ok(JSON.stringify(OM.buildWorkout('2027-01-04', free, mon, false, null)) === JSON.stringify(OM.buildWorkout('2027-01-04', free, mon, false, { focus: 'Chest' })), 'no PRO phase: focus ignored');
  ok(n > 30000, 'focus sweep ran: ' + n);
})();
// PRO supersets (2026-12-18): main lifts paired push+pull, upper+lower or knee+hip; never two back-loading lifts;
// same sets in a pair; off when effort is limited, for cardio style, conditioning days and free plans
(function () {
  const fb = { sex: 'male', age: 30, heightCm: 180, weightKg: 80, goalKg: 72, activity: 'desk', experience: 'advanced', pace: 'standard', injuries: [], parq: [] };
  const mon = '2027-01-04';
  const grp = e => e.patterns.some(pt => /^push_/.test(pt)) ? 'push' : e.patterns.some(pt => /^pull_/.test(pt)) ? 'pull' : 'lower';
  const side = e => e.patterns.some(pt => pt === 'squat' || pt === 'lunge') ? 'knee' : 'hip';
  let days0 = 0, withPair = 0, pairs = 0;
  for (const days of [[1, 3, 5], [1, 2, 4, 5], [1, 2, 3, 4, 5], [1, 2, 3, 4, 5, 6], [1, 2, 3, 4, 5, 6, 7]]) for (const style of ['mix', 'weights', 'cardio']) for (const equipment of ['gym', 'dumbbells', 'bodyweight']) for (const injuries of [[], ['back'], ['knees', 'shoulders']]) {
    const p = { ...fb, days, style, equipment, injuries };
    for (let i = 0; i < 42; i++) {
      const d = OM.addDays(mon, i);
      for (const pro of [{ phase: 'cut' }, { phase: 'bulk', focus: 'Back' }]) {
        const w = OM.buildWorkout(d, p, mon, false, pro);
        if (w.rest) continue;
        const its = w.blocks.flatMap(b => b.items || []);
        const comp = its.filter(it => it.superset && !it.arm);
        if (style === 'cardio' || w.key === 'COND') { ok(comp.length === 0, 'no compound supersets on cardio style or conditioning days'); continue; }
        if (w.key !== 'PUSH' && w.key !== 'PULL') { days0++; if (comp.length) withPair++; } // Push/Pull days train one group: no same-muscle pairs
        ok(w.minutes >= 40 && w.minutes <= 46, `supersets: ${w.minutes} min`);
        const ids = {}; comp.forEach(it => { (ids[it.pair] = ids[it.pair] || []).push(it); });
        Object.values(ids).forEach(pr => {
          pairs++;
          ok(pr.length === 2, 'a superset is two lifts');
          const [a, b] = pr;
          ok(its.indexOf(b) === its.indexOf(a) + 1, 'paired lifts sit next to each other');
          ok(a.ex.kind === 'c' && b.ex.kind === 'c', 'supersets pair main lifts');
          ok(a.sets === b.sets, `paired lifts keep the same sets (${a.ex.id} ${a.sets}, ${b.ex.id} ${b.sets})`);
          ok(a.rest === 0 && b.rest >= 60 && b.rest <= 90, 'straight to the second lift, then rest 60–90 s');
          const ga = grp(a.ex), gb = grp(b.ex);
          ok(ga !== gb || (ga === 'lower' && side(a.ex) !== side(b.ex)), `pair works different muscles (${a.ex.id}+${b.ex.id})`);
          ok(!(a.ex.avoid.includes('b') && b.ex.avoid.includes('b')), `never two back-loading lifts in a pair (${a.ex.id}+${b.ex.id})`);
          ok(!(injuries.includes('back') && (a.ex.avoid.includes('b') || b.ex.avoid.includes('b'))), 'injury swaps still apply');
        });
        ok(its.filter(it => it.ex.kind === 'c').every(it => it.sets <= 5), 'main lifts ≤ 5 sets with supersets');
      }
    }
  }
  ok(days0 > 1000 && withPair / days0 > 0.9 && pairs > days0, `most PRO lifting days use supersets (${withPair}/${days0}, ${pairs} pairs)`);
  // never for limited PRO plans or free plans
  for (const lp of [{ ...fb, days: [1, 2, 4, 5], style: 'weights', equipment: 'gym', parq: [true] }, { ...fb, age: 16, days: [1, 3, 5], style: 'mix', equipment: 'gym' }, { ...fb, sex: 'female', pregnant: true, days: [1, 2, 3, 4, 5, 6], style: 'mix', equipment: 'dumbbells' }]) {
    for (let i = 0; i < 42; i++) {
      const w = OM.buildWorkout(OM.addDays(mon, i), lp, mon, !!(lp.parq || []).some(Boolean), { phase: 'cut', fullSets: '2026-12-14' });
      if (!w.rest) ok(!w.blocks.flatMap(b => b.items || []).some(it => it.superset && !it.arm), 'no compound supersets when PRO effort is limited');
    }
  }
  for (const exp of ['beginner', 'intermediate', 'advanced']) for (let i = 0; i < 42; i++) {
    const w = OM.buildWorkout(OM.addDays(mon, i), { ...fb, experience: exp, days: [1, 2, 4, 5], style: 'mix', equipment: 'gym' }, mon, false, null);
    if (!w.rest) ok(!w.blocks.flatMap(b => b.items || []).some(it => it.superset && !it.arm), 'free plans: no compound supersets');
  }
  // mixed-style PRO volume rose with supersets (before: 3 days Chest 4, Back 6, Quads 6, Hamstrings 6; 4 days Chest 4, Hamstrings 6)
  const vol = (days, eq) => Object.fromEntries(OM.weeklyVolume(mon, { ...fb, days, style: 'mix', equipment: eq }, mon, false, { phase: 'cut' }).map(v => [v.muscle, v.sets]));
  const v3 = vol([1, 3, 5], 'gym'), v4 = vol([1, 2, 4, 5], 'gym'), v6 = vol([1, 2, 3, 4, 5, 6], 'gym');
  ok(v3.Chest >= 6 && v3.Back >= 9 && v3.Quads >= 9 && v3.Hamstrings >= 9, '3-day mixed PRO: more weekly sets ' + JSON.stringify(v3));
  ok(v4.Chest >= 5 && v4.Hamstrings >= 8 && v4.Quads >= 10, '4-day mixed PRO: more weekly sets ' + JSON.stringify(v4));
  ok(v6.Quads >= 10 && v6.Hamstrings >= 8, '6-day mixed PRO: more weekly sets ' + JSON.stringify(v6));
  console.log('PRO mixed-style weekly sets, 3 days: ' + JSON.stringify(v3) + '  4 days: ' + JSON.stringify(v4));
  // arm focus on full-body plans: the focus arm exercise takes the core/carry slot except on the week's first day
  for (const m of ['Biceps', 'Triceps']) for (const eq of ['gym', 'dumbbells', 'bodyweight']) {
    const p = { ...fb, days: [1, 3, 5], style: 'mix', equipment: eq };
    for (let i = 0; i < 42; i++) {
      const w = OM.buildWorkout(OM.addDays(mon, i), p, mon, false, { phase: 'cut', focus: m });
      if (w.rest) continue;
      const its = w.blocks.flatMap(b => b.items || []);
      const arm = its.filter(it => it.arm), wd = OM.weekday(OM.addDays(mon, i));
      if (wd === 1) ok(its.some(it => it.ex.kind === 't' || it.ex.kind === 'm'), 'first training day of the week keeps its core or carry');
      else if (!w.phase.deload || arm.length) { ok(arm.length >= 1 && arm[0].ex.patterns[0] === (m === 'Biceps' ? 'bi' : 'tri'), `${m} focus on a full-body day: that arm exercise is in (${eq} ${wd})`); }
      ok(w.minutes >= 40 && w.minutes <= 46, 'arm focus full-body length');
    }
    const a = Object.fromEntries(OM.weeklyVolume(mon, p, mon, false, { phase: 'cut' }).map(v => [v.muscle, v.sets]));
    const b = Object.fromEntries(OM.weeklyVolume(mon, p, mon, false, { phase: 'cut', focus: m }).map(v => [v.muscle, v.sets]));
    ok(b[m] > a[m], `3-day full-body ${m} focus adds weekly ${m} sets (${a[m]} → ${b[m]}, ${eq})`);
  }
})();
// PRO top set + back-off sets (2026-12-25): the first main lift on healthy PRO lifting days; same sets and time;
// off in deloads, cardio style, conditioning days, limited plans and free plans
(function () {
  const fb = { sex: 'male', age: 30, heightCm: 180, weightKg: 80, goalKg: 72, activity: 'desk', experience: 'advanced', pace: 'standard', injuries: [], parq: [] };
  const mon = '2027-01-04';
  const tc = OM.topSetPlan({ phase: 'cut' }, { name: 'Push', rir: '0–1' }), tb = OM.topSetPlan({ phase: 'bulk' }, { name: 'Build', rir: '2' }), tm = OM.topSetPlan({ phase: 'maintain' }, { name: 'Push', rir: '0–1' });
  ok(tc.reps === '5–6' && tc.backReps === '7–8' && tc.rir === '0–1' && tc.backRir === '1–2' && tc.backPct === 90, 'cut top set 5–6, back-off 7–8 at 90%');
  ok(tb.reps === '6–8' && tb.backReps === '8–10' && tb.rir === '2' && tb.backRir === '2', 'bulk top set 6–8, back-off 8–10');
  ok(tm.reps === '6–8' && tm.backReps === '8–10', 'maintain top set 6–8');
  ok(OM.BACKOFF_PCT === 90, 'back-off about 10% lighter');
  let lift = 0, withTop = 0, focusTop = 0;
  for (const days of [[1, 3, 5], [1, 2, 4, 5], [1, 2, 3, 4, 5], [1, 2, 3, 4, 5, 6]]) for (const style of ['mix', 'weights', 'cardio']) for (const equipment of ['gym', 'dumbbells', 'bodyweight']) for (const injuries of [[], ['back'], ['knees', 'shoulders']]) {
    const p = { ...fb, days, style, equipment, injuries };
    for (let i = 0; i < 42; i++) {
      const d = OM.addDays(mon, i);
      for (const pro of [{ phase: 'cut' }, { phase: 'bulk', focus: 'Back' }, { phase: 'maintain', focus: 'Quads' }, { phase: 'cut', focus: 'Biceps' }]) {
        const w = OM.buildWorkout(d, p, mon, false, pro);
        if (w.rest) continue;
        const its = w.blocks.flatMap(b => b.items || []);
        const tops = its.filter(it => it.top);
        ok(tops.length <= 1, 'at most one top set lift a session');
        if (style === 'cardio' || w.key === 'COND' || w.phase.deload) { ok(tops.length === 0 && !w.topSet, `no top set on cardio style, conditioning days or deload weeks (${style} ${w.key} ${w.phase.name})`); continue; }
        if (equipment === 'bodyweight') { ok(tops.length === 0, 'bodyweight plans: no top set (nothing to load)'); continue; }
        lift++;
        if (!tops.length) continue;
        withTop++;
        const t = tops[0], firstC = its.filter(it => it.ex.kind === 'c' && !it.arm && OM.TOP_OK.includes(it.ex.id) && it.sets >= 3)[0];
        ok(t === firstC, `top set is on the session's first loadable main lift (${t.ex.id})`);
        ok(!['swing', 'pushup', 'inclpush', 'bwsquat', 'invrow', 'bagrow', 'pike', 'asspull', 'revlunge', 'splitsq', 'stepup', 'boxsquat'].includes(t.ex.id), 'never a top set on swings, bodyweight, assisted or single-leg lifts');
        ok(w.topSet === t.ex.id, 'workout names its top-set lift');
        ok(t.sets >= 3 && t.sets <= 5, `top set lift has 1 top + 2–4 back-off sets (${t.sets})`);
        ok(t.top.reps === (pro.phase === 'cut' ? '5–6' : '6–8') && t.top.rir === w.phase.rir, 'top set reps and effort follow the phase');
        ok(w.minutes >= 40 && w.minutes <= 46, `top set sessions stay 40–46 min (${w.minutes})`);
        const fi = its.filter(it => it.focus)[0];
        if (fi && fi.ex.kind === 'c' && fi.sets >= 3 && OM.TOP_OK.includes(fi.ex.id)) { ok(t === fi, `focus lift takes the top set (${pro.focus})`); focusTop++; }
      }
    }
  }
  console.log(`Top set: ${withTop}/${lift} PRO gym/dumbbell lifting days, focus lift ${focusTop}`);
  ok(lift > 2000 && withTop / lift > 0.8 && focusTop > 300, `most PRO lifting days start with a top set (${withTop}/${lift}; focus ${focusTop})`);
  // the top set changes no sets, so weekly volume is identical with and without it (marking is presentation only)
  const strip = w => JSON.stringify(w, (k, v) => (k === 'top' || k === 'topSet') ? undefined : v);
  const p0 = { ...fb, days: [1, 2, 4, 5], style: 'weights', equipment: 'gym' };
  const w0 = OM.buildWorkout('2027-01-04', p0, mon, false, { phase: 'cut' });
  ok(w0.topSet && /"sets":/.test(strip(w0)) && !/"top"/.test(strip(w0)), 'top-set fields are separate from sets');
  // never for limited or free plans
  for (const lp of [{ ...fb, days: [1, 2, 4, 5], style: 'weights', equipment: 'gym', parq: [true] }, { ...fb, age: 16, days: [1, 3, 5], style: 'mix', equipment: 'gym' }, { ...fb, sex: 'female', pregnant: true, days: [1, 2, 3, 4, 5, 6], style: 'mix', equipment: 'dumbbells' }]) {
    for (const fs of [null, '2026-12-14']) for (let i = 0; i < 42; i++) {
      const w = OM.buildWorkout(OM.addDays(mon, i), lp, mon, !!(lp.parq || []).some(Boolean), { phase: 'cut', fullSets: fs });
      if (!w.rest) ok(!w.topSet && !w.blocks.flatMap(b => b.items || []).some(it => it.top), 'no top set when PRO effort is limited (even with full sets)');
    }
  }
  for (const exp of ['beginner', 'intermediate', 'advanced']) for (let i = 0; i < 42; i++) {
    const w = OM.buildWorkout(OM.addDays(mon, i), { ...fb, experience: exp, days: [1, 2, 4, 5], style: 'weights', equipment: 'gym' }, mon, false, null);
    if (!w.rest) ok(!w.topSet && !w.blocks.flatMap(b => b.items || []).some(it => it.top), 'free plans: no top set');
  }
  // Next weight for a top-set lift: top set weight plus a back-off weight about 10% lighter
  const bench = OM.EX ? OM.EX.filter(e => e.patterns.includes('push_h') && e.kind === 'c')[0] : null;
  const ex = bench || { id: 'x', kind: 'c', patterns: ['push_h'] }, sq = { id: 'y', kind: 'c', patterns: ['squat'] };
  const top = OM.topSetPlan({ phase: 'cut' }, { name: 'Push', rir: '0–1' });
  let r = OM.nextLoad({ ex, last: { v: '100', d: '2027-01-04' }, unit: 'kg', reps: '5–8', top });
  ok(r.kind === 'up' && r.w === 102.5 && r.back === 92.5 && /^Top set: try 102\.5 kg if every set reached 6 reps/.test(r.text) && /Back-off sets: about 92\.5 kg\./.test(r.text), 'top set next weight: ' + r.text);
  r = OM.nextLoad({ ex: sq, last: { v: '225 lb', d: '2027-01-04' }, unit: 'kg', reps: '6–10', top: OM.topSetPlan({ phase: 'bulk' }, { name: 'Build', rir: '2' }) });
  ok(r.u === 'lb' && r.w === 235 && r.back === 210 && /8 reps/.test(r.text), 'top set in pounds: ' + r.text);
  r = OM.nextLoad({ ex, last: { v: '100', d: '2027-01-04' }, unit: 'kg', reps: '5–8', top, setsDone: 2, setsPlanned: 4 });
  ok(r.kind === 'same' && r.back === 90 && /^Top set: stay at 100 kg/.test(r.text), 'missed sets: same top set, back-off 90 kg');
  r = OM.nextLoad({ ex, last: { v: '100', d: '2027-01-04' }, unit: 'kg', reps: '5–8', top, deload: true, pro: true });
  ok(r.kind === 'deload' && !/Top set|Back-off/.test(r.text), 'deload hint unchanged');
  const plainR = OM.nextLoad({ ex, last: { v: '100', d: '2027-01-04' }, unit: 'kg', reps: '5–8' });
  ok(!/Top set|Back-off/.test(plainR.text) && /8 reps/.test(plainR.text), 'lifts without a top set unchanged');
  for (let w = 2.5; w <= 300; w += 2.5) for (const u of ['kg', 'lb']) {
    const b = OM.backoffLoad(w, u), step = u === 'lb' ? 5 : 2.5;
    if (b == null) { ok(w <= step, 'back-off only missing for the smallest weight'); continue; }
    ok(b < w && b > 0 && Math.abs(b / step - Math.round(b / step)) < 1e-9, `back-off ${b} lighter than ${w} ${u}, on a plate step`);
    if (w >= 50) ok(b / w >= 0.85 && b / w <= 0.95, `back-off about 90% (${w} → ${b} ${u})`);
  }
})();
// Exchange rates: PRO uses the BOJ selling rate (no card fee); the Store uses the BOJ midpoint plus about 2%
ok(OM.PRO.boj.rate > 140 && OM.PRO.boj.rate < 180 && /^\d{4}-\d{2}-\d{2}$/.test(OM.PRO.boj.date), 'PRO.boj is a plausible dated BOJ rate');
ok(OM.STORE.fx >= OM.PRO.boj.rate && OM.STORE.fx <= OM.PRO.boj.rate * 1.04, 'Store FX is the BOJ rate plus a small card fee');
console.log(`Workouts generated: ${wcount}, session length ${minM}-${maxM} min`);
console.log(`\nPASS ${pass}  FAIL ${fail}`);
proSig.then(() => { console.log(`PRO signature checks done. PASS ${pass}  FAIL ${fail}`); if (fail) { console.log([...new Set(fails)].slice(0, 30).join('\n')); process.exit(1); } });
