/* ===== OMGym core: pure planning logic (no DOM) ===== */
var OM = (function () {
  'use strict';
  var DAY_MS = 864e5;

  /* ---------- dates ---------- */
  function pad(n) { return String(n).padStart(2, '0'); }
  function ymd(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function parseYmd(s) { var a = s.split('-').map(Number); return new Date(a[0], a[1] - 1, a[2]); }
  function dayNum(s) { var d = parseYmd(s); return Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY_MS); }
  function addDays(s, n) { var d = parseYmd(s); d.setDate(d.getDate() + n); return ymd(d); }
  function weekday(s) { return parseYmd(s).getDay(); } // 0 = Sunday
  function hash(n) { n = (n ^ 61) ^ (n >>> 16); n = n + (n << 3); n = n ^ (n >>> 4); n = Math.imul(n, 0x27d4eb2d); n = n ^ (n >>> 15); return Math.abs(n); }

  /* ---------- body metrics ---------- */
  function navyBodyFat(p) {
    // US Navy circumference method, metric form (cm)
    if (!p.neckCm || !p.waistCm || !p.heightCm) return null;
    var v;
    if (p.sex === 'male') {
      if (p.waistCm - p.neckCm <= 0) return null;
      v = 495 / (1.0324 - 0.19077 * Math.log10(p.waistCm - p.neckCm) + 0.15456 * Math.log10(p.heightCm)) - 450;
    } else {
      if (!p.hipCm || p.waistCm + p.hipCm - p.neckCm <= 0) return null;
      v = 495 / (1.29579 - 0.35004 * Math.log10(p.waistCm + p.hipCm - p.neckCm) + 0.221 * Math.log10(p.heightCm)) - 450;
    }
    if (!isFinite(v) || v < 2 || v > 70) return null;
    return v;
  }
  function bfCategory(bf, sex) {
    // ACE classification
    var t = sex === 'male' ? [6, 14, 18, 25] : [14, 21, 25, 32];
    if (bf < t[0]) return 'Essential fat range';
    if (bf < t[1]) return 'Athletic range';
    if (bf < t[2]) return 'Fitness range';
    if (bf < t[3]) return 'Average range';
    return 'Above average';
  }
  function bmiCategory(b) {
    if (b < 18.5) return 'Underweight'; if (b < 25) return 'Healthy range'; if (b < 30) return 'Overweight'; return 'Obesity range';
  }
  function whtrCategory(r) {
    // NICE NG246
    if (r < 0.4) return 'Below 0.4'; if (r < 0.5) return 'Healthy (0.4–0.49)'; if (r < 0.6) return 'Increased risk (0.5–0.59)'; return 'High risk (0.6+)';
  }

  var NEAT = { desk: 1.2, light: 1.3, onfeet: 1.45, manual: 1.6 };
  var MET = { weights: 5.0, mix: 5.5, cardio: 6.5 };
  var LOSS_RATE = { steady: 0.005, standard: 0.0075, faster: 0.01 };
  var GAIN_RATE = { beginner: 0.0035, intermediate: 0.0025, advanced: 0.0015 };

  // PRO phases for lifters with 3+ years of training.
  // Cut: 0.5–1% of body weight a week (Garthe 2011), protein 2.3 g/kg (ISSN 2017: 2.3–3.1 g/kg for trained lifters in a deficit).
  // Bulk: slower than the 0.25–0.5%/week used for novices (Iraki 2019); protein 2.0 g/kg (1.6–2.2).
  var PRO_PHASES = {
    cut: { goalType: 'lose', label: 'Cut', rates: [0.005, 0.0075, 0.01], def: 0.0075, ppk: 2.3 },
    bulk: { goalType: 'gain', label: 'Lean bulk', rates: [0.0015, 0.0025], def: 0.0015, ppk: 2.0 },
    maintain: { goalType: 'maintain', label: 'Maintain', rates: [0], def: 0, ppk: 2.2 }
  };
  function proPlanOk(pro) { return !!(pro && PRO_PHASES[pro.phase]); }
  // Goal picker (owner request 2026-10-25). The goal weight still decides the calorie direction
  // (calcTargets is unchanged); the pick is what the person says they want, and is checked against it.
  var GOAL_PICKS = {
    lose: { label: 'Lose fat', short: 'Lose fat', hint: 'Pick a goal weight below what you weigh now.' },
    gain: { label: 'Build muscle', short: 'Build muscle', hint: 'Pick a goal weight the same as now or a little above (1–5 kg).' },
    maintain: { label: 'Stay the same', short: 'Stay the same', hint: 'Your goal weight is what you weigh now.' }
  };
  // Direction the goal weight points to, using the same 1 kg band as calcTargets.
  function goalFromWeight(p) {
    if (!p || !(p.weightKg > 0) || !(p.goalKg > 0)) return null;
    var diff = p.goalKg - p.weightKg;
    return diff < -1 ? 'lose' : diff > 1 ? 'gain' : 'maintain';
  }
  // The person's pick; missing (saved before the picker existed) = worked out from the goal weight.
  function goalPickOf(p) {
    if (p && GOAL_PICKS[p.goalPick]) return p.goalPick;
    return goalFromWeight(p) || 'maintain';
  }
  // Plain check of the pick against the goal weight. Returns null when they agree (or when PRO,
  // under-18 or pregnancy decide the direction instead), otherwise { level, key, text }.
  function goalCheck(p, T, unitFn) {
    if (!p || !GOAL_PICKS[p.goalPick]) return null;
    var dir = goalFromWeight(p); if (!dir) return null;
    if (T && (T.pro || p.age < 18 || p.pregnant)) return null;
    var pick = p.goalPick, gap = Math.abs(p.goalKg - p.weightKg);
    var amt = unitFn ? unitFn(gap) : (Math.round(gap * 10) / 10 + ' kg');
    var up2 = Math.round((p.weightKg + 2) * 10) / 10, now = Math.round(p.weightKg * 10) / 10;
    var lbl = function (kg) { return unitFn ? unitFn(kg) : kg + ' kg'; };
    if (pick === 'gain' && dir === 'maintain' && (p.experience === 'intermediate' || p.experience === 'advanced')) return { level: 'info', key: 'gain-slow', text: 'Build muscle at about the same weight: with your training experience the plan adds a small calorie surplus for a slow gain, because muscle comes slowly at maintenance once you have trained a while. When you weigh more than 1 kg over your goal weight, raise it to keep building.', fixes: [{ label: 'Set goal to ' + lbl(up2), goalKg: up2 }] };
    if (pick === dir) return null;
    if (pick === 'gain' && dir === 'lose') return { level: 'warn', key: 'gain-lower', text: 'You picked Build muscle, but your goal weight is ' + amt + ' lower than you weigh now, so the plan sets a calorie deficit. To build muscle, set a goal weight at or a little above your current weight, or pick Lose fat.', fixes: [{ label: 'Set goal to ' + lbl(up2), goalKg: up2 }, { label: 'Switch to Lose fat', goalPick: 'lose' }] };
    if (pick === 'gain' && dir === 'maintain') return { level: 'info', key: 'gain-same', text: 'Build muscle at the same weight: the plan keeps you at maintenance calories with plenty of protein. If you are new to lifting or coming back, you can build some muscle while losing a little fat this way. To build muscle faster, set a goal weight 1–5 kg above now.', fixes: [{ label: 'Set goal to ' + lbl(up2), goalKg: up2 }] };
    if (pick === 'lose' && dir === 'gain') return { level: 'warn', key: 'lose-higher', text: 'You picked Lose fat, but your goal weight is ' + amt + ' higher than you weigh now, so the plan adds calories. Set a goal weight below your current weight, or pick Build muscle.', fixes: [{ label: 'Switch to Build muscle', goalPick: 'gain' }] };
    if (pick === 'lose' && dir === 'maintain') return { level: 'warn', key: 'lose-same', text: 'You picked Lose fat, but your goal weight is about what you weigh now, so the plan keeps you at maintenance calories. Set a goal weight below your current weight to lose fat.', fixes: [{ label: 'Switch to Stay the same', goalPick: 'maintain' }] };
    if (pick === 'maintain') return { level: 'warn', key: 'same-' + dir, text: 'You picked Stay the same, but your goal weight is ' + amt + (dir === 'lose' ? ' lower' : ' higher') + ' than you weigh now, so the plan will ' + (dir === 'lose' ? 'cut' : 'add') + ' calories. Set your goal weight to your current weight to stay the same.', fixes: [{ label: 'Use my current weight (' + lbl(now) + ')', goalKg: now }, { label: dir === 'lose' ? 'Switch to Lose fat' : 'Switch to Build muscle', goalPick: dir }] };
    return null;
  }
  function calcTargets(p, kcalAdj, pro) {
    kcalAdj = kcalAdj || 0;
    var w = p.weightKg, h = p.heightCm, a = p.age, male = p.sex === 'male';
    var hm = h / 100;
    var bmr = 10 * w + 6.25 * h - 5 * a + (male ? 5 : -161); // Mifflin-St Jeor
    var neat = NEAT[p.activity] || 1.2;
    var sessKcal = (MET[p.style] || 5) * w * 0.75; // 45 min session
    var days = (p.days || []).length;
    var exDaily = sessKcal * days / 7;
    var tdee = bmr * neat + exDaily;
    var bmi = w / (hm * hm);
    var whtr = p.waistCm ? p.waistCm / h : null;
    var bf = navyBodyFat(p);
    var flags = [];
    var minHealthy = 18.5 * hm * hm;
    var goal = p.goalKg;
    var forceMaintain = false;

    if (a < 18) { forceMaintain = true; flags.push({ level: 'warn', text: 'Calorie targets here are built for adults. Under 18, this plan holds you at maintenance while you build the training habit. Check weight goals with a doctor or school nurse.' }); }
    if (p.pregnant) { forceMaintain = true; flags.push({ level: 'warn', text: 'Pregnant or breastfeeding: the plan stays at maintenance calories, not a deficit. Clear your training plan and food needs with your doctor or midwife.' }); }
    if (goal < minHealthy) {
      flags.push({ level: 'warn', text: 'Your goal weight is below the healthy BMI range for your height (under ' + minHealthy.toFixed(1) + ' kg). The plan aims for ' + minHealthy.toFixed(1) + ' kg instead.' });
      goal = minHealthy;
    }
    var parqYes = (p.parq || []).some(Boolean);
    if (parqYes) flags.push({ level: 'stop', text: 'You answered yes to a health screening question. Talk to your doctor before starting. Until then the workouts keep intensity moderate and skip hard intervals.' });

    var diff = goal - w;
    var goalType = forceMaintain ? 'maintain' : (diff < -1 ? 'lose' : (diff > 1 ? 'gain' : 'maintain'));
    var proPhase = !forceMaintain && proPlanOk(pro) ? pro.phase : null;
    var proRate = null;
    if (proPhase) {
      var ph = PRO_PHASES[proPhase];
      goalType = ph.goalType;
      proRate = ph.rates.indexOf(pro.rate) >= 0 ? pro.rate : ph.def;
    }
    // Build muscle at about the same weight (goal within 1 kg): beginners and people coming back stay at maintenance
    // (recomposition works best for them: Barakat 2020; Slater 2019), but intermediate and advanced lifters get the
    // small, conservative surplus of a slow gain (Slater 2019: recomposition is less evident in trained lifters;
    // Iraki 2019: trained lifters keep the surplus and weekly gain small). Uses the same GAIN_RATE and caps as any gain.
    var slowGain = false;
    if (!forceMaintain && !proPhase && goalType === 'maintain' && p.goalPick === 'gain' && (p.experience === 'intermediate' || p.experience === 'advanced')) { goalType = 'gain'; slowGain = true; }
    var floor = male ? 1500 : 1200;
    var kcal, plannedRate = 0, floorApplied = false, deficit = 0;

    if (goalType === 'lose') {
      var r = proPhase ? proRate : (LOSS_RATE[p.pace] || LOSS_RATE.standard);
      deficit = w * r * 7700 / 7;
      deficit = Math.min(deficit, 1000, tdee * 0.25);
      kcal = tdee - deficit;
      if (kcal < floor) { kcal = floor; floorApplied = true; }
    } else if (goalType === 'gain') {
      var g = proPhase ? proRate : (GAIN_RATE[p.experience] || GAIN_RATE.beginner);
      var surplus = proPhase ? Math.max(100, Math.min(tdee * 0.15, w * g * 7700 / 7)) : Math.max(150, Math.min(450, w * g * 7700 / 7));
      kcal = tdee + surplus;
    } else {
      kcal = tdee;
    }
    kcal = kcal + kcalAdj;
        kcal = Math.max(kcal, floor);
    kcal = Math.round(kcal / 10) * 10;

    // planned weekly change from the final calorie number
    var dailyDelta = kcal - tdee;
    plannedRate = dailyDelta * 7 / 7700; // kg per week (negative = loss)

    // protein: per kg of a reference weight (adjusted when BMI >= 30)
    var refW = bmi >= 30 ? 27 * hm * hm : w;
    var ppk = proPhase ? PRO_PHASES[proPhase].ppk : (goalType === 'lose' ? 2.0 : goalType === 'gain' ? 1.8 : 1.6);
    var protein = Math.round(Math.min(refW * ppk, 230));
    var fat = Math.round(Math.max(kcal * 0.27 / 9, 0.6 * refW));
    var carbs = Math.round((kcal - protein * 4 - fat * 9) / 4);
    if (carbs < 100) { fat = Math.round(Math.max(0.5 * refW, (kcal - protein * 4 - 100 * 4) / 9)); carbs = Math.round((kcal - protein * 4 - fat * 9) / 4); }

    // projection
    var weeks = null;
    if (goalType === 'lose' && plannedRate < 0) {
      var rr = -plannedRate / w;
      weeks = Math.log(goal / w) / Math.log(1 - rr);
    } else if (goalType === 'gain' && plannedRate > 0 && !slowGain) {
      weeks = (goal - w) / plannedRate;
    }
    if (floorApplied) flags.push({ level: 'info', text: 'Calories are held at the safe minimum of ' + floor + ' kcal so you are not under-eating. Progress will be a little slower than the pace you picked.' });
    if (bmi < 18.5 && goalType !== 'gain') flags.push({ level: 'warn', text: 'Your BMI is under 18.5. Focus on strength and eating enough; speak to a doctor about any weight loss.' });

    return {
      bmr: Math.round(bmr), neat: neat, sessKcal: Math.round(sessKcal), exDaily: Math.round(exDaily), tdee: Math.round(tdee),
      bmi: bmi, bmiCat: bmiCategory(bmi), whtr: whtr, whtrCat: whtr ? whtrCategory(whtr) : null,
      bf: bf, bfCat: bf != null ? bfCategory(bf, p.sex) : null,
      leanKg: bf != null ? w * (1 - bf / 100) : null,
      goalType: goalType, pro: proPhase, proRate: proRate, goalKg: goal, kcal: kcal, protein: protein, fat: fat, carbs: carbs,
      plannedWeeklyKg: plannedRate, weeksToGoal: weeks, floorApplied: floorApplied, flags: flags, caution: parqYes || !!p.pregnant,
      refW: refW, ppk: ppk, slowGain: slowGain
    };
  }

  /* ---------- exercise library ---------- */
  // eq: g = gym, d = home dumbbells, b = bodyweight only. avoid: k knee, b lower back, s shoulder. kind: c compound, a accessory, t timed core, m carry
  var EX = [
    ['bbsquat', 'Barbell back squat', 'squat', 'g', 'kb', 'c', 'Brace your belly, sit between your heels, keep knees in line with toes.'],
    ['goblet', 'Goblet squat', 'squat', 'gd', '', 'c', 'Hold one dumbbell at your chest, elbows inside knees, chest tall.'],
    ['legpress', 'Leg press', 'squat', 'g', '', 'c', 'Feet shoulder-width, lower until hips start to tuck, press through mid-foot.'],
    ['boxsquat', 'Box squat to bench', 'squat', 'gdb', '', 'c', 'Sit back to a bench at a pain-free height, pause lightly, stand tall.'],
    ['bwsquat', 'Tempo bodyweight squat', 'squat', 'b', 'k', 'c', 'Three seconds down, one second pause, stand up fast.'],
    ['bbrdl', 'Barbell Romanian deadlift', 'hinge', 'g', 'b', 'c', 'Soft knees, push hips back, bar slides down the thighs, flat back.'],
    ['dbrdl', 'Dumbbell Romanian deadlift', 'hinge', 'gd', 'b', 'c', 'Push hips back until hamstrings stretch, keep the dumbbells close.'],
    ['swing', 'Kettlebell or dumbbell swing', 'hinge', 'gd', 'b', 'c', 'Snap the hips forward; arms just guide the weight to chest height.'],
    ['hipthrust', 'Hip thrust (back on bench)', 'hinge glute', 'gdb', '', 'c', 'Chin tucked, drive through heels, squeeze glutes for one second at the top.'],
    ['bridge', 'Glute bridge with pause', 'glute', 'gdb', '', 'a', 'Lie on your back, heels close, lift hips and hold two seconds.'],
    ['slrdl', 'Single-leg RDL (hand on wall)', 'glute', 'gdb', 'b', 'a', 'Hinge on one leg, back leg reaches behind, hips stay square.'],
    ['backext', 'Back extension', 'glute', 'g', 'b', 'a', 'Hinge at the hips, squeeze glutes to come up, no over-arching.'],
    ['bench', 'Barbell bench press', 'push_h', 'g', 's', 'c', 'Shoulder blades pinched, feet planted, bar touches lower chest.'],
    ['dbbench', 'Dumbbell bench press', 'push_h', 'gd', 's', 'c', 'Elbows about 45 degrees from your body, press up and slightly in.'],
    ['floorpress', 'Dumbbell floor press', 'push_h', 'gd', '', 'c', 'Lie on the floor, lower until elbows touch down, press up.'],
    ['pushup', 'Push-up', 'push_h', 'gdb', 's', 'c', 'Body in one straight line, chest to just above the floor.'],
    ['inclpush', 'Incline push-up (hands on bench or counter)', 'push_h', 'gdb', '', 'c', 'Higher hands make it easier. Lower the height as you get stronger.'],
    ['cablerow', 'Seated cable row', 'pull_h', 'g', '', 'c', 'Tall chest, pull elbows back past your ribs, pause, return slowly.'],
    ['dbrow', 'One-arm dumbbell row', 'pull_h', 'gd', '', 'c', 'Hand and knee on a bench, pull the dumbbell toward your hip.'],
    ['invrow', 'Inverted row under a sturdy table', 'pull_h', 'b', '', 'c', 'Grip the table edge, body straight, pull chest to the edge. Test the table first.'],
    ['bagrow', 'Backpack bent-over row', 'pull_h', 'b', 'b', 'c', 'Load a backpack with books or water bottles, hinge forward, row to your belly.'],
    ['dbpress', 'Seated dumbbell shoulder press', 'push_v', 'gd', 's', 'c', 'Back against the bench, press up without shrugging.'],
    ['landmine', 'Half-kneeling landmine press', 'push_v', 'g', '', 'c', 'Bar end in a corner, press up and forward on an angle; shoulder-friendly.'],
    ['pike', 'Pike push-up', 'push_v', 'b', 's', 'c', 'Hips high, lower the top of your head toward the floor between your hands.'],
    ['lateral', 'Lateral raise', 'push_v delt', 'gd', '', 'a', 'Light weight, lift out to shoulder height, thumbs slightly up.'],
    ['wallslide', 'Wall slides', 'delt', 'gdb', '', 'a', 'Back and forearms on the wall, slide arms up and down slowly.'],
    ['pulldown', 'Lat pulldown', 'pull_v', 'g', '', 'c', 'Pull the bar to your upper chest, elbows down toward your back pockets.'],
    ['asspull', 'Assisted pull-up', 'pull_v', 'g', 's', 'c', 'Use the machine or a band; full hang to chin over bar.'],
    ['pullover', 'Dumbbell pullover', 'pull_v', 'd', 's', 'a', 'Lie across a bench, arms slightly bent, lower behind your head and pull back.'],
    ['ytw', 'Prone Y-T-W raises', 'pull_v delt', 'gdb', '', 'a', 'Lie face down, lift arms into a Y, then T, then W. Slow and controlled.'],
    ['revlunge', 'Reverse lunge', 'lunge', 'gdb', 'k', 'c', 'Step back, lower the back knee toward the floor, push through the front heel.'],
    ['splitsq', 'Split squat', 'lunge', 'gdb', 'k', 'c', 'Feet staggered, drop straight down, front knee tracks over toes.'],
    ['stepup', 'Step-up (knee height or lower)', 'lunge', 'gdb', '', 'c', 'Whole foot on the step, drive up through that leg, step down slowly.'],
    ['plank', 'Plank', 'core', 'gdb', '', 't', 'Forearms down, squeeze glutes, ribs down, breathe.'],
    ['deadbug', 'Dead bug', 'core', 'gdb', '', 't', 'Low back pressed to the floor, extend opposite arm and leg slowly.'],
    ['sideplank', 'Side plank', 'core', 'gdb', '', 't', 'Elbow under shoulder, hips high. Knees down to make it easier.'],
    ['birddog', 'Bird dog', 'core', 'gdb', '', 't', 'On hands and knees, reach opposite arm and leg, pause, switch.'],
    ['pallof', 'Pallof press', 'core', 'g', '', 't', 'Cable at chest height, press straight out and resist the twist.'],
    ['farmer', 'Farmer carry', 'carry', 'gd', '', 'm', 'Heavy dumbbells at your sides, walk tall with short steps.'],
    ['suitcase', 'Suitcase carry (one hand)', 'carry', 'gd', '', 'm', 'One weight on one side, stay upright, do not lean.'],
    // arm isolation (added 2026-10-30): only on upper and full-body days, after the compound work (see armWork in buildWorkout)
    ['dbcurl', 'Dumbbell curl', 'bi', 'gd', '', 'a', 'Elbows pinned to your sides, curl up, then lower slowly for 2–3 seconds. No swinging.'],
    ['hammer', 'Hammer curl', 'bi', 'gd', '', 'a', 'Palms face each other like holding a hammer. Elbows still, lower slowly.'],
    ['cablecurl', 'Cable or EZ-bar curl', 'bi', 'g', '', 'a', 'Stand tall, elbows by your ribs, curl to the chest and lower all the way down.'],
    ['bagcurl', 'Backpack curl', 'bi', 'b', '', 'a', 'Hold a loaded backpack by the top handle or straps, elbows at your sides, curl up and lower slowly.'],
    ['ohext', 'Overhead triceps extension (dumbbell or cable)', 'tri', 'gd', 's', 'a', 'Hold the weight overhead, elbows pointing up, lower behind your head for a deep stretch, then straighten.'],
    ['pushdown', 'Rope pushdown', 'tri', 'g', '', 'a', 'Elbows pinned to your sides, push the rope down and apart, pause, come back up slowly.'],
    ['cgpush', 'Close-grip push-up', 'tri', 'gdb', '', 'a', 'Hands under your shoulders, elbows brush your ribs. Hands on a bench to make it easier.']
  ].map(function (r) { return { id: r[0], name: r[1], patterns: r[2].split(' '), eq: r[3], avoid: r[4], kind: r[5], cue: r[6] }; });
  var EXBY = {}; EX.forEach(function (e) { EXBY[e.id] = e; });

  var EQ_LETTER = { gym: 'g', dumbbells: 'd', bodyweight: 'b' };
  var INJ_LETTER = { knees: 'k', back: 'b', shoulders: 's' };

  function candidates(pattern, p) {
    var L = EQ_LETTER[p.equipment] || 'g';
    var inj = (p.injuries || []).map(function (i) { return INJ_LETTER[i]; }).join('');
    return EX.filter(function (e) {
      if (e.patterns.indexOf(pattern) < 0) return false;
      if (e.eq.indexOf(L) < 0) return false;
      for (var i = 0; i < inj.length; i++) if (e.avoid.indexOf(inj[i]) >= 0) return false;
      return true;
    });
  }

  // session templates: [pattern, alt offset]
  var SESS = {
    FB_A: { name: 'Full body A', slots: [['squat', 0], ['push_h', 0], ['pull_h', 0], ['hinge', 0], ['core', 0]] },
    FB_B: { name: 'Full body B', slots: [['hinge', 1], ['push_v', 0], ['pull_v', 0], ['lunge', 0], ['core', 1]] },
    FB_C: { name: 'Full body C', slots: [['squat', 1], ['push_h', 1], ['pull_h', 1], ['glute', 0], ['carry', 0]] },
    UP_A: { name: 'Upper body A', slots: [['push_h', 0], ['pull_h', 0], ['push_v', 0], ['pull_v', 0], ['core', 0]] },
    UP_B: { name: 'Upper body B', slots: [['push_h', 1], ['pull_v', 1], ['pull_h', 1], ['delt', 0], ['core', 2]] },
    LO_A: { name: 'Lower body A', slots: [['squat', 0], ['hinge', 0], ['lunge', 0], ['glute', 0], ['core', 1]] },
    LO_B: { name: 'Lower body B', slots: [['hinge', 1], ['squat', 1], ['lunge', 1], ['glute', 1], ['carry', 0]] },
    PUSH: { name: 'Push', slots: [['push_h', 0], ['push_v', 0], ['push_h', 1], ['delt', 0], ['core', 0]] },
    PULL: { name: 'Pull', slots: [['pull_v', 0], ['pull_h', 0], ['pull_h', 1], ['glute', 1], ['core', 1]] },
    LEGS: { name: 'Legs', slots: [['squat', 0], ['hinge', 0], ['lunge', 0], ['glute', 0], ['core', 2]] },
    COND: { name: 'Conditioning + core', cond: true, slots: [['core', 0], ['core', 1], ['carry', 0]] }
  };
  var SPLITS = {
    1: ['FB_A'], 2: ['FB_A', 'FB_B'], 3: ['FB_A', 'FB_B', 'FB_C'],
    4: ['UP_A', 'LO_A', 'UP_B', 'LO_B'],
    5: ['UP_A', 'LO_A', 'COND', 'UP_B', 'LO_B'],
    6: ['PUSH', 'PULL', 'LEGS', 'PUSH', 'PULL', 'LEGS'],
    7: ['PUSH', 'PULL', 'LEGS', 'COND', 'PUSH', 'PULL', 'LEGS']
  };

  function conditioning(p, caution, minutes) {
    var knee = (p.injuries || []).indexOf('knees') >= 0;
    if (caution) return { name: 'Steady cardio', detail: minutes + ' min at a pace where you can still hold a conversation (brisk walk, bike or step-ups).', format: 'steady' };
    if (p.equipment === 'gym') {
      return knee
        ? { name: 'Bike intervals', detail: 'After 2 min easy: 30 s hard, 60 s easy. Repeat until ' + minutes + ' min is up.', format: 'intervals' }
        : { name: 'Rower or bike intervals', detail: 'After 2 min easy: 40 s hard, 50 s easy. Repeat until ' + minutes + ' min is up.', format: 'intervals' };
    }
    return knee
      ? { name: 'Low-impact circuit', detail: 'Rotate 40 s each: fast march, shadow boxing, step-ups, standing knee drives. 20 s rest between. Repeat for ' + minutes + ' min.', format: 'circuit' }
      : { name: 'Bodyweight circuit', detail: 'Rotate 40 s each: jumping jacks, mountain climbers, squat to calf raise, fast feet. 20 s rest between. Repeat for ' + minutes + ' min.', format: 'circuit' };
  }

  function phaseFor(week) {
    var w = ((week % 6) + 6) % 6;
    if (w < 2) return { name: 'Build', rir: '2–3', addSet: 0, deload: false, note: 'Leave 2–3 reps in the tank on every set. Learn the movement and write down your weights.' };
    if (w < 5) return { name: 'Push', rir: '1–2', addSet: 1, deload: false, note: 'Hit the top of the rep range on all sets? Add 2.5–5% weight next session.' };
    return { name: 'Deload', rir: '3–4', addSet: -1, deload: true, note: 'Lighter week. Use about 80% of last week\'s weights so your body can recover.' };
  }

  // PRO weeks run harder: 2 reps in reserve to build, 0–1 to push, then deload.
  function proPhaseFor(week) {
    var w = ((week % 6) + 6) % 6;
    if (w < 2) return { name: 'Build', rir: '2', addSet: 0, deload: false, note: 'Work up to sets with about 2 reps left. Log every top set.' };
    if (w < 5) return { name: 'Push', rir: '0–1', addSet: 1, deload: false, note: 'Last set of each lift close to failure. Beat last week\'s weight or reps.' };
    return { name: 'Deload', rir: '3–4', addSet: -1, deload: true, note: 'Lighter week: about 70–80% of last week\'s weights, fewer sets.' };
  }
  // PRO effort limit (added 2026-12-11, PRO training upgrades): a health-screen "yes", pregnancy or being under 18
  // switches off PRO's near-failure weeks (RIR 0–1) and heavy 5–8 rep cut sets. Training runs on the standard
  // Build / Push / Deload effort (1–4 reps left) with 8–12 reps on the main lifts: ACSM (Garber 2011) gives 8–12 reps at a
  // moderate load (60–70% 1RM) for most adults; PAR-Q+ 2025: a "yes" means checking with a doctor before training harder;
  // ACOG Committee Opinion 804 (2020): exercise in pregnancy after a clinical check, with some changes to routines;
  // youth: Lloyd 2014 international consensus (qualified coaching, technique before load). Calories are not touched here.
  // Set cap (owner decision 2026-12-14): main lifts at most 3 sets when limited (NSCA youth position statement, Faigenbaum 2009:
  // 1–3 sets, intermediate 2–3 sets of 8–12 reps; Garber 2011: 2–4 sets for adults). Adults (not under 18) may switch full
  // sets back on at their own risk (pro.fullSets, the date they accepted); the effort limit itself always stays.
  // Lagging-muscle focus (added 2026-12-18, PRO training upgrades, fourth part). PRO users may pick one muscle group.
  // Nunes 2021 (systematic review and meta-analysis, Eur J Sport Sci 21(2):149-157): strength gains are largest in the
  // exercises done first in a session, while hypertrophy is similar either way, so the focus muscle's main compound lift
  // goes first (arm focus keeps compounds first and only picks that arm exercise first). Pelland 2024 (dose-response
  // meta-regression) and Schoenfeld 2017: more weekly sets give more growth, with diminishing returns, so the focus lift
  // gets one more set and spare time goes to that muscle first. Caps, the effort limit and session length are unchanged.
  var FOCUS_PATTERNS = { Chest: ['push_h'], Back: ['pull_h', 'pull_v'], Shoulders: ['push_v', 'delt'], Quads: ['squat', 'lunge'], Hamstrings: ['hinge'], Glutes: ['glute', 'hinge', 'lunge'], Biceps: ['bi'], Triceps: ['tri'] };
  function proFocus(pro) { return pro && Object.prototype.hasOwnProperty.call(FOCUS_PATTERNS, pro.focus) ? pro.focus : null; }
  var LIMIT_SETS = 3;
  function proEffortLimit(p, caution, pro) {
    if (!p) return null;
    var parq = (p.parq || []).some(Boolean);
    var reason = parq ? 'health' : p.pregnant ? 'pregnant' : (p.age < 18 ? 'under18' : (caution ? 'health' : null));
    if (!reason) return null;
    var canOverride = !(p.age < 18);
    var full = canOverride && !!(pro && pro.fullSets);
    var common = 'every set stops with at least 1–2 reps left (never close to failure), the main lifts use 8–12 reps instead of heavy 5–8 rep sets'
      + (full ? ' (you chose full sets at your own risk, so main lifts go back to 4–5 sets)' : ' and main lifts are capped at ' + LIMIT_SETS + ' sets');
    var text = reason === 'health'
      ? 'You answered yes on the health screen, so PRO\'s hardest training is switched off until your doctor clears you: ' + common + ', and cardio stays steady with no hard intervals. Your PRO calories and protein still apply. Once your doctor says you are clear, change your answer under Plan → Edit my details → Health check.'
      : reason === 'pregnant'
        ? 'Pregnant or breastfeeding, so PRO training runs at normal effort: ' + common + ', and cardio stays steady with no hard intervals. Calories stay at maintenance. Check your training with your doctor or midwife.'
        : 'Under 18, so PRO training runs at normal effort: ' + common + '. Calories stay at maintenance. Learn each lift with a coach or PE teacher before adding weight.';
    return { reason: reason, title: 'PRO effort is limited', text: text, maxSets: full ? null : LIMIT_SETS, canOverride: canOverride, fullSets: full };
  }
  // Shown before an adult switches full sets back on (owner decision 2026-12-14). ACOG 804 warning signs for pregnancy.
  function fullSetsDisclaimer(reason) {
    return 'OMGym is not medical advice. Your answers mean a doctor' + (reason === 'pregnant' ? ' or midwife' : '') + ' should clear you before harder training, so the plan caps main lifts at ' + LIMIT_SETS + ' sets. Turning on full sets adds sets back (4–5 per main lift); reps and effort stay limited. You choose this at your own risk. Stop and get medical help if you feel chest pain, dizziness or faintness, or unusual shortness of breath'
      + (reason === 'pregnant' ? ', or have bleeding, fluid leaking, regular painful contractions, or calf pain or swelling.' : '.');
  }
  function repsFor(e, exp, pro, limited) {
    if (e.kind === 't') return e.id === 'deadbug' || e.id === 'birddog' ? '8 / side' : '30–40 s';
    if (e.kind === 'm') return '30–40 m';
    if (pro && limited) return e.kind === 'a' ? '10–15' : '8–12';
    if (pro) return e.kind === 'a' ? '10–15' : (pro.phase === 'cut' ? '5–8' : '6–10');
    if (e.kind === 'a') return '12–15';
    return exp === 'advanced' ? '6–10' : exp === 'intermediate' ? '8–12' : '10–12';
  }
  // PRO top set + back-off sets (added 2026-12-25, PRO training upgrades, last part). On healthy PRO lifting days the
  // session's first main lift starts with one heavier top set at the low end of the reps, then the other sets are
  // back-off sets about 10% lighter for the rest of the range (the first loadable lift in TOP_OK if the first is a swing
  // or bodyweight move). Same sets, same time, same weekly volume.
  // Rodriguez, Hanney, Kolber, Cheatham. Utility of back-off sets: an overview. Strength Cond J 2021;43(5):65-76 (a heavy
  // set, then planned lighter sets keep the target reps and volume that a constant load would lose).
  // Androulakis-Korakakis et al. Front Sports Act Living 2021;3:713655 (a heavy top set plus back-off sets gave more
  // strength than the top set alone in powerlifters; back-offs were lighter and easier). Angleri 2017 (Eur J Appl Physiol
  // 117:359-369): changing the load across sets (pyramid) gave the same muscle and strength as constant load when volume
  // matched, so this is about strength practice and variety, not more muscle. Off in deload weeks, on cardio style and
  // conditioning days, and whenever PRO effort is limited (health screen, pregnancy, under 18). Needs 3+ sets.
  // Only loadable lifts that are safe to work heavy for 5–8 reps get a top set: no swings (ballistic), bodyweight moves,
  // assisted pull-ups (the load is assistance) or single-leg balance lifts.
  var TOP_OK = ['bbsquat', 'goblet', 'legpress', 'bbrdl', 'dbrdl', 'hipthrust', 'bench', 'dbbench', 'floorpress', 'cablerow', 'dbrow', 'dbpress', 'landmine', 'pulldown'];
  var BACKOFF_PCT = 90;
  function topSetPlan(pro, phase) {
    var cut = pro && pro.phase === 'cut';
    return { reps: cut ? '5–6' : '6–8', rir: phase.rir, backReps: cut ? '7–8' : '8–10', backRir: phase.name === 'Push' ? '1–2' : '2', backPct: BACKOFF_PCT };
  }
  function markTopSet(items, on, pro, phase, p) {
    items.forEach(function (it) { delete it.top; });
    if (!on || (p && p.equipment === 'bodyweight')) return null; // nothing to load
    var lead = items.filter(function (it) { return it.ex.kind === 'c' && !it.arm && TOP_OK.indexOf(it.ex.id) >= 0 && it.sets >= 3; })[0];
    if (!lead) return null;
    lead.top = topSetPlan(pro, phase);
    return lead;
  }
  function backoffLoad(w, u) {
    var step = u === 'lb' ? 5 : 2.5, b = Math.round(w * BACKOFF_PCT / 100 / step) * step;
    if (b >= w) b = w - step;
    return b > 0 ? b : null;
  }
  // Next-session weight from the last logged weight (added 2026-11-27).
  // ACSM 2009 progression position stand: add 2–10% when every set reaches the top of the reps;
  // here 2.5% for upper-body and 5% for lower-body lifts, at least one small plate step (2.5 kg / 5 lb).
  // When that step is more than 10% (light dumbbells), add reps first (Plotkin 2022: adding reps grows muscle as well as adding load).
  // Deload weeks use the phase's own number (80%, PRO 75%). Nothing here changes calories or targets.
  var LOWER_PATTERNS = ['squat', 'hinge', 'lunge', 'glute'];
  function parseLoad(v, unit) {
    var m = String(v == null ? '' : v).match(/(\d+(?:[.,]\d+)?)\s*(kg|kgs|kilos?|lb|lbs|pounds?)?/i);
    if (!m) return null;
    var w = parseFloat(m[1].replace(',', '.'));
    if (!(w > 0) || w > 1000) return null;
    var u = m[2] ? (/^k/i.test(m[2]) ? 'kg' : 'lb') : (unit === 'lb' ? 'lb' : 'kg');
    return { w: w, u: u };
  }
  function fmtLoad(w, u) { return (Math.round(w * 10) / 10).toString() + ' ' + u; }
  function topReps(reps) { var m = String(reps || '').match(/(\d+)\s*(?:–|-)\s*(\d+)/); return m ? +m[2] : null; }
  // o: { ex, last: {v, d}, prev: {v, d} | null, unit: 'kg' | 'lb', deload: bool (this session), lastDeload: bool,
  //      setsDone: number | null, setsPlanned: number | null, reps: '8–12', pro: bool }
  function nextLoad(o) {
    var r = nextLoad0(o && o.top ? Object.assign({}, o, { reps: o.top.reps }) : o);
    if (!r || !o.top || r.kind === 'deload') return r;
    var b = backoffLoad(r.w, r.u);
    r.text = 'Top set: ' + r.text.charAt(0).toLowerCase() + r.text.slice(1) + (b ? ' Back-off sets: about ' + fmtLoad(b, r.u) + '.' : '');
    r.back = b;
    return r;
  }
  function nextLoad0(o) {
    if (!o || !o.ex || !o.last || (o.ex.kind !== 'c' && o.ex.kind !== 'a')) return null;
    var L = parseLoad(o.last.v, o.unit); if (!L) return null;
    var step = L.u === 'lb' ? 5 : 2.5, was = fmtLoad(L.w, L.u);
    if (o.deload) {
      var pct = o.pro ? 0.75 : 0.8, dw = Math.round(L.w * pct / step) * step;
      if (dw <= 0 || dw >= L.w) return { kind: 'deload', w: L.w, u: L.u, text: 'Lighter week: keep ' + was + ' but do fewer sets and stop well short of failure.' };
      return { kind: 'deload', w: dw, u: L.u, text: 'Lighter week: about ' + fmtLoad(dw, L.u) + ' (' + Math.round(pct * 100) + '% of your last ' + was + ').' };
    }
    if (o.lastDeload) {
      var P0 = o.prev ? parseLoad(o.prev.v, o.unit) : null;
      if (P0 && P0.u === L.u && P0.w > L.w) return { kind: 'back', w: P0.w, u: P0.u, text: 'Back to your usual weight: ' + fmtLoad(P0.w, P0.u) + ' (last week was the lighter deload week).' };
      return { kind: 'same', w: L.w, u: L.u, text: 'Last time was the lighter week. Go back to the weight you used before it.' };
    }
    if (o.setsDone != null && o.setsPlanned && o.setsDone < o.setsPlanned) {
      return { kind: 'same', w: L.w, u: L.u, text: 'Stay at ' + was + ' until you finish all ' + o.setsPlanned + ' sets.' };
    }
    var lower = o.ex.patterns.some(function (p) { return LOWER_PATTERNS.indexOf(p) >= 0; });
    var up = Math.round(L.w * (lower ? 1.05 : 1.025) / step) * step;
    if (up - L.w < 0.02 * L.w - 1e-9) up += step; // ACSM: at least 2%
    up = Math.max(L.w + step, up);
    var top = topReps(o.reps), repTxt = top ? top + ' reps' : 'the top of the reps';
    if ((up - L.w) / L.w > 0.10) {
      return { kind: 'reps', w: L.w, u: L.u, text: 'Stay at ' + was + ' and add a rep or two each time. Move up to ' + fmtLoad(up, L.u) + ' once every set reaches ' + repTxt + ' with good form.' };
    }
    return { kind: 'up', w: up, u: L.u, text: 'Try ' + fmtLoad(up, L.u) + ' if every set reached ' + repTxt + ' last time. If not, stay at ' + was + '.' };
  }

  function restFor(e, exp) {
    if (e.kind === 't' || e.kind === 'm') return 30;
    if (e.kind === 'a') return 60;
    return exp === 'beginner' ? 75 : 90;
  }
  function exSeconds(item) {
    var work = (item.ex.kind === 't' || item.ex.kind === 'm') ? 40 : 45;
    return item.sets * (work + item.rest) + 45;
  }

  // which session (if any) falls on a date
  function sessionFor(dateStr, p, startDate) {
    var days = (p.days || []).slice().sort();
    var wd = weekday(dateStr);
    var idx = days.indexOf(wd);
    if (idx < 0) return null;
    var split = SPLITS[Math.min(7, Math.max(1, days.length))];
    var key = split[idx % split.length];
    if (p.style === 'cardio' && days.length >= 3 && idx % 2 === 1) key = 'COND';
    var week = Math.max(0, Math.floor((dayNum(dateStr) - dayNum(startDate || dateStr)) / 7));
    var cycle = Math.floor(week / 6);
    // second half of 6-day splits uses alternate exercise picks
    var altShift = (days.length >= 6 && idx >= 3) ? 1 : 0;
    return { key: key, week: week, cycle: cycle, altShift: altShift, indexInWeek: idx };
  }

  // PRO rest days (added 2026-12-04, PRO training upgrades): an easy walk plus a 20-minute mobility routine.
  // ACSM (Garber et al. 2011 position stand; ACSM Guidelines 11th ed.): stretch the major muscle groups 2–3+ days a week,
  // hold 10–30 s to mild tightness, 2–4 times, about 60 s in total per muscle group. Here: 2 × 30 s a side.
  // Injuries swap a stretch for a gentler one; the health-screen caution keeps everything easy. No calorie or target change.
  function proRestDay(p, caution) {
    var inj = p.injuries || [];
    var knee = inj.indexOf('knees') >= 0, shoulder = inj.indexOf('shoulders') >= 0, back = inj.indexOf('back') >= 0;
    var warm = ['Cat-cow ×10, slow' + (back ? ', small pain-free range' : ''), '90/90 hip switches ×8 / side'];
    var holds = [
      knee ? 'Standing hip-flexor stretch (back foot on a step, tuck your hips) 2 × 30 s / side' : 'Half-kneeling hip-flexor stretch (pad under the knee) 2 × 30 s / side',
      back ? 'Lying hamstring stretch with a towel round the foot 2 × 30 s / side' : 'Standing hamstring stretch, heel on a low step, hinge at the hips 2 × 30 s / side',
      'Lying figure-4 glute stretch 2 × 30 s / side',
      'Wall calf stretch, back knee straight 2 × 30 s / side',
      shoulder ? 'Open book on your side (upper back rotation) ×8 / side, only as far as it is pain-free' : 'Doorway chest stretch, elbows at shoulder height 2 × 30 s',
      shoulder ? 'Gentle neck and upper-back roll-downs ×8' : 'Child\'s pose with arms reaching forward (lats) 2 × 30 s',
      'Thoracic rotations on all fours ×8 / side'
    ];
    return {
      rest: true, pro: true, title: 'PRO recovery day', minutes: 45, caution: !!caution,
      note: 'Recovery is when the hard sets turn into muscle. Stretch to mild tightness, never pain, and breathe slowly. Holding each stretch 30 s twice a side gives each muscle about 60 s, as the American College of Sports Medicine advises.' + (caution ? ' Keep the walk easy until your doctor clears you.' : ''),
      blocks: [
        { title: 'Walk', minutes: 25, lines: ['20–30 min easy walk at a pace where you can still talk. Aim for 7,000–8,000 steps across the day.'] },
        { title: 'Mobility warm-up', minutes: 3, lines: warm },
        { title: 'PRO stretch routine', minutes: 17, lines: holds }
      ]
    };
  }

  function buildWorkout(dateStr, p, startDate, caution, pro, noArms, plainOnly) { // noArms: tests only; plainOnly: internal (focus check)
    pro = proPlanOk(pro) ? pro : null;
    var s = sessionFor(dateStr, p, startDate);
    if (!s) {
      if (pro) return proRestDay(p, caution);
      return {
        rest: true, title: 'Active recovery', minutes: 45,
        blocks: [
          { title: 'Walk', minutes: 35, lines: ['30–45 min walk at a pace where you can still talk. Aim for 7,000–8,000 steps across the day.'] },
          { title: 'Mobility', minutes: 10, lines: ['Cat-cow ×10', '90/90 hip switches ×8 / side', 'Thoracic rotations ×8 / side', 'Calf and hip-flexor stretch 30 s / side'] }
        ]
      };
    }
    var exp = pro ? 'advanced' : (p.experience || 'beginner');
    var tpl = SESS[s.key];
    var limit = pro ? proEffortLimit(p, caution, pro) : null;
    var cMax = limit && limit.maxSets ? limit.maxSets : 5;
    var phase = pro && !limit ? proPhaseFor(s.week) : phaseFor(s.week);
    var budgetMain, finisherMin = 0;
    var style = p.style || 'mix';
    if (tpl.cond) { budgetMain = 8 * 60; finisherMin = 26; }
    else if (style === 'weights') { budgetMain = 34 * 60; }
    else if (style === 'cardio') { budgetMain = 22 * 60; finisherMin = 12; }
    else { budgetMain = 25 * 60; finisherMin = 9; }

    var baseC = exp === 'advanced' ? 4 : exp === 'intermediate' ? 3 : (s.week < 2 ? 2 : 3);
    var used = {};
    var items = [];
    tpl.slots.forEach(function (sl, i) {
      var list = candidates(sl[0], p).filter(function (e) { return !used[e.id]; });
      if (!list.length) list = candidates('core', p).filter(function (e) { return !used[e.id]; });
      if (!list.length) return;
      var e = list[(s.cycle + sl[1] + s.altShift) % list.length];
      used[e.id] = 1;
      var sets = e.kind === 'c' ? baseC + phase.addSet : (e.kind === 'a' ? 3 : 2) + (phase.deload ? -1 : 0);
      sets = Math.max(phase.deload ? 1 : 2, Math.min(e.kind === 'c' ? cMax : 5, sets));
      items.push({ ex: e, sets: sets, reps: repsFor(e, exp, pro, !!limit), rest: restFor(e, exp), rir: phase.rir });
    });
    // PRO lagging-muscle focus (added 2026-12-18): the focus muscle's main lift moves to the front and gets one more set.
    var focus = pro && !tpl.cond ? proFocus(pro) : null, focusIt = null;
    if (focus && FOCUS_PATTERNS[focus][0] !== 'bi' && FOCUS_PATTERNS[focus][0] !== 'tri') {
      FOCUS_PATTERNS[focus].some(function (pt) {
        focusIt = items.filter(function (it) { return it.ex.kind === 'c' && it.ex.patterns.indexOf(pt) >= 0; })[0] || null;
        return !!focusIt;
      });
      if (focusIt) {
        items.splice(items.indexOf(focusIt), 1); items.unshift(focusIt);
        focusIt.focus = true;
        if (!phase.deload) focusIt.sets = Math.min(cMax, focusIt.sets + 1);
      }
    }
    // PRO supersets (added 2026-12-18, PRO training upgrades): main lifts for different muscles are paired, push with pull
    // first, then upper with lower. One set of each back to back, then the usual rest. Zhang 2025 (Sports Med 55:953-975,
    // meta-analysis): similar strength and hypertrophy to traditional sets in less time; agonist-antagonist pairs keep
    // volume best; effort feels harder, so supersets stay off when PRO effort is limited (health screen, pregnancy, under 18).
    // Iversen 2021 (Sports Med 51:2079-2095): supersets of different muscles take about half the time. The focus lift stays
    // on its own with full rest. Paired lifts always keep the same number of sets.
    var superOn = !!(pro && !limit && !tpl.cond && style !== 'cardio');
    var pairN = 0;
    if (superOn) {
      var grp = function (e) { return e.patterns.some(function (pt) { return /^push_/.test(pt); }) ? 'push' : e.patterns.some(function (pt) { return /^pull_/.test(pt); }) ? 'pull' : 'lower'; };
      var free = items.filter(function (it) { return it.ex.kind === 'c'; }); // the focus lift is first, so it leads its pair
      var pp = function (x, y) { return (x === 'push' && y === 'pull') || (x === 'pull' && y === 'push'); };
      var ul = function (x, y) { return (x === 'lower') !== (y === 'lower'); };
      // lower days: a knee-dominant lift (squat, lunge) with a hip-dominant one (hinge, glute), never two lifts that both
      // load the lower back (the exercises marked to avoid with a sore back)
      var side = function (e) { return e.patterns.some(function (pt) { return pt === 'squat' || pt === 'lunge'; }) ? 'knee' : 'hip'; };
      // plan pairs without changing anything; push-with-pull first, but if pairing upper with lower makes more pairs
      // (full-body days), use that
      var plan = function (rules) {
        var taken = [], out = [];
        rules.forEach(function (ok) {
          free.forEach(function (a) {
            if (taken.indexOf(a) >= 0) return;
            var b = free.filter(function (x) { return x !== a && taken.indexOf(x) < 0 && ok(grp(a.ex), grp(x.ex), a.ex, x.ex); })[0];
            if (b) { taken.push(a, b); out.push([a, b]); }
          });
        });
        return out;
      };
      var kh = function (x, y, ea, eb) { return x === 'lower' && y === 'lower' && side(ea) !== side(eb) && !(ea.avoid.indexOf('b') >= 0 && eb.avoid.indexOf('b') >= 0); };
      var pa = plan([pp, ul, kh]), pb = plan([ul, kh]);
      (pb.length > pa.length ? pb : pa).forEach(function (pr) {
        var a = pr[0], b = pr[1];
        a.pair = b.pair = ++pairN;
        items.splice(items.indexOf(b), 1); items.splice(items.indexOf(a) + 1, 0, b);
        var n = Math.min(a.sets, b.sets); a.sets = b.sets = n;
        a.rest = 0; a.superset = b.superset = true;
        b.rest = Math.max(60, 120 - 45); // each muscle still rests about 2 minutes between its own sets (Iversen 2021: 2+ min for trained lifters)
      });
    }
    function partner(it) { return it.pair ? items.filter(function (x) { return x !== it && x.pair === it.pair; })[0] : null; }
    function bump(it, d) { it.sets += d; var q = partner(it); if (q) q.sets = it.sets; }
    // circuit format for cardio style: shorter rests
    if (style === 'cardio' && !tpl.cond) items.forEach(function (it) { it.rest = Math.min(it.rest, 30); it.circuit = true; });

    function total() { return items.reduce(function (a, it) { return a + exSeconds(it); }, 0); }
    var guard = 0;
    while (total() > budgetMain && guard++ < 40) {
      var cand = items.filter(function (it) { return it.ex.kind !== 'c' && it.sets > 2; });
      if (!cand.length) cand = items.filter(function (it) { return it.sets > 2 && it !== focusIt && !(focusIt && it.pair && it.pair === focusIt.pair); });
      if (!cand.length) cand = items.filter(function (it) { return it.sets > 2; });
      if (!cand.length) { if (items.length > 3) { items.pop(); continue; } break; }
      bump(cand.sort(function (a, b) { return b.sets - a.sets; })[0], -1);
    }
    // focus lift keeps one set more than the other main lifts; on a tight mixed or cardio day it may take 2 minutes
    // from the finisher (the person chose to prioritise that muscle)
    if (focusIt && !phase.deload) {
      var others = items.filter(function (it) { return it.ex.kind === 'c' && it !== focusIt && !(it.pair && it.pair === focusIt.pair); });
      var want = Math.min(cMax, (others.length ? Math.max.apply(null, others.map(function (it) { return it.sets; })) : focusIt.sets - 1) + 1);
      if (focusIt.sets < want) {
        var was = focusIt.sets; bump(focusIt, want - was);
        if (total() <= budgetMain) { /* fits */ }
        else if (finisherMin >= 9 && total() <= budgetMain + 120) { budgetMain += 120; finisherMin -= 2; }
        else bump(focusIt, was - focusIt.sets);
      }
    }
    var arms = armWork();
    guard = 0;
    var cap = Math.min(exp === 'beginner' ? 4 : 5, cMax);
    var noRoom = [];
    while (total() < budgetMain - 150 && guard++ < 20 && !phase.deload) {
      var c2 = items.filter(function (it) { return it.ex.kind === 'c' && it.sets < cap && noRoom.indexOf(it) < 0; });
      if (!c2.length) break;
      var pick = c2.sort(function (a, b) { return a.sets - b.sets; })[0];
      if (focusIt && c2.indexOf(focusIt) >= 0 && focusIt.sets <= pick.sets) pick = focusIt;
      bump(pick, 1);
      if (total() > budgetMain) {
        bump(pick, -1);
        if (!superOn) break; // unchanged for plans without supersets
        noRoom.push(pick); if (partner(pick)) noRoom.push(partner(pick)); // a pair needs two sets' time; a single lift may still fit
      }
    }
    // spare time after the extra compound sets: arm work can go to 3 sets
    arms.forEach(function (it) { if (!phase.deload && it.sets < 3 && total() + (45 + it.rest) <= budgetMain) it.sets++; });
    // fill spare time with accessory work (mostly matters for weights-only sessions)
    var FILL = ['glute', 'delt', 'core', 'carry', 'lunge', 'pull_h', 'push_h', 'core'];
    // with a focus muscle, spare time goes to that muscle first (only patterns the day already trains, so a Push day
    // never gets a leg exercise); arm focus uses the arm work below instead
    var focusFill = focus && focusIt ? FOCUS_PATTERNS[focus].filter(function (pt) { return tpl.slots.some(function (sl) { return sl[0] === pt; }) || pt === 'glute' || pt === 'delt'; }) : [];
    if (focusFill.length) FILL = focusFill.concat(FILL);
    var fi = 0;
    while (total() < budgetMain - 240 && fi < FILL.length && items.length - arms.length < 8 && !tpl.cond) {
      var fl = candidates(FILL[fi], p).filter(function (e) { return !used[e.id]; });
      fi++;
      if (!fl.length) continue;
      var fe = fl[(s.cycle + fi) % fl.length]; used[fe.id] = 1;
      var fFocus = fi <= focusFill.length;
      var fit = { ex: fe, sets: phase.deload ? 2 : (fe.kind === 'c' ? 3 : (fe.kind === 'a' ? 3 : 2)), reps: repsFor(fe, exp, pro, !!limit), rest: style === 'cardio' ? 30 : restFor(fe, exp), rir: phase.rir, circuit: style === 'cardio', fill: true, focus: fFocus || undefined };
      if (fe.kind === 'c') { fit.reps = '10–15'; fit.rest = Math.min(fit.rest, 60); }
      items.push(fit);
      while (total() > budgetMain + 30 && fit.sets > 1) fit.sets--;
      if (total() > budgetMain + 30) { items.pop(); break; }
    }
    // Arm isolation (biceps, triceps). Compound lifts come first and keep their sets; arm work only uses the
    // time that is left. Upper-only days may give the core slot's time to arms (core is trained on the other days).
    // Beginners: at most 1, optional. Intermediate and up: 1 biceps + 1 triceps. PRO: done as a superset.
    function armWork() {
      var upperOnly = !tpl.slots.some(function (sl) { return /^(squat|hinge|lunge)$/.test(sl[0]); }); // a glute accessory (Pull day) still counts as upper
      var hasUpper = tpl.slots.some(function (sl) { return /^(push|pull)_/.test(sl[0]); });
      if (tpl.cond || !hasUpper || noArms) return [];
      var beginner = exp === 'beginner';
      // push days start with triceps, pull days with biceps; A and B days swap, and they swap again each week,
      // so when only one fits, a week still gets both
      var triFirst = s.key === 'PUSH' ? true : s.key === 'PULL' ? false : ((/_B$/.test(s.key) ? 1 : 0) + s.week) % 2 === 1;
      var order = focus === 'Triceps' ? ['tri', 'bi'] : focus === 'Biceps' ? ['bi', 'tri'] : triFirst ? ['tri', 'bi'] : ['bi', 'tri'];
      var picks = [];
      order.forEach(function (pt) {
        var l = candidates(pt, p).filter(function (e) { return !used[e.id]; });
        if (l.length) picks.push(l[(s.cycle + s.altShift + Math.floor(s.indexInWeek / 2)) % l.length]);
      });
      if (beginner) picks = picks.slice(0, 1);
      if (!picks.length) return [];
      var circuit = style === 'cardio';
      var mk = function (e) { return { ex: e, sets: phase.deload ? 1 : 2, reps: '10–15', rest: circuit ? 30 : 60, rir: phase.rir, circuit: circuit, arm: true, optional: beginner || undefined }; };
      var snapshot = items.slice();
      var limit = budgetMain + 60; // may run the session to 46 min, never longer
      var tryAdd = function (list, superset) {
        var add = list.map(mk);
        if (superset && add.length === 2 && !circuit) { add[0].rest = 0; add[0].superset = add[1].superset = true; }
        items.push.apply(items, add);
        if (total() <= limit) return add;
        items.length = snapshot.length;
        return null;
      };
      var attempts = [];
      if (beginner) attempts.push([picks, false]);
      else {
        if (!pro) attempts.push([picks, false]);
        attempts.push([picks, true]);
      }
      var r = null, i;
      for (i = 0; i < attempts.length && !r; i++) r = tryAdd(attempts[i][0], attempts[i][1]);
      if (!r && upperOnly && !beginner) {
        // give the core slot's time to arm work on upper-only days
        var core = items.filter(function (it) { return it.ex.kind === 't'; })[0];
        if (core) {
          items.splice(items.indexOf(core), 1); snapshot = items.slice();
          for (i = 0; i < attempts.length && !r; i++) r = tryAdd(attempts[i][0], attempts[i][1]);
          if (!r) r = tryAdd(picks.slice(0, 1), false);
          if (!r) { items.push(core); snapshot = items.slice(); }
        }
      }
      if (!r && picks.length > 1) r = tryAdd(picks.slice(0, 1), false);
      // arm focus (owner OK 2026-12-18): on full-body and lower days with no room for arm work, the focus arm exercise
      // takes the core or carry slot's time, except on the week's first training day, so core is still trained weekly
      if (!r && (focus === 'Biceps' || focus === 'Triceps') && !beginner && s.indexInWeek > 0) {
        var slot = items.filter(function (it) { return it.ex.kind === 't' || it.ex.kind === 'm'; })[0];
        if (slot) {
          items.splice(items.indexOf(slot), 1); snapshot = items.slice();
          r = tryAdd(picks.slice(0, 1), false);
          if (r) r[0].swapped = slot.ex.kind === 'm' ? 'carry' : 'core';
          else { items.push(slot); snapshot = items.slice(); }
        }
      }
      if (r) r.forEach(function (it) { used[it.ex.id] = 1; if (focus && FOCUS_PATTERNS[focus][0] === it.ex.patterns[0]) it.focus = true; });
      return r || [];
    }
    // arm work goes last, after the compound lifts and any extra accessory work
    if (arms.length) items = items.filter(function (it) { return !it.arm; }).concat(arms);
    var mainMin = Math.round(total() / 60);
    var blocks = [];
    blocks.push({ title: 'Warm-up', minutes: 6, lines: ['3 min brisk walk, skipping or easy bike', 'Leg swings ×10 / side, arm circles ×10, hip hinges ×10, inchworms ×5', '1–2 light ramp-up sets of your first exercise'] });
    if (tpl.cond) {
      var cnd = conditioning(p, caution, finisherMin);
      blocks.push({ title: cnd.name, minutes: finisherMin, lines: [cnd.detail], cond: true });
      blocks.push({ title: 'Core and carry', minutes: mainMin, items: items });
    } else {
      blocks.push({ title: style === 'cardio' ? 'Strength circuit' : 'Strength', minutes: mainMin, items: items, circuit: style === 'cardio' });
      if (finisherMin) { var c = conditioning(p, caution, finisherMin); blocks.push({ title: 'Finisher: ' + c.name.toLowerCase(), minutes: finisherMin, lines: [c.detail], cond: true }); }
    }
    blocks.push({ title: 'Cool-down', minutes: 5, lines: ['2–3 min easy walk with slow breathing', 'Stretch 30 s each: hip flexors, hamstrings, chest, upper back'] });
    var minutes = blocks.reduce(function (a, b) { return a + b.minutes; }, 0);
    // a focus must never cost the focus muscle sets this session (pairs and the extra set can crowd out its other
    // exercises); if it would, keep the plan without the focus and only move the focus lift to the front
    if (focus && !plainOnly) {
      var plain = buildWorkout(dateStr, p, startDate, caution, Object.assign({}, pro, { focus: null }), noArms, true);
      var pItems = [], pBlock = null;
      plain.blocks.forEach(function (b) { if (b.items && !pBlock) { pBlock = b; pItems = b.items; } });
      if (focusSets(pItems, focus) > focusSets(items, focus)) {
        var lead = null;
        if (FOCUS_PATTERNS[focus][0] !== 'bi' && FOCUS_PATTERNS[focus][0] !== 'tri') FOCUS_PATTERNS[focus].some(function (pt) { lead = pItems.filter(function (it) { return it.ex.kind === 'c' && it.ex.patterns.indexOf(pt) >= 0; })[0] || null; return !!lead; });
        if (lead) {
          var mate = lead.pair ? pItems.filter(function (x) { return x !== lead && x.pair === lead.pair; })[0] : null;
          var grpMove = [lead].concat(mate ? [mate] : []);
          if (mate && pItems.indexOf(mate) < pItems.indexOf(lead)) { mate.rest = lead.rest; lead.rest = 0; } // focus lift leads its pair
          var rest = pItems.filter(function (x) { return grpMove.indexOf(x) < 0; });
          pBlock.items = grpMove.concat(rest);
          lead.focus = true;
          plain.focus = focus;
          var tp = markTopSet(pBlock.items, !!(pro && !limit && !phase.deload && !tpl.cond && style !== 'cardio'), pro, phase, p);
          plain.topSet = tp ? tp.ex.id : null;
        }
        return plain;
      }
    }
    var topOn = !!(pro && !limit && !phase.deload && !tpl.cond && style !== 'cardio');
    var topIt = markTopSet(items, topOn, pro, phase, p);
    var focusHere = items.some(function (it) { return it.focus; });
    return { rest: false, topSet: topIt ? topIt.ex.id : null, key: s.key, title: tpl.name, week: s.week + 1, phase: phase, minutes: minutes, blocks: blocks, caution: !!caution, pro: !!pro, limit: limit, focus: focusHere ? focus : null };
  }
  // Hard sets per muscle group over one week (ACSM 2026: about 10+ sets per muscle a week for growth).
  var MUSCLES = { squat: ['Quads'], lunge: ['Quads', 'Glutes'], hinge: ['Hamstrings', 'Glutes'], glute: ['Glutes'], push_h: ['Chest', 'Triceps'], push_v: ['Shoulders', 'Triceps'], delt: ['Shoulders'], pull_h: ['Back', 'Biceps'], pull_v: ['Back', 'Biceps'], bi: ['Biceps'], tri: ['Triceps'] };
  function focusSets(items, m) { return items.reduce(function (a, it) { return a + (it.ex.patterns.some(function (pt) { return (MUSCLES[pt] || []).indexOf(m) >= 0; }) ? it.sets : 0); }, 0); }
  var MUSCLE_ORDER = ['Chest', 'Back', 'Shoulders', 'Quads', 'Hamstrings', 'Glutes', 'Biceps', 'Triceps'];
  function weeklyVolume(mondayStr, p, startDate, caution, pro) {
    var out = {}; MUSCLE_ORDER.forEach(function (m) { out[m] = 0; });
    for (var i = 0; i < 7; i++) {
      var w = buildWorkout(addDays(mondayStr, i), p, startDate, caution, pro);
      if (w.rest) continue;
      w.blocks.forEach(function (b) { (b.items || []).forEach(function (it) {
        var seen = {};
        it.ex.patterns.forEach(function (pt) { (MUSCLES[pt] || []).forEach(function (m) { if (!seen[m]) { seen[m] = 1; out[m] += it.sets; } }); });
      }); });
    }
    return MUSCLE_ORDER.map(function (m) { return { muscle: m, sets: out[m] }; });
  }

  /* ---------- foods ---------- */
  // per 100 g edible portion: kcal, protein, carbs, fat; y = edible yield from purchased weight; tags for diet filters
  var ING = {
    rice: { name: 'Rice, white (uncooked)', short: 'rice', k: 365, p: 7.1, c: 80, f: 0.7, y: 1, grp: 'Starches', cup: 185 },
    oats: { name: 'Rolled oats', short: 'oats', k: 379, p: 13.2, c: 67.7, f: 6.5, y: 1, grp: 'Starches', cup: 80 },
    cornmeal: { name: 'Cornmeal', short: 'cornmeal', k: 366, p: 7.5, c: 78, f: 2, y: 1, grp: 'Starches', cup: 150 },
    flour: { name: 'Flour (for dumplings)', k: 364, p: 10.3, c: 76, f: 1, y: 1, grp: 'Starches', cup: 125, tags: ['gluten'] },
    bread: { name: 'Hard dough bread, sliced', short: 'hard dough bread', k: 266, p: 8.9, c: 49, f: 3.3, y: 1, grp: 'Starches', slice: 40, tags: ['gluten'] },
    sweetpot: { name: 'Sweet potato', short: 'sweet potato', k: 86, p: 1.6, c: 20, f: 0.1, y: 0.85, grp: 'Ground provisions' },
    yam: { name: 'Yellow yam', short: 'yellow yam', k: 118, p: 1.5, c: 28, f: 0.2, y: 0.85, grp: 'Ground provisions' },
    gbanana: { name: 'Green banana', short: 'green banana', k: 89, p: 1.1, c: 23, f: 0.3, y: 0.65, grp: 'Ground provisions' },
    ipotato: { name: 'Irish potato', short: 'potatoes', k: 77, p: 2, c: 17, f: 0.1, y: 0.9, grp: 'Ground provisions' },
    redpeas: { name: 'Red peas (dry kidney beans)', short: 'red peas', k: 333, p: 24, c: 60, f: 0.8, y: 1, grp: 'Proteins', cup: 185 },
    broadbeans: { name: 'Broad beans (tin)', short: 'broad beans', k: 71, p: 5.5, c: 12.4, f: 0.2, y: 1, grp: 'Proteins' },
    chicken: { name: 'Chicken (bone-in, skin off)', short: 'chicken', k: 121, p: 21, c: 0, f: 4, y: 0.6, grp: 'Proteins', tags: ['meat'] },
    egg: { name: 'Eggs', short: 'egg', k: 143, p: 12.6, c: 0.7, f: 9.5, y: 1, grp: 'Proteins', each: 50, tags: ['egg'] },
    mackerel: { name: 'Mackerel in tomato sauce (tin)', short: 'mackerel', k: 158, p: 14.5, c: 2, f: 10, y: 1, grp: 'Proteins', tags: ['fish'] },
    sardines: { name: 'Sardines in oil (tin)', short: 'sardines', k: 208, p: 24.6, c: 0, f: 11.5, y: 1, grp: 'Proteins', tags: ['fish'] },
    tuna: { name: 'Tuna (tin)', short: 'tuna', k: 116, p: 25.5, c: 0, f: 0.8, y: 1, grp: 'Proteins', tags: ['fish'] },
    pb: { name: 'Peanut butter', k: 588, p: 25, c: 20, f: 50, y: 1, grp: 'Pantry', tbsp: 16, tags: ['peanut'] },
    oil: { name: 'Vegetable oil', k: 884, p: 0, c: 0, f: 100, y: 1, grp: 'Pantry', tbsp: 13.6 },
    milk: { name: 'Milk, whole', short: 'milk', k: 61, p: 3.2, c: 4.8, f: 3.3, y: 1, grp: 'Pantry', cup: 244, tags: ['dairy'] },
    callaloo: { name: 'Callaloo', short: 'callaloo', k: 23, p: 2.5, c: 4, f: 0.3, y: 0.7, grp: 'Vegetables & fruit' },
    cabbage: { name: 'Cabbage', short: 'cabbage', k: 25, p: 1.3, c: 5.8, f: 0.1, y: 0.9, grp: 'Vegetables & fruit' },
    carrot: { name: 'Carrot', short: 'carrot', k: 41, p: 0.9, c: 9.6, f: 0.2, y: 0.9, grp: 'Vegetables & fruit' },
    tomato: { name: 'Tomato', k: 18, p: 0.9, c: 3.9, f: 0.2, y: 1, grp: 'Vegetables & fruit' },
    onion: { name: 'Onion', k: 40, p: 1.1, c: 9.3, f: 0.1, y: 0.9, grp: 'Vegetables & fruit' },
    scallion: { name: 'Escallion', k: 32, p: 1.8, c: 7.3, f: 0.2, y: 0.9, grp: 'Vegetables & fruit' },
    pumpkin: { name: 'Pumpkin', short: 'pumpkin', k: 26, p: 1, c: 6.5, f: 0.1, y: 0.75, grp: 'Vegetables & fruit' },
    rbanana: { name: 'Ripe banana', short: 'banana', k: 89, p: 1.1, c: 23, f: 0.3, y: 0.65, grp: 'Vegetables & fruit', each: 100 },
    // added 2026-10-23 for budget levels and US dishes (USDA FoodData Central values)
    greekyog: { name: 'Greek yogurt, plain nonfat', short: 'Greek yogurt', k: 59, p: 10.3, c: 3.6, f: 0.4, y: 1, grp: 'Proteins', cup: 245, tags: ['dairy'] },
    cottage: { name: 'Cottage cheese, low-fat', short: 'cottage cheese', k: 81, p: 10.5, c: 4.8, f: 2.3, y: 1, grp: 'Proteins', cup: 225, tags: ['dairy'] },
    whey: { name: 'Whey protein powder', short: 'whey', k: 387, p: 77, c: 9.7, f: 4.8, y: 1, grp: 'Proteins', scoop: 31, tags: ['dairy'] },
    chickbreast: { name: 'Chicken breast, boneless skinless', short: 'chicken breast', k: 120, p: 22.5, c: 0, f: 2.6, y: 1, grp: 'Proteins', tags: ['meat'] },
    beef: { name: 'Lean beef mince (90%+ lean)', short: 'beef', k: 176, p: 20, c: 0, f: 10, y: 1, grp: 'Proteins', tags: ['meat'] },
    turkey: { name: 'Ground turkey (93% lean)', short: 'turkey', k: 150, p: 18.7, c: 0, f: 8.3, y: 1, grp: 'Proteins', tags: ['meat'] },
    salmon: { name: 'Salmon fillet', short: 'salmon', k: 208, p: 20.4, c: 0, f: 13.4, y: 1, grp: 'Proteins', tags: ['fish'] },
    pasta: { name: 'Pasta (dry)', short: 'pasta', k: 371, p: 13, c: 75, f: 1.5, y: 1, grp: 'Starches', tags: ['gluten'] },
    wwbread: { name: 'Whole-wheat bread, sliced', short: 'whole-wheat toast', k: 252, p: 12.4, c: 43, f: 3.5, y: 1, grp: 'Starches', slice: 32, tags: ['gluten'] },
    berries: { name: 'Mixed berries (frozen)', short: 'berries', k: 48, p: 0.7, c: 11.5, f: 0.3, y: 1, grp: 'Vegetables & fruit', cup: 140 },
    broccoli: { name: 'Broccoli (frozen)', short: 'broccoli', k: 28, p: 3, c: 5, f: 0.3, y: 1, grp: 'Vegetables & fruit' },
    mixveg: { name: 'Mixed vegetables (frozen)', short: 'mixed vegetables', k: 64, p: 3.3, c: 13, f: 0.5, y: 1, grp: 'Vegetables & fruit' },
    // added 2026-10-25 for vegetarian and vegan protein. Soya chunks: USDA FoodData Central "Soy flour, defatted" (FDC 174273; soya chunks/TVP are extruded defatted soy flour), weighed dry.
    // Chickpeas: USDA "Chickpeas, canned, drained, rinsed" (FDC 173801), per drained gram; a 400 g tin drains to about 240 g (y 0.6).
    soya: { name: 'Soya chunks (dry)', short: 'soya chunks', k: 327, p: 51.5, c: 33.9, f: 1.2, y: 1, grp: 'Proteins', dry: true, tags: ['soy'] },
    // added 2026-10-25 for "Build my own meal": USDA "Tortillas, ready-to-bake or -fry, flour, shelf stable" (FDC 167535); one 8-inch wrap is about 49 g
    tortilla: { name: 'Flour tortilla wraps', short: 'wrap', k: 297, p: 8, c: 49, f: 7.6, y: 1, grp: 'Starches', wrap: 49, tags: ['gluten'] },
    // added 2026-10-26 from the owner's list of everyday Jamaican foods (USDA FoodData Central SR Legacy, per 100 g)
    tofu: { name: 'Tofu, firm', short: 'tofu', k: 144, p: 17.3, c: 2.8, f: 8.7, y: 1, grp: 'Proteins', tags: ['soy'] }, // FDC 172475
    quinoa: { name: 'Quinoa (dry)', short: 'quinoa', k: 368, p: 14.1, c: 64.2, f: 6.1, y: 1, grp: 'Starches', cup: 170 }, // FDC 168874
    cornbeef: { name: 'Corned beef (tin)', short: 'corned beef', k: 250, p: 27.1, c: 0, f: 14.9, y: 1, grp: 'Proteins', tags: ['meat'] }, // FDC 170602
    liver: { name: 'Beef liver', short: 'liver', k: 135, p: 20.4, c: 3.9, f: 3.6, y: 1, grp: 'Proteins', tags: ['meat'] }, // FDC 169451
    kidney: { name: 'Cow kidney', short: 'kidney', k: 99, p: 17.4, c: 0.3, f: 3.1, y: 0.9, grp: 'Proteins', tags: ['meat'] }, // FDC 169449; trimmed of the core
    stewbeef: { name: 'Stew beef (boneless)', short: 'stew beef', k: 128, p: 21.8, c: 0.2, f: 4.5, y: 1, grp: 'Proteins', tags: ['meat'] }, // FDC 171206 beef chuck for stew
    fish: { name: 'Snapper (whole or sliced, for brown stew)', short: 'fish', k: 100, p: 20.5, c: 0, f: 1.3, y: 0.5, grp: 'Proteins', tags: ['fish'] }, // FDC 173698; about half a whole fish is edible
    sourdough: { name: 'Sourdough bread', short: 'sourdough', k: 272, p: 10.8, c: 51.9, f: 2.4, y: 1, grp: 'Starches', slice: 40, tags: ['gluten'] }, // FDC 172675
    lettuce: { name: 'Lettuce', short: 'lettuce', k: 15, p: 1.4, c: 2.9, f: 0.2, y: 0.85, grp: 'Vegetables & fruit' }, // FDC 169249
    cucumber: { name: 'Cucumber', short: 'cucumber', k: 15, p: 0.7, c: 3.6, f: 0.1, y: 0.95, grp: 'Vegetables & fruit' }, // FDC 168409
    chickpeas: { name: 'Chickpeas (tin)', short: 'chickpeas', k: 138, p: 7.04, c: 22.9, f: 2.47, y: 0.6, grp: 'Proteins', tin: 240 }
  };
  // Food budget levels. Each region marks pricier foods with tier 2 (Standard) or 3 (Premium); everything else is tier 1.
  // spread: how far above the cheapest protein (per gram of protein) the planner may rotate.
  var BUDGETS = {
    1: { key: 1, label: 'Budget', spread: 1.35, note: 'Local staples and the cheapest proteins.' },
    2: { key: 2, label: 'Standard', spread: 1.8, note: 'Adds lean cuts and a few pricier foods.' },
    3: { key: 3, label: 'Premium', spread: 3, note: 'Everything: Greek yogurt, cottage cheese, berries, whey, salmon and more.' }
  };
  // Foods people can tick under "Foods I buy" (the plan uses them whatever the budget level)
  var LIKEABLE = ['greekyog', 'cottage', 'berries', 'whey', 'chickbreast', 'beef', 'turkey', 'salmon', 'wwbread', 'pasta', 'broccoli', 'mixveg', 'oats', 'egg', 'tuna', 'soya', 'chickpeas', 'tofu', 'quinoa', 'sourdough', 'stewbeef', 'fish'];

  // Prices are quoted per pack, the way a supermarket sells it.
  // u = pack, g = grams in the pack, pr = pack price, weighed = sold by the pound at the counter,
  // store = where the price was seen, src = evidence, date, conf = survey | store | market | estimate
  var PRICES = {
    JM: {
      currency: 'JMD', symbol: 'J$', decimals: 0, label: 'Jamaica',
      stores: ['PriceSmart', 'Hi-Lo', 'Loshusan', 'Shoppers Fair', 'Another store'],
      items: {
        rice: { u: '2 kg bag', g: 2000, pr: 480, store: 'Kingston supermarkets incl. Hi-Lo', src: 'CAC survey: bulk white rice J$157–200/kg at 9 supermarkets incl. Hi-Lo Constant Spring; bagged price estimated from it. Jasmine rice costs more: Kendel 2 kg J$1,207 at Shoppers Fair (28 Oct 2026)', date: 'Jul 2026', conf: 'estimate' },
        oats: { u: '800 g bag (Foska)', g: 800, pr: 662, store: 'Loshusan', src: 'Loshusan Supermarket online. Shoppers Fair (28 Oct 2026): Foska 400 g J$321 + GCT, Quaker 1-minute 510 g J$581 + GCT, so the 800 g bag is the better buy', date: 'Oct 2026', conf: 'store' },
        cornmeal: { u: '400 g bag (Foska)', g: 400, pr: 169, store: 'Loshusan', src: 'Loshusan Supermarket online', date: 'Oct 2026', conf: 'store' },
        flour: { u: '1 kg bag (JF Mills)', g: 1000, pr: 369, store: 'Loshusan', src: 'Loshusan online J$368.58; CAC survey J$322–350', date: 'Oct 2026', conf: 'store' },
        bread: { u: '2 lb loaf (Holsum hard dough, sliced)', g: 907, pr: 580, store: 'Shoppers Fair (Mandeville)', src: 'Owner\'s shelf photo, Shoppers Fair: Holsum hard dough sliced 907 g J$580 (National natural bran 907 g J$590). CAC survey Jul 2026: National 2 lb J$560 at 9 outlets incl. Hi-Lo', date: '28 Oct 2026', conf: 'store' },
        sweetpot: { u: 'per lb, weighed', g: 454, pr: 400, weighed: true, store: 'Market', src: 'Observer Market Bag, Coronation Market', date: '11 Dec 2026', conf: 'market' },
        yam: { u: 'per lb, weighed', g: 454, pr: 500, weighed: true, store: 'Market', src: 'Observer Market Bag, Coronation Market', date: 'Aug 2026', conf: 'market' },
        gbanana: { u: 'per lb, weighed', g: 454, pr: 150, weighed: true, store: 'Market', src: 'Spanish Town Market J$400 a hand (about 1.4 kg), converted', date: 'Jul 2026', conf: 'market' },
        ipotato: { u: 'per lb, weighed', g: 454, pr: 350, weighed: true, store: 'Market', src: 'Observer Market Bag, Coronation Market', date: '11 Dec 2026', conf: 'market' },
        redpeas: { u: '1 lb bag', g: 454, pr: 650, store: 'Estimate', src: 'Online grocers J$250–882/lb; check your supermarket', date: 'Oct 2026', conf: 'estimate' },
        broadbeans: { u: '400 g tin (Lasco)', g: 400, pr: 290, store: 'Kingston supermarkets incl. Hi-Lo', src: 'CAC survey J$267–314', date: 'Jul 2026', conf: 'survey' },
        chicken: { u: 'whole frozen chicken (about 1.8 kg)', g: 1800, pr: 1710, store: 'Hi-Lo, Loshusan, PriceSmart and others', src: 'CAC survey J$849–1,033/kg (Jul 2026); agriculture ministry supermarket survey incl. Hi-Lo, Loshusan and PriceSmart J$849–950/kg', date: 'Jul 2026', conf: 'survey' },
        egg: { u: 'dozen, Grade A large', g: 600, pr: 950, store: 'Estimate', src: 'Price trackers J$617–854 earlier in 2026, plus inflation; check your supermarket', date: 'Oct 2026', conf: 'estimate' },
        mackerel: { u: '155 g tin (Grace)', g: 155, pr: 126, store: 'Shoppers Fair (Mandeville)', src: 'Owner\'s shelf photo, Shoppers Fair: Grace mackerel 155 g J$125.96 (classic and hot & spicy). CAC survey Jul 2026: J$120–144', date: '28 Oct 2026', conf: 'store' },
        sardines: { u: '106 g tin (Grace)', g: 106, pr: 211, store: 'Shoppers Fair (Mandeville)', src: 'Owner\'s shelf photo, Shoppers Fair: Grace sardines 106 g J$210.58 (with peppers in oil, or in water). CAC survey Jul 2026: J$211–242', date: '28 Oct 2026', conf: 'store' },
        tuna: { u: '142 g tin (Grace shredded light)', g: 142, pr: 223, store: 'Shoppers Fair (Mandeville)', src: 'Owner\'s shelf photo, Shoppers Fair: Grace shredded light tuna 142 g J$193.58 + GCT (about J$223). Grace chunk light 142 g J$283.44 + GCT (J$263.90 on special to 31 Oct); Brunswick 142 g J$277.24 + GCT', date: '28 Oct 2026', conf: 'store' },
        pb: { u: '40 oz jar (Members Select)', g: 1134, pr: 1273, store: 'Loshusan', src: 'Loshusan Supermarket online. Shoppers Fair (28 Oct 2026): Jif 16 oz J$770 + GCT, Skippy 426 g J$987 + GCT, so the big jar is cheaper per spoon', date: 'Oct 2026', conf: 'store' },
        oil: { u: '500 ml bottle (Lider)', g: 460, pr: 455, store: 'Kingston supermarkets incl. Hi-Lo', src: 'CAC survey J$431–477', date: 'Jul 2026', conf: 'survey' },
        milk: { u: '1 L carton', g: 1030, pr: 700, store: 'Estimate', src: 'Price guide, March 2026; check your supermarket', date: 'Mar 2026', conf: 'estimate' },
        callaloo: { u: '1 bundle (about 450 g)', g: 450, pr: 290, store: 'Estimate', src: 'MyVoice crop tracker J$638/kg retail', date: '13 Oct 2026', conf: 'estimate' },
        cabbage: { u: '1 head (about 1 kg)', g: 1000, pr: 900, store: 'Estimate', src: 'Reported J$500–1,400 a head in October (drought)', date: 'Oct 2026', conf: 'estimate' },
        carrot: { u: '1 lb bag', g: 454, pr: 350, store: 'Market', src: 'Observer Market Bag, Coronation Market J$350/lb', date: '11 Dec 2026', conf: 'market' },
        tomato: { u: 'per lb, weighed', g: 454, pr: 200, weighed: true, store: 'Market', src: 'Observer Market Bag, Coronation Market', date: '11 Dec 2026', conf: 'market' },
        onion: { u: '3 lb bag', g: 1361, pr: 600, store: 'Estimate', src: 'J$200/lb at Coronation Market (Observer Market Bag), converted', date: '11 Dec 2026', conf: 'estimate' },
        scallion: { u: '1 bundle (about 100 g)', g: 100, pr: 70, store: 'Estimate', src: 'J$300/lb at Coronation Market (Observer Market Bag), converted', date: '23 Oct 2026', conf: 'estimate' },
        pumpkin: { u: 'per lb, weighed', g: 454, pr: 200, weighed: true, store: 'Market', src: 'Observer Market Bag, Coronation Market', date: '11 Dec 2026', conf: 'market' },
        rbanana: { u: '1 hand (about 6, 700 g)', g: 700, pr: 500, store: 'Estimate', src: 'J$1,000 a dozen at Coronation Market, converted', date: 'Aug 2026', conf: 'estimate' },
        greekyog: { u: '1.13 kg tub (Chobani plain)', g: 1130, pr: 3100, tier: 3, store: 'JA Deals (online grocer)', src: 'JA Deals J$2,700 before GCT; usually at PriceSmart and the larger Hi-Lo and Loshusan stores', date: 'Oct 2026', conf: 'store' },
        cottage: { u: '16 oz tub (imported)', g: 454, pr: 1300, tier: 3, store: 'Estimate', src: 'No Jamaican shelf price found online; US price (US$2.87 for 24 oz) × import costs. Not every store stocks it: try PriceSmart or Hi-Lo', date: 'Oct 2026', conf: 'estimate' },
        whey: { u: '5 lb tub (ON Gold Standard)', g: 2268, pr: 37700, fromStore: 'on-whey-5', local: { pr: 13800, store: 'Fitness Junkies JA (online, Kingston)', src: 'Fitness Junkies JA lists ON Gold Standard 5 lb at J$13,800; check it is in stock', date: 'Oct 2026', conf: 'store' }, tier: 3, store: 'OMGym Store', src: 'OMGym Store price, delivered with duty and GCT', date: 'Oct 2026', conf: 'store' },
        chickbreast: { u: '1 kg pack, boneless skinless', g: 1000, pr: 1340, store: 'Estimate', src: 'Kingston shoppers\' prices J$670 per 500 g (Expatistan, Jun 2026)', date: 'Jun 2026', conf: 'estimate' },
        beef: { u: '1 kg pack, beef mince', g: 1000, pr: 1600, tier: 2, store: 'Kingston supermarkets incl. Hi-Lo, Loshusan, PriceSmart', src: 'Agriculture ministry supermarket survey: local beef mince J$1,400–1,693/kg (Nov 2025). Ask for lean', date: 'Nov 2025', conf: 'survey' },
        turkey: { u: '1 lb frozen pack (imported)', g: 454, pr: 1300, tier: 3, store: 'Estimate', src: 'US price (US$5.46 per 1.2 lb) × import costs; PriceSmart is the likeliest stockist', date: 'Oct 2026', conf: 'estimate' },
        salmon: { u: '1 lb frozen fillets', g: 454, pr: 3000, tier: 3, store: 'Estimate', src: 'US price (US$13.44 per lb) × import costs; PriceSmart and Hi-Lo freezers', date: 'Oct 2026', conf: 'estimate' },
        pasta: { u: '400 g pack spaghetti', g: 400, pr: 280, store: 'Estimate', src: 'Typical supermarket price; check your store', date: 'Oct 2026', conf: 'estimate' },
        wwbread: { u: '2 lb bran loaf (National natural bran, sliced)', g: 907, pr: 590, tier: 2, store: 'Shoppers Fair (Mandeville)', src: 'Owner\'s shelf photo, Shoppers Fair: National natural bran hard dough, sliced, 907 g J$590. Bran bread is the usual brown loaf in Jamaica', date: '28 Oct 2026', conf: 'store' },
        berries: { u: '3 lb frozen bag (PriceSmart size)', g: 1361, pr: 3600, tier: 3, store: 'Estimate', src: 'US price (US$11.28 for 48 oz) × import costs. Local fruit (guava, papaya, June plum) is the cheaper swap', date: 'Oct 2026', conf: 'estimate' },
        broccoli: { u: '1 lb frozen bag', g: 454, pr: 650, tier: 2, store: 'Estimate', src: 'Typical supermarket price; check your store', date: 'Oct 2026', conf: 'estimate' },
        mixveg: { u: '1 lb frozen bag', g: 454, pr: 550, tier: 2, store: 'Estimate', src: 'Typical supermarket price; check your store', date: 'Oct 2026', conf: 'estimate' },
        soya: { u: '8 oz bag (227 g)', g: 227, pr: 450, store: 'Estimate', src: 'No Jamaican shelf price found online; US Caribbean grocer price for an 8 oz bag (US$2.75, Jamaican Country Style) converted. Look in the dried-peas aisle or a health-food shop and check the price', date: 'Oct 2026', conf: 'estimate' },
        tortilla: { u: '10 wraps, 8-inch (about 450 g)', g: 450, pr: 750, tier: 2, store: 'Estimate', src: 'No Jamaican shelf price found online; US price (US$2.50 for 10) × import costs. PriceSmart, Hi-Lo and Loshusan usually stock wraps: check your store', date: 'Oct 2026', conf: 'estimate' },
        tofu: { u: '14 oz block (396 g)', g: 396, pr: 750, store: 'Estimate', src: 'No Jamaican shelf price found online; usually in the chiller at PriceSmart, Hi-Lo and the larger Loshusan stores. Check the price', date: 'Oct 2026', conf: 'estimate' },
        quinoa: { u: '500 g bag (Grace)', g: 500, pr: 1400, tier: 3, store: 'Estimate', src: 'Loshusan stocks Grace quinoa 500 g but its price is not readable online. Check your store', date: 'Oct 2026', conf: 'estimate' },
        cornbeef: { u: '198 g tin (Eve)', g: 198, pr: 459, store: 'Shoppers Fair (Mandeville)', src: 'Owner\'s shelf photo, Shoppers Fair: Eve corned beef 198 g J$399.11 + GCT (about J$459). The 340 g Eve tin is also on the shelf', date: '28 Oct 2026', conf: 'store' },
        liver: { u: 'per lb, weighed', g: 454, pr: 250, weighed: true, store: 'JDJR Farms (Trelawny)', src: 'JDJR Farms price list, beef liver J$250/lb (list updated weekly, no date shown). Supermarket prices may be higher', date: 'Oct 2026', conf: 'store' },
        kidney: { u: 'per lb, weighed', g: 454, pr: 400, weighed: true, store: 'Estimate', src: 'No price found online; ask at the meat counter', date: 'Oct 2026', conf: 'estimate' },
        stewbeef: { u: '1 kg pack, boneless stew beef', g: 1000, pr: 1900, tier: 2, store: 'Hi-Lo, Loshusan, PriceSmart and other Kingston supermarkets', src: 'Agriculture ministry survey via CAC: boneless beef stew J$1,850–1,949/kg before GCT (week ending 21 Feb 2026)', date: 'Feb 2026', conf: 'survey' },
        fish: { u: 'per lb, weighed (snapper fryers)', g: 454, pr: 1020, weighed: true, tier: 2, store: 'Hi-Lo, Loshusan, PriceSmart and other Kingston supermarkets', src: 'Agriculture ministry survey via CAC: snapper fryers J$1,703–2,794/kg (about J$1,020/lb mid-range), week ending 21 Feb 2026', date: 'Feb 2026', conf: 'survey' },
        sourdough: { u: '1.5 lb loaf', g: 680, pr: 1200, tier: 3, store: 'Estimate', src: 'Bakery and supermarket sourdough is a premium loaf; check your store', date: 'Oct 2026', conf: 'estimate' },
        lettuce: { u: 'per lb, weighed', g: 454, pr: 250, weighed: true, tier: 2, store: 'Market', src: 'Observer Market Bag, Coronation Market J$250/lb', date: '11 Dec 2026', conf: 'market' },
        cucumber: { u: 'per lb, weighed', g: 454, pr: 300, weighed: true, store: 'Estimate', src: 'Typical market price; check your market', date: 'Oct 2026', conf: 'estimate' },
        chickpeas: { u: '400 g tin (Grace)', g: 400, pr: 330, store: 'Estimate', src: 'Loshusan stocks Grace 400 g but its price is not readable online; estimated from tinned broad beans (CAC J$267–314). Check your store', date: 'Oct 2026', conf: 'estimate' }
      }
    },
    US: {
      currency: 'USD', symbol: '$', decimals: 2, label: 'United States',
      stores: ['Walmart', 'Aldi', 'Kroger', 'Another store'],
      items: {
        rice: { u: '2 lb bag', g: 907, pr: 2.24, store: 'US average', src: 'BLS average price $1.12/lb, long-grain white rice', date: 'Sep 2026', conf: 'survey' },
        oats: { u: '18 oz canister', g: 510, pr: 3.49, store: 'Estimate', src: 'Typical store-brand price', date: 'Oct 2026', conf: 'estimate' },
        cornmeal: { u: '2 lb bag', g: 907, pr: 2.99, store: 'Estimate', src: 'Typical store-brand price', date: 'Oct 2026', conf: 'estimate' },
        flour: { u: '5 lb bag', g: 2268, pr: 2.75, store: 'US average', src: 'BLS average price $0.55/lb, all-purpose flour', date: 'Sep 2026', conf: 'survey' },
        bread: { name: 'White sandwich bread', short: 'toast', u: '1 lb loaf', g: 454, pr: 1.83, store: 'US average', src: 'BLS average price, white bread', date: 'Sep 2026', conf: 'survey' },
        sweetpot: { u: 'per lb, weighed', g: 454, pr: 1.49, weighed: true, store: 'Estimate', src: 'Typical supermarket price', date: 'Oct 2026', conf: 'estimate' },
        yam: { u: 'per lb, weighed', g: 454, pr: 2.49, weighed: true, store: 'Estimate', src: 'Typical Caribbean grocer price', date: 'Oct 2026', conf: 'estimate' },
        gbanana: { u: 'per lb, weighed', g: 454, pr: 0.66, weighed: true, store: 'US average', src: 'BLS average price, bananas', date: 'Sep 2026', conf: 'survey' },
        ipotato: { u: '5 lb bag', g: 2268, pr: 4.95, store: 'US average', src: 'BLS average price $0.99/lb, white potatoes', date: 'Sep 2026', conf: 'survey' },
        redpeas: { u: '1 lb bag', g: 454, pr: 1.70, store: 'US average', src: 'BLS average price, dried beans', date: 'Feb 2026', conf: 'survey' },
        broadbeans: { u: '15 oz can', g: 425, pr: 1.29, store: 'Estimate', src: 'Typical store price, canned fava beans', date: 'Oct 2026', conf: 'estimate' },
        chicken: { u: 'family pack of legs (about 3 lb)', g: 1361, pr: 5.22, store: 'US average', src: 'BLS average price $1.74/lb, chicken legs', date: 'Sep 2026', conf: 'survey' },
        egg: { u: 'dozen, Grade A large', g: 600, pr: 2.27, store: 'US average', src: 'BLS average price', date: 'Sep 2026', conf: 'survey' },
        mackerel: { u: '15 oz can', g: 425, pr: 3.49, store: 'Estimate', src: 'Typical store price, jack mackerel', date: 'Oct 2026', conf: 'estimate' },
        sardines: { u: '3.75 oz can', g: 106, pr: 1.79, store: 'Estimate', src: 'Typical store price', date: 'Oct 2026', conf: 'estimate' },
        tuna: { u: '5 oz can', g: 142, pr: 1.39, store: 'Estimate', src: 'Typical store-brand price', date: 'Oct 2026', conf: 'estimate' },
        pb: { u: '16 oz jar', g: 454, pr: 2.89, store: 'Estimate', src: 'Typical store-brand price', date: 'Oct 2026', conf: 'estimate' },
        oil: { u: '48 oz bottle', g: 1360, pr: 4.99, store: 'Estimate', src: 'Typical store-brand price', date: 'Oct 2026', conf: 'estimate' },
        milk: { u: 'gallon', g: 3900, pr: 4.11, store: 'US average', src: 'BLS average price, whole milk', date: 'Sep 2026', conf: 'survey' },
        callaloo: { name: 'Spinach (or callaloo)', short: 'spinach', u: '10 oz bag (spinach or callaloo)', g: 284, pr: 2.49, store: 'Estimate', src: 'Typical supermarket price', date: 'Oct 2026', conf: 'estimate' },
        cabbage: { u: '1 head (about 2 lb)', g: 907, pr: 1.78, store: 'Estimate', src: 'Typical supermarket price', date: 'Oct 2026', conf: 'estimate' },
        carrot: { u: '1 lb bag', g: 454, pr: 1.19, store: 'Estimate', src: 'Typical supermarket price', date: 'Oct 2026', conf: 'estimate' },
        tomato: { u: 'per lb, weighed', g: 454, pr: 1.99, weighed: true, store: 'US average', src: 'BLS average price, field-grown tomatoes', date: 'Sep 2026', conf: 'survey' },
        onion: { u: '3 lb bag', g: 1361, pr: 3.49, store: 'Estimate', src: 'Typical supermarket price', date: 'Oct 2026', conf: 'estimate' },
        scallion: { u: '1 bunch (about 100 g)', g: 100, pr: 0.99, store: 'Estimate', src: 'Typical supermarket price', date: 'Oct 2026', conf: 'estimate' },
        pumpkin: { u: 'per lb, weighed (squash)', g: 454, pr: 1.49, weighed: true, store: 'Estimate', src: 'Typical supermarket price', date: 'Oct 2026', conf: 'estimate' },
        rbanana: { u: 'per lb, weighed', g: 454, pr: 0.66, weighed: true, store: 'US average', src: 'BLS average price, bananas', date: 'Sep 2026', conf: 'survey' },
        greekyog: { u: '32 oz tub (Great Value plain nonfat)', g: 907, pr: 3.28, store: 'Walmart', src: 'Walmart.com', date: '23 Oct 2026', conf: 'store' },
        cottage: { u: '24 oz tub (Great Value 2%)', g: 680, pr: 2.87, store: 'Walmart', src: 'Walmart.com', date: '23 Oct 2026', conf: 'store' },
        whey: { u: '5 lb tub (ON Gold Standard)', g: 2268, pr: 114.99, tier: 2, store: 'Amazon', src: 'Amazon price on the WheyIndex tracker', date: 'Oct 2026', conf: 'store' },
        chickbreast: { u: '3 lb bag, frozen (Great Value)', g: 1361, pr: 9.47, store: 'Walmart', src: 'Walmart.com; BLS US average fresh breast US$4.20/lb (Sep 2026)', date: '23 Oct 2026', conf: 'store' },
        beef: { u: '3 lb roll, 93% lean', g: 1361, pr: 19.87, tier: 2, store: 'Walmart', src: 'Walmart.com', date: '23 Oct 2026', conf: 'store' },
        turkey: { u: '1.2 lb tray, 93% lean (Honeysuckle White)', g: 544, pr: 5.46, tier: 2, store: 'Walmart', src: 'Walmart.com', date: '23 Oct 2026', conf: 'store' },
        salmon: { u: '1 lb bag, frozen Atlantic (Great Value)', g: 454, pr: 13.44, tier: 3, store: 'Walmart', src: 'Walmart.com', date: '23 Oct 2026', conf: 'store' },
        pasta: { u: '16 oz box (Great Value penne)', g: 454, pr: 1.36, store: 'Walmart', src: 'Walmart.com', date: '23 Oct 2026', conf: 'store' },
        wwbread: { u: '20 oz loaf (Great Value 100% whole wheat)', g: 567, pr: 2.02, store: 'Walmart', src: 'Walmart.com', date: '23 Oct 2026', conf: 'store' },
        berries: { u: '48 oz bag, frozen triple berry (Great Value)', g: 1361, pr: 11.28, tier: 2, store: 'Walmart', src: 'Walmart.com', date: '23 Oct 2026', conf: 'store' },
        broccoli: { u: '12 oz bag, frozen florets (Great Value)', g: 340, pr: 1.16, store: 'Walmart', src: 'Walmart.com', date: '23 Oct 2026', conf: 'store' },
        mixveg: { u: '12 oz bag, frozen (Great Value)', g: 340, pr: 0.98, store: 'Walmart', src: 'Walmart.com', date: '23 Oct 2026', conf: 'store' },
        soya: { name: 'Textured vegetable protein (TVP, dry)', short: 'TVP', u: '12 oz bag (Bob\'s Red Mill TVP)', g: 340, pr: 10.00, store: 'Walmart', src: 'Walmart.com', date: '25 Oct 2026', conf: 'store' },
        tortilla: { u: '10 ct medium flour tortillas, 16 oz (Great Value)', g: 454, pr: 2.50, store: 'Walmart', src: 'Walmart.com', date: '25 Oct 2026', conf: 'store' },
        tofu: { u: '14 oz block, firm', g: 396, pr: 2.00, store: 'Estimate', src: 'Typical store price', date: 'Oct 2026', conf: 'estimate' },
        quinoa: { u: '12 oz bag', g: 340, pr: 3.99, tier: 2, store: 'Estimate', src: 'Typical store price', date: 'Oct 2026', conf: 'estimate' },
        cornbeef: { u: '12 oz can', g: 340, pr: 4.50, store: 'Estimate', src: 'Typical store price', date: 'Oct 2026', conf: 'estimate' },
        liver: { u: 'per lb, weighed', g: 454, pr: 3.50, weighed: true, store: 'Estimate', src: 'Typical meat counter price', date: 'Oct 2026', conf: 'estimate' },
        kidney: { u: 'per lb, weighed', g: 454, pr: 3.50, weighed: true, store: 'Estimate', src: 'Typical meat counter price (Caribbean or halal butchers)', date: 'Oct 2026', conf: 'estimate' },
        stewbeef: { u: '1 lb pack, beef stew meat', g: 454, pr: 7.99, tier: 2, store: 'Estimate', src: 'Typical store price', date: 'Oct 2026', conf: 'estimate' },
        fish: { name: 'Snapper or tilapia (whole, for brown stew)', u: 'per lb, weighed', g: 454, pr: 6.99, weighed: true, tier: 2, store: 'Estimate', src: 'Typical seafood counter price', date: 'Oct 2026', conf: 'estimate' },
        sourdough: { u: '24 oz loaf', g: 680, pr: 4.98, tier: 2, store: 'Estimate', src: 'Typical store price', date: 'Oct 2026', conf: 'estimate' },
        lettuce: { u: '1 head, romaine (about 1 lb)', g: 454, pr: 1.99, store: 'Estimate', src: 'Typical store price', date: 'Oct 2026', conf: 'estimate' },
        cucumber: { u: 'each (about 300 g)', g: 300, pr: 0.79, store: 'Estimate', src: 'Typical store price', date: 'Oct 2026', conf: 'estimate' },
        chickpeas: { u: '15.5 oz can (Great Value)', g: 439, pr: 0.92, store: 'Walmart', src: 'Walmart.com', date: '25 Oct 2026', conf: 'store' }
      }
    }
  };

  /* ---------- meal templates ---------- */
  // pr: protein options (preference/cost picks), cb: carb options, fx: fixed [id, grams, optional]
  var MEALS = [
    { id: 'b_oats', slot: 'b', name: 'Oats porridge with peanut butter & banana, eggs on the side', nameIf: [[['pb', 'rbanana'], 'Oats porridge with peanut butter & banana, eggs on the side'], [['rbanana'], 'Oats porridge with banana, eggs on the side'], [['pb'], 'Oats porridge with peanut butter, eggs on the side'], [[], 'Oats porridge, eggs on the side']], pr: ['egg'], cb: ['oats'], fx: [['milk', 150, 1], ['pb', 15, 1], ['rbanana', 80, 1]], how: 'Simmer the oats in water for 5 min with a pinch of cinnamon and nutmeg. Boil the eggs 9 min.', howIf: { milk: ' Use the milk for part of the water.', rbanana: ' Top with sliced banana.', pb: ' Stir in the peanut butter.' } },
    { id: 'b_callaloo', cu: 'jm', slot: 'b', name: 'Steamed callaloo & scrambled eggs with hard dough bread', pr: ['egg', 'sardines'], cb: ['bread', 'sweetpot'], fx: [['callaloo', 120], ['onion', 30], ['tomato', 50], ['oil', 5]], how: 'Sauté onion and tomato in the oil, add chopped callaloo with a splash of water, cover 6–8 min. Scramble the eggs (or flake the sardines) into the pan. Serve with bread or boiled sweet potato.' },
    { id: 'b_mackerel', cu: 'jm', slot: 'b', name: 'Mackerel & tomato stew with boiled green banana', pr: ['mackerel', 'sardines'], cb: ['gbanana', 'yam', 'ipotato'], fx: [['onion', 30], ['tomato', 60], ['scallion', 10], ['oil', 5]], how: 'Peel and boil green banana 15–20 min. Sauté onion, escallion and tomato, add the fish with its sauce, add thyme and black pepper, simmer 5 min.' },
    { id: 'b_cornmeal', cu: 'jm', slot: 'b', name: 'Cornmeal porridge with boiled eggs', pr: ['egg'], cb: ['cornmeal'], fx: [['milk', 200, 1]], how: 'Whisk cornmeal into cold water, then bring to a boil while stirring. Add the milk, nutmeg and vanilla, simmer 10 min. Use less sweetener than usual.' },
    { id: 'b_sardine', cu: 'jm', slot: 'b', name: 'Sardines & tomato on hard dough bread', pr: ['sardines', 'tuna', 'egg'], cb: ['bread', 'sweetpot'], fx: [['tomato', 80], ['onion', 20]], how: 'Mash the fish with diced tomato, onion, lime and pepper. Pile onto toasted bread.' },
    { id: 'm_broadbean', cu: 'jm', slot: 'ld', plant: true, name: 'Broad bean & pumpkin stew with rice', names: { redpeas: 'Red peas & pumpkin stew with rice', soya: '{p} & pumpkin stew with rice' }, hows: { soya: 'Soak the soya chunks in hot water 10 min and squeeze dry. Sauté onion, escallion, garlic and thyme in the oil, add the chunks, tomato and diced pumpkin with a cup of water, simmer 12 min. Serve over rice or boiled provisions.' }, pr: ['broadbeans', 'redpeas', 'soya'], cb: ['rice', 'yam', 'ipotato'], fx: [['pumpkin', 120], ['tomato', 50], ['onion', 30], ['scallion', 10], ['oil', 6]], how: 'Sauté onion, escallion, garlic and thyme in the oil, add tomato and diced pumpkin with a cup of water, simmer 12 min. Add the drained beans for 5 min. Serve over rice or boiled provisions.' },
    { id: 'b_pboats', slot: 'b', plant: true, name: 'Peanut butter oats with banana (plant-based)', pr: ['pb'], cb: ['oats', 'cornmeal'], fx: [['rbanana', 80]], how: 'Cook the oats (or cornmeal) in water with cinnamon and a pinch of salt. Stir in peanut butter and top with sliced banana.' },
    { id: 'b_peascallaloo', cu: 'jm', slot: 'b', plant: true, name: 'Stewed peas & callaloo with boiled green banana', names: { soya: '{p} & callaloo with boiled green banana' }, hows: { soya: 'Soak the soya chunks in hot water 10 min, squeeze dry and season with thyme, garlic and black pepper. Sauté onion, add the chunks and callaloo with a splash of water, cover 6–8 min. Boil the green banana 15–20 min.' }, pr: ['redpeas', 'soya'], cb: ['gbanana', 'sweetpot', 'bread'], fx: [['callaloo', 100], ['onion', 25], ['oil', 5]], how: 'Use red peas cooked ahead in a batch. Warm them with sautéed onion and callaloo, thyme and black pepper. Boil the green banana 15–20 min.' },
    { id: 'm_stewchicken', cu: 'jm', slot: 'ld', name: 'Stew chicken, rice & peas, steamed cabbage', pr: ['chicken'], cb: ['rice'], fx: [['redpeas', 25], ['cabbage', 120], ['carrot', 40], ['onion', 30], ['scallion', 10], ['tomato', 40], ['oil', 8]], how: 'Season chicken with onion, escallion, thyme, garlic and browning; brown in the oil and stew 30 min. Boil the peas until soft, then cook the rice in the peas water. Steam cabbage and carrot 5 min.' },
    { id: 'm_curry', cu: 'jm', slot: 'ld', name: 'Curry chicken with boiled food', pr: ['chicken'], cb: ['yam', 'gbanana', 'ipotato', 'sweetpot'], fx: [['carrot', 40], ['onion', 30], ['scallion', 10], ['oil', 8]], how: 'Season chicken with curry powder, onion and escallion. Burn the curry in the oil 1 min, add chicken, then water to half-cover; simmer 35 min. Boil the provisions 20 min.' },
    { id: 'm_brownfish', cu: 'jm', slot: 'ld', name: 'Brown stew fish with white rice & callaloo', pr: ['fish'], cb: ['rice', 'ipotato'], fx: [['callaloo', 120], ['onion', 40], ['tomato', 50], ['scallion', 10], ['carrot', 30], ['oil', 8]], how: 'Clean the fish (whole fryers or slices), squeeze lime over it and season with salt, black pepper, garlic and fish seasoning. Fry in the oil until golden, 3–4 min a side, and set aside. In the same pan sauté onion, escallion, sweet pepper, carrot, thyme and a little scotch bonnet, add tomato, a dash of browning and a cup of water, then lay the fish back in and simmer 8–10 min. Serve with rice and steamed callaloo.' },
    { id: 'm_peasstew', cu: 'jm', slot: 'ld', name: 'Stew peas with {p}, spinners & pumpkin', names: { redpeas: 'Stew peas with spinners & pumpkin' }, pr: ['chicken', 'redpeas'], cb: ['flour', 'rice'], fx: [['redpeas', 40], ['pumpkin', 120], ['carrot', 40], ['onion', 30], ['scallion', 10], ['oil', 5]], hows: { redpeas: 'Soak peas overnight, boil 60 min until soft. Add pumpkin, carrot, onion, escallion and thyme. Knead flour and water into small spinners and drop them in for the last 15 min.' }, how: 'Soak peas overnight, boil 60 min until soft. Add the seasoned chicken for the last 30 min with pumpkin, carrot, onion, escallion and thyme. Knead flour and water into small spinners and drop them in for the last 15 min.' },
    { id: 'm_pumpkinrice', cu: 'jm', slot: 'ld', name: 'Chicken & pumpkin rice with callaloo', pr: ['chicken'], cb: ['rice'], fx: [['pumpkin', 120], ['callaloo', 60], ['onion', 30], ['oil', 8]], how: 'Brown seasoned chicken pieces in the oil. Add rice, diced pumpkin, onion and water (2 cups per cup of rice), cover and cook 25 min. Stir in callaloo for the last 5 min.' },
    { id: 'm_friedrice', slot: 'ld', name: 'Fried rice with {p} & vegetables', pr: ['chicken', 'egg'], cb: ['rice'], fx: [['cabbage', 80], ['carrot', 50], ['scallion', 15], ['oil', 10]], hows: { egg: 'Use rice cooked earlier and cooled. Scramble the eggs and set aside. Stir-fry carrot, cabbage and escallion, add rice and eggs, season with soy sauce (or salt if you avoid soy) and pepper.' }, how: 'Use rice cooked earlier and cooled. Cook the diced chicken and set aside. Stir-fry carrot, cabbage and escallion, add rice and eggs, season with soy sauce (or salt if you avoid soy) and pepper.' },
    { id: 'm_tunasalad', slot: 'ld', name: 'Tuna & potato salad with cabbage slaw', pr: ['tuna', 'sardines', 'egg'], cb: ['ipotato', 'sweetpot'], fx: [['cabbage', 100], ['carrot', 50], ['onion', 20], ['oil', 10]], how: 'Boil diced potato 12 min and cool. Mix with the fish, onion, lime juice, oil, salt and pepper. Shred cabbage and carrot for the slaw.' },
    { id: 'm_steamchicken', cu: 'jm', slot: 'ld', name: 'Brown-stew chicken with {c} & steamed cabbage', pr: ['chicken'], cb: ['sweetpot', 'yam', 'ipotato'], fx: [['cabbage', 150], ['carrot', 50], ['onion', 30], ['scallion', 10], ['tomato', 40], ['oil', 6]], how: 'Season the chicken well, ideally overnight: onion, escallion, garlic, thyme, pimento, black pepper, a little scotch bonnet and browning. Brown it in the oil, add the tomato and a splash of water, cover and stew 30 min until the gravy thickens. Steam the cabbage and carrot with a little onion 5–8 min. Boil the yam or sweet potato 20 min, or boil Irish potatoes and mash them with a little of the gravy.' },
    { id: 'm_peasrice', cu: 'jm', slot: 'ld', plant: true, name: 'Red peas & rice with steamed callaloo', pr: ['redpeas'], cb: ['rice'], fx: [['callaloo', 120], ['onion', 30], ['oil', 6]], how: 'Boil the soaked peas until soft, cook rice in the peas water with escallion and thyme. Steam callaloo with onion.' },
    { id: 's_pbbread', cu: 'jm', slot: 's', name: 'Peanut butter on hard dough bread', pr: ['pb'], cb: ['bread'], fx: [], how: 'Thin spread of peanut butter on bread.' },
    { id: 's_banegg', slot: 's', name: 'Ripe banana & boiled eggs', pr: ['egg'], cb: ['rbanana'], fx: [], how: 'Boil eggs ahead and keep them in the fridge for quick snacks.' },
    { id: 's_tunabread', slot: 's', name: 'Tuna or sardine sandwich', pr: ['tuna', 'sardines'], cb: ['bread', 'sourdough'], fx: [['tomato', 40]], how: 'Mash the fish with lime and pepper, add sliced tomato.' },
    { id: 's_pbbanana', slot: 's', name: 'Banana with peanut butter', pr: ['pb'], cb: ['rbanana'], fx: [], how: 'Slice the banana and dip in peanut butter.' },
    { id: 's_peasdip', cu: 'jm', slot: 's', plant: true, name: 'Red peas dip with hard dough bread or sweet potato', pr: ['redpeas'], cb: ['bread', 'sweetpot'], fx: [['oil', 5]], how: 'Blend cooked red peas with garlic, lime, the oil, salt and scotch bonnet to taste. Keeps 4 days in the fridge.' },
    { id: 's_porridge', slot: 's', name: 'Small bowl of oats with milk', pr: ['milk'], cb: ['oats'], fx: [], how: 'Cook oats in milk 5 min; add cinnamon.' },
    // Higher-protein dishes (budget levels decide who sees the pricier ones). fx entry: [id, grams, optional, swap if not in budget]
    { id: 'b_yogbowl', slot: 'b', name: '{p} bowl with {f} & oats', pr: ['greekyog', 'cottage'], cb: ['oats'], fx: [['berries', 100, 1, 'rbanana'], ['pb', 10, 1]], how: 'Spoon the yogurt (or cottage cheese) into a bowl and top with the fruit and raw or toasted oats. Thaw frozen berries in the fridge overnight.', howIf: { pb: ' Finish with a little peanut butter.' } },
    { id: 's_yogfruit', slot: 's', name: '{p} with {c}', pr: ['greekyog', 'cottage'], cb: ['berries', 'rbanana'], fx: [], how: 'Top with the fruit and a pinch of cinnamon. A drizzle of honey is fine if it fits your calories.' },
    { id: 's_shake', slot: 's', name: 'Protein shake with {c}', pr: ['whey'], cb: ['rbanana', 'oats', 'berries'], fx: [['milk', 250, 1]], how: 'Blend the whey with milk (or water), the fruit or oats and ice. Best within a couple of hours after training.' },
    { id: 's_cottagetoast', slot: 's', name: 'Cottage cheese & tomato on {c}', pr: ['cottage'], cb: ['wwbread', 'bread', 'sourdough'], fx: [['tomato', 40]], how: 'Toast the bread, spread the cottage cheese, top with sliced tomato and black pepper.' },
    { id: 'm_chickbowl', slot: 'ld', name: 'Chicken breast, {c} & {f}', names: { turkey: 'Turkey meatballs, {c} & {f}' }, pr: ['chickbreast', 'turkey'], cb: ['rice', 'sweetpot', 'ipotato', 'quinoa'], fx: [['broccoli', 120, 1, 'cabbage'], ['oil', 8]], how: 'Season the meat with garlic, thyme and black pepper; grill, bake (200°C, 20–25 min) or pan-fry. Steam the vegetables 5 min.' },
    { id: 'm_salmon', slot: 'ld', name: 'Baked salmon with {c} & {f}', pr: ['salmon'], cb: ['sweetpot', 'rice', 'ipotato', 'quinoa'], fx: [['broccoli', 100, 1, 'callaloo'], ['oil', 4]], how: 'Season the salmon with lime, garlic and black pepper and bake at 200°C for 12–15 min. Boil or roast the sweet potato; steam the greens.' },
    { id: 'm_beefpasta', slot: 'ld', name: '{p} pasta with tomato sauce', names: { beef: 'Lean beef pasta with tomato sauce', turkey: 'Turkey pasta with tomato sauce' }, pr: ['beef', 'turkey'], cb: ['pasta'], fx: [['tomato', 120], ['onion', 30], ['carrot', 30], ['oil', 5]], how: 'Brown the mince with onion and garlic, pour off any fat, add chopped tomato and grated carrot and simmer 15 min. Boil the pasta 10 min.' },
    { id: 'b_eggtoast', slot: 'b', cu: 'us', name: 'Scrambled eggs on whole-wheat toast with fruit', pr: ['egg'], cb: ['wwbread'], fx: [['berries', 80, 1, 'rbanana']], how: 'Scramble the eggs in a non-stick pan over low heat. Toast the bread. Fruit on the side.' },
    { id: 'b_pbtoast', slot: 'b', cu: 'us', plant: true, name: 'Peanut butter toast with banana (plant-based)', pr: ['pb'], cb: ['wwbread'], fx: [['rbanana', 100]], how: 'Toast the bread, spread the peanut butter and top with sliced banana.' },
    { id: 'm_chili', slot: 'ld', cu: 'us', name: '{p} & bean chili with rice', names: { turkey: 'Turkey & bean chili with rice', beef: 'Beef & bean chili with rice', chickbreast: 'Chicken & bean chili with rice' }, pr: ['turkey', 'beef', 'chickbreast'], cb: ['rice'], fx: [['redpeas', 40], ['tomato', 100], ['onion', 40], ['oil', 5]], how: 'Brown the meat with onion and garlic, add chili powder and cumin, the cooked beans and chopped tomato; simmer 20 min. Serve over rice.' },
    { id: 'm_stirfry', slot: 'ld', name: '{p} & vegetable stir-fry with rice', names: { chickbreast: 'Chicken & vegetable stir-fry with rice', egg: 'Egg & vegetable stir-fry with rice' }, pr: ['chickbreast', 'chicken', 'egg'], cb: ['rice'], fx: [['mixveg', 150, 1, 'cabbage'], ['oil', 8]], how: 'Slice the meat thin and stir-fry 5–6 min; add the vegetables for 4 min and season with soy sauce (or salt if you avoid soy), garlic and ginger. Serve over rice.' },
    { id: 'm_sheetpan', slot: 'ld', cu: 'us', name: 'Sheet-pan chicken, {c} & {f}', pr: ['chicken', 'chickbreast'], cb: ['ipotato', 'sweetpot'], fx: [['broccoli', 120, 1, 'carrot'], ['oil', 8]], how: 'Toss the chicken, diced potato and vegetables in the oil with paprika, garlic and salt. Roast at 220°C for 30–35 min, adding the broccoli for the last 12.' },
    { id: 'm_tunapasta', slot: 'ld', cu: 'us', name: 'Tuna pasta salad', pr: ['tuna'], cb: ['pasta'], fx: [['mixveg', 80, 1, 'carrot'], ['onion', 20], ['oil', 8]], how: 'Boil the pasta and vegetables, cool, then toss with the tuna, onion, oil, lemon, salt and pepper.' },
    { id: 'm_beanbowl', slot: 'ld', cu: 'us', plant: true, name: 'Bean & rice burrito bowl', names: { soya: '{p} & rice burrito bowl' }, hows: { soya: 'Soak the soya (TVP) in hot water 10 min and squeeze dry, then fry it with cumin, garlic and chili powder. Serve over rice with chopped tomato, onion, the vegetables and lime.' }, pr: ['redpeas', 'soya'], cb: ['rice'], fx: [['tomato', 60], ['onion', 30], ['mixveg', 80, 1, 'carrot'], ['oil', 5]], how: 'Warm the cooked beans with cumin, garlic and chili powder. Serve over rice with chopped tomato, onion, the vegetables and lime.' },
    { id: 'm_beanpasta', slot: 'ld', cu: 'us', plant: true, name: 'Bean & tomato pasta', names: { soya: '{p} bolognese pasta' }, hows: { soya: 'Soak the soya (TVP) in hot water 10 min and squeeze dry. Fry with onion and garlic, add chopped tomato and oregano and simmer 10 min. Toss with the boiled pasta.' }, pr: ['redpeas', 'broadbeans', 'soya'], cb: ['pasta'], fx: [['tomato', 100], ['onion', 30], ['oil', 6]], how: 'Simmer the beans with onion, garlic, chopped tomato and oregano 10 min. Toss with the boiled pasta.' },
    { id: 's_pbtoast', slot: 's', cu: 'us', name: 'Peanut butter on whole-wheat toast', pr: ['pb'], cb: ['wwbread'], fx: [], how: 'Thin spread of peanut butter on toast.' },
    // Plant protein (added 2026-10-25): soya chunks are about half protein by dry weight; soy protein builds muscle as well as whey with training (Messina 2018 meta-analysis)
    { id: 'm_soyastew', cu: 'jm', slot: 'ld', plant: true, name: 'Brown-stew soya chunks, rice & peas, steamed cabbage', pr: ['soya'], cb: ['rice'], fx: [['redpeas', 25], ['cabbage', 120], ['carrot', 40], ['onion', 30], ['scallion', 10], ['tomato', 40], ['oil', 8]], how: 'Soak the soya chunks in hot water 10 min and squeeze dry. Season with onion, escallion, thyme, garlic and a little browning; fry in the oil 3 min, add tomato and a cup of water and stew 10 min. Boil the peas until soft and cook the rice in the peas water. Steam cabbage and carrot 5 min.' },
    { id: 'm_currychickpea', slot: 'ld', plant: true, name: 'Curry chickpeas & soya chunks with {c}', pr: ['chickpeas'], cb: ['rice', 'ipotato', 'sweetpot'], fx: [['soya', 30, 1], ['pumpkin', 80], ['onion', 30], ['scallion', 10], ['oil', 8]], how: 'Soak the soya chunks in hot water 10 min and squeeze dry. Burn curry powder in the oil 1 min, add onion, escallion and diced pumpkin, then the drained chickpeas, the chunks and a cup of water; simmer 15 min. Serve with rice or boiled potato.' },
    { id: 'b_soyahash', slot: 'b', plant: true, name: 'Soya chunk & vegetable hash with {c}', pr: ['soya'], cb: ['ipotato', 'sweetpot', 'wwbread', 'bread'], fx: [['cabbage', 80], ['onion', 30], ['tomato', 50], ['oil', 6]], how: 'Soak the soya chunks in hot water 10 min (or overnight in the fridge) and squeeze dry. Fry with onion, shredded cabbage, tomato, thyme and black pepper 6–8 min. Serve with boiled or pan-fried potato, sweet potato or toast.' },
    // Everyday Jamaican dishes from the owner's list (2026-10-26)
    { id: 'm_stewbeef', cu: 'jm', slot: 'ld', name: 'Stew beef with rice & peas and steamed cabbage', pr: ['stewbeef'], cb: ['rice'], fx: [['redpeas', 25], ['cabbage', 120], ['carrot', 40], ['onion', 30], ['scallion', 10], ['tomato', 40], ['oil', 6]], how: 'Season the beef overnight with onion, escallion, garlic, thyme, pimento, black pepper and browning. Brown it in the oil, add water to cover and simmer covered 1½–2 hours (or 35 min in a pressure cooker) until tender, adding carrot and tomato near the end. Cook the rice in the peas water. Steam the cabbage 5 min.' },
    { id: 'm_bakedchicken', cu: 'jm', slot: 'ld', name: 'Baked chicken with baked or mashed {c} & garden salad', pr: ['chicken'], cb: ['ipotato', 'sweetpot'], fx: [['lettuce', 40, 1, 'cabbage'], ['cucumber', 60], ['tomato', 50], ['carrot', 30], ['oil', 6]], how: 'Season the chicken with garlic, onion, thyme, paprika, black pepper and a little salt; bake at 200°C for 40–45 min. Bake the potatoes alongside (45 min) or boil and mash them with a little milk. Toss lettuce, cucumber, tomato and grated carrot with lime and a few drops of the oil.' },
    { id: 'm_cornbeef', cu: 'jm', slot: 'ld', name: 'Corned beef & cabbage with white rice', pr: ['cornbeef'], cb: ['rice'], fx: [['cabbage', 120], ['onion', 40], ['tomato', 50], ['scallion', 10], ['oil', 4]], how: 'Sauté onion, escallion, tomato, thyme and a little scotch bonnet in the oil. Add the corned beef and break it up, then the shredded cabbage and a splash of water; cover 6–8 min. Serve with white rice. Corned beef is salty, so add no extra salt.' },
    { id: 'b_cornbeef', cu: 'jm', slot: 'b', name: 'Corned beef & tomato with hard dough bread', pr: ['cornbeef'], cb: ['bread'], fx: [['onion', 30], ['tomato', 60], ['oil', 3]], how: 'Sauté onion, tomato and thyme, add the corned beef and stir 3–4 min. Serve with the bread.' },
    { id: 'b_liver', cu: 'jm', slot: 'b', name: 'Liver & onions with boiled {c}', pr: ['liver'], cb: ['gbanana', 'yam'], fx: [['onion', 50], ['scallion', 10], ['tomato', 30], ['oil', 5]], how: 'Slice the liver thin, season with garlic, black pepper and thyme. Fry quickly in the oil 2 min a side (it toughens if overcooked), then add onion, escallion, tomato and a splash of water and simmer 3 min. Boil the green banana or yam 15–20 min.' },
    { id: 'b_kidney', cu: 'jm', slot: 'b', name: 'Stewed kidney with boiled {c}', pr: ['kidney'], cb: ['gbanana', 'yam'], fx: [['onion', 40], ['scallion', 10], ['tomato', 40], ['oil', 5]], how: 'Trim the white core from the kidney, slice and soak in water with lime 15 min, then drain. Season with garlic, thyme and black pepper, brown in the oil, add onion, escallion, tomato and a little water and stew 15 min. Boil the green banana or yam.' },
    { id: 'm_tofucurry', slot: 'ld', plant: true, name: 'Curry tofu & vegetables with {c}', pr: ['tofu'], cb: ['rice', 'quinoa', 'ipotato'], fx: [['carrot', 40], ['pumpkin', 60], ['onion', 30], ['scallion', 10], ['oil', 8]], how: 'Press the tofu dry with a towel and cut into cubes. Burn curry powder in the oil 1 min, add onion, escallion, carrot and pumpkin, then the tofu and a cup of water; simmer 10 min. Serve with rice, quinoa or potato.' },
    { id: 'm_tofustir', slot: 'ld', plant: true, name: 'Tofu & vegetable stir-fry with {c}', pr: ['tofu'], cb: ['rice', 'quinoa'], fx: [['mixveg', 150, 1, 'cabbage'], ['onion', 20], ['oil', 8]], how: 'Press the tofu dry and cube it. Fry in the oil until golden, 6–8 min, then add the vegetables for 4 min with garlic, ginger and a splash of soy sauce (or salt if you avoid soy). Serve over rice or quinoa (1 part quinoa to 2 parts water, 15 min).' },
    { id: 's_chickpeamash', slot: 's', plant: true, name: 'Chickpea mash on {c}', pr: ['chickpeas'], cb: ['bread', 'wwbread', 'sweetpot'], fx: [['tomato', 40], ['oil', 5]], how: 'Mash the drained chickpeas with the oil, lime, garlic, salt and black pepper (or scotch bonnet). Spread on the bread or serve with sweet potato and sliced tomato. Keeps 3 days in the fridge.' },
    // More dish styles (owner request 2026-10-25, built 2026-11-20): Chinese-Jamaican, Indian-Caribbean and Mexican-style dishes,
    // plus breakfasts and snacks, all from foods already priced in PRICES (no new prices to guess).
    { id: 'm_sweetsour', cu: 'jm', slot: 'ld', name: 'Sweet & sour chicken with rice', pr: ['chickbreast', 'chicken'], cb: ['rice'], fx: [['carrot', 50], ['onion', 40], ['tomato', 60], ['mixveg', 80, 1, 'cabbage'], ['oil', 8]], how: 'Cut the chicken into bite-size pieces and season with garlic, ginger and black pepper. Stir-fry in the oil 6–7 min, then add onion, carrot and the vegetables for 3 min. Sauce: chopped tomato (or 2 tbsp ketchup), 1 tbsp vinegar, 1 tsp brown sugar, a splash of soy sauce (or salt if you avoid soy) and ½ cup water with 1 tsp cornstarch. Pour it in and simmer 2 min until glossy. Serve over the rice.' },
    { id: 'm_peppersteak', cu: 'jm', slot: 'ld', name: 'Pepper steak with rice', pr: ['stewbeef'], cb: ['rice'], fx: [['onion', 50], ['carrot', 30], ['scallion', 10], ['mixveg', 80, 1, 'cabbage'], ['oil', 6]], how: 'Slice the beef thin across the grain and season with garlic, ginger, black pepper and a splash of soy sauce (or salt if you avoid soy). Brown it in the hot oil, add 1 cup water, cover and simmer 20 min until tender. Add onion, sweet pepper if you have it, carrot, escallion and the vegetables for 4 min, then thicken with 1 tsp cornstarch in a little water. Serve over the rice.' },
    { id: 'm_chowmein', slot: 'ld', name: 'Chicken chow mein', names: { egg: 'Egg chow mein' }, pr: ['chicken', 'chickbreast', 'egg'], cb: ['pasta'], fx: [['cabbage', 100], ['carrot', 50], ['onion', 30], ['scallion', 10], ['oil', 8]], hows: { egg: 'Boil the spaghetti (it stands in for chow mein noodles) and drain. Scramble the eggs and set aside. Stir-fry cabbage, carrot, onion and escallion 3 min in the oil, add the noodles and eggs and toss with soy sauce (or salt if you avoid soy), garlic and black pepper.' }, how: 'Boil the spaghetti (it stands in for chow mein noodles) and drain. Slice the chicken thin, season with garlic, ginger and black pepper and stir-fry in the oil 5–6 min. Add cabbage, carrot, onion and escallion for 3 min, then the noodles, and toss with soy sauce (or salt if you avoid soy).' },
    { id: 'm_curryroti', cu: 'jm', slot: 'ld', name: 'Curry chicken & potato with roti', pr: ['chicken', 'chickbreast'], cb: ['flour'], fx: [['ipotato', 80], ['onion', 30], ['scallion', 10], ['oil', 8]], how: 'Season the chicken with curry powder, geera (cumin), garlic, onion and escallion. Burn a little curry powder in most of the oil 1 min, add the chicken and brown it, then the diced potato and water to half-cover; simmer 30 min. Roti: knead the flour with water, a pinch of salt and ½ tsp baking powder, rest 15 min, roll thin and cook on a hot pan with a few drops of the oil, 1–2 min a side.' },
    { id: 'm_channaroti', cu: 'jm', slot: 'ld', plant: true, name: 'Curry channa (chickpeas) & soya chunks with roti', names: { chickpeas: 'Curry channa (chickpeas) & potato with roti' }, pr: ['soya', 'chickpeas'], cb: ['flour'], fx: [['chickpeas', 120, 1], ['ipotato', 60], ['onion', 30], ['scallion', 10], ['oil', 8]], how: 'Soak the soya chunks (if using) in hot water 10 min and squeeze dry. Burn curry powder and geera (cumin) in most of the oil 1 min, add onion, garlic and escallion, then the drained chickpeas, soya, diced potato and a cup of water; simmer 15 min until the potato is soft. Roti: knead the flour with water, a pinch of salt and ½ tsp baking powder, rest 15 min, roll thin and cook on a hot pan, 1–2 min a side.' },
    { id: 'm_burritobowl', slot: 'ld', name: 'Chicken burrito bowl', names: { beef: 'Beef burrito bowl' }, pr: ['chickbreast', 'chicken', 'beef'], cb: ['rice'], fx: [['redpeas', 30], ['tomato', 60], ['onion', 30], ['lettuce', 40, 1, 'cabbage'], ['oil', 6]], hows: { beef: 'Brown the mince with onion, garlic, cumin, chili powder and paprika; pour off any fat. Boil the soaked beans until soft (or use tinned). Serve over the rice with salsa (chopped tomato, onion, lime and salt) and shredded lettuce or cabbage.' }, how: 'Season the chicken with cumin, chili powder, paprika, garlic and salt and pan-fry in the oil 6–8 min a side; slice. Boil the soaked beans until soft (or use tinned). Serve over the rice with salsa (chopped tomato, onion, lime and salt) and shredded lettuce or cabbage.' },
    { id: 'm_fajita', slot: 'ld', name: 'Chicken fajita wraps', pr: ['chickbreast', 'chicken'], cb: ['tortilla'], fx: [['onion', 50], ['tomato', 50], ['mixveg', 60, 1, 'cabbage'], ['oil', 8]], how: 'Slice the chicken into strips and season with cumin, chili powder, paprika, garlic, lime and salt. Fry in the oil 6–7 min, add sliced onion, sweet pepper if you have it and the vegetables for 3 min. Warm the wraps in a dry pan and fill with the chicken and chopped tomato.' },
    { id: 'b_omelette', slot: 'b', name: '{f} omelette with {c}', pr: ['egg'], cb: ['bread', 'wwbread', 'ipotato'], fx: [['callaloo', 60], ['onion', 30], ['tomato', 50], ['oil', 5]], how: 'Sauté onion, tomato and the chopped greens in the oil 3 min. Beat the eggs with salt and black pepper, pour over and cook on low heat until set, then fold. Serve with the bread (toasted) or boiled potato.' },
    { id: 'b_eggwrap', slot: 'b', name: 'Egg & bean breakfast wrap', pr: ['egg'], cb: ['tortilla'], fx: [['redpeas', 40], ['tomato', 40], ['onion', 20], ['oil', 4]], how: 'Boil the soaked beans until soft the day before (or use tinned). Scramble the eggs with onion in the oil, add the beans and chopped tomato with a pinch of cumin, and roll up in the warm wrap.' },
    { id: 'b_tofuscramble', slot: 'b', plant: true, name: 'Tofu scramble with {f} & {c}', pr: ['tofu'], cb: ['bread', 'wwbread', 'ipotato'], fx: [['callaloo', 80], ['onion', 30], ['tomato', 50], ['oil', 6]], how: 'Press the tofu dry and crumble it. Sauté onion and tomato in the oil, add the tofu with a pinch of turmeric (or curry powder), garlic, thyme and black pepper, then the chopped greens; cook 5 min. Serve with toasted bread or boiled potato.' },
    { id: 's_peanutpunch', cu: 'jm', slot: 's', name: 'Homemade peanut punch (oats, peanut butter & milk)', pr: ['milk'], cb: ['oats'], fx: [['pb', 15], ['rbanana', 60, 1]], how: 'Blend the milk with the oats, peanut butter, banana (if using), nutmeg, vanilla and ice. Skip the condensed milk: the banana sweetens it.' },
    { id: 's_eggsandwich', slot: 's', name: 'Egg sandwich', pr: ['egg'], cb: ['bread', 'wwbread'], fx: [['tomato', 40]], how: 'Boil the egg(s) 9 min, slice or mash with black pepper and a little salt, and sandwich with sliced tomato.' },
    { id: 's_roastchickpeas', slot: 's', plant: true, name: 'Crunchy roasted chickpeas & a banana', pr: ['chickpeas'], cb: ['rbanana'], fx: [['oil', 4]], how: 'Drain and pat the chickpeas dry, toss with the oil, paprika or curry powder and salt, and roast at 200°C for 25–30 min, shaking once. Keeps crunchy 3 days in a jar.' }
  ];
  // What's new, newest first. The nightly improvement run adds an entry here.
  var CHANGES = [
    { d: '2026-12-25', t: 'PRO top set + back-off sets', b: ['On PRO lifting days, the first barbell, dumbbell or machine lift now starts with one heavier top set (5–6 reps on a cut, 6–8 otherwise). Then take about 10% off the weight for the rest of the sets, a few more reps each.', 'It is the same number of sets and the same 45 minutes, with heavier practice for strength. The set boxes show T for the top set, and Next weight suggests both the top-set and back-off weights. Log your top-set weight.', 'Not in deload weeks, on cardio style, on bodyweight plans, or when PRO effort is limited (health screen, pregnancy, under 18).', 'Fixed: with a peanut allergy, the oats breakfast was still called "with peanut butter" even though none was in it.'] },
    { d: '2026-12-18', t: 'PRO supersets: more sets in 45 minutes', b: ['PRO now pairs main lifts for different muscles as supersets: a set of one (say, bench press), straight into a set of the other (say, rows), then rest. Each muscle still gets about 2 minutes between its own sets.', 'That fits more sets into the same 45 minutes. On a 3-day mixed plan, back, legs and hamstrings go from about 6 to 9 hard sets a week, and chest from 4 to 6.', 'Biceps or triceps as your muscle to bring up now works on full-body plans too: the arm exercise takes the core or carry slot, except in your first session of the week.', 'Supersets feel harder, so they stay off when PRO effort is limited (a health-screen yes, pregnancy or under 18).'] },
    { d: '2026-12-18', t: 'PRO: pick a muscle to bring up', b: ['PRO plans can now focus on one muscle that lags behind (chest, back, shoulders, quads, hamstrings, glutes, biceps or triceps). Pick it on the PRO plan under "Muscle to bring up".', 'On days that train it, its main lift moves to the start of the session, when you are freshest, and gets one more set than your other main lifts. Spare time goes to it first, and a Focus tag shows which exercise it is. Sessions stay 45 minutes.', 'Research shows the exercise you do first gains the most strength, and more weekly sets build more muscle, so this is where extra effort pays off. Give it 8–12 weeks, then switch.', 'Market prices (Coronation Market, 11 Dec): lettuce down to J$250/lb, tomatoes J$200, pumpkin J$200 and Irish potato J$350/lb; carrots up to J$350 and sweet potato J$400/lb. PRO invoices now use J$159.08 per US$ (Bank of Jamaica, 16 Dec).'] },
    { d: '2026-12-14', t: 'PRO is 18+, and safer set counts', b: ['PRO is now for adults: the invoice form asks you to confirm you are 18 or over, and a plan that says you are under 18 can\'t start PRO.', 'When PRO effort is limited (a health-screen yes, pregnancy or under 18), main lifts are capped at 3 sets, as the youth and adult training guidelines suggest.', 'Adults can switch full sets back on from the PRO plan, after reading a short disclaimer, at their own risk. Reps and effort stay limited either way, and you can go back to 3 sets any time.', 'Fixed: the invoice header no longer runs off the side of a phone screen while you wait for payment to be confirmed.'] },
    { d: '2026-12-11', t: 'Clear note when PRO effort is limited', b: ['If you answered yes on the health screen, are pregnant or are under 18, PRO now says so plainly on Today and on the PRO plan, instead of quietly easing off.', 'In those cases PRO training stops every set with 1–2 reps or more left and uses 8–12 reps on the main lifts, never heavy 5–8 rep sets close to failure.', 'Once your doctor clears you, change your health answer under Plan → Edit my details and the full PRO training comes back.', 'Market prices (Coronation Market, 4 Dec): onions J$200/lb, carrots J$300, sweet potato J$350, pumpkin J$250; Irish potato up to J$400 and tomatoes J$250/lb. PRO invoices now use J$159.44 per US$ (Bank of Jamaica, 8 Dec).'] },
    { d: '2026-12-04', t: 'PRO recovery days', b: ['PRO rest days now have their own plan on Today: a 20–30 minute easy walk, a short warm-up and a 17-minute stretch routine for hips, hamstrings, glutes, calves, chest, lats and upper back.', 'Hold each stretch 30 seconds, twice a side: about a minute for each muscle, as the American College of Sports Medicine advises. Stretch to mild tightness, never pain.', 'Sore knees, back or shoulders get gentler stretches instead. Rest days now keep your PRO marker (for example PRO Cut) at the top too.', 'Market prices (Coronation Market, 27 Nov): tomatoes down to J$200/lb, lettuce J$500/lb, carrots J$350/lb, Irish potato J$250/lb and onions J$250/lb. PRO invoices now use J$159.12 per US$ (Bank of Jamaica, 3 Dec).'] },
    { d: '2026-11-27', t: 'Next weight for every lift', b: ['Log the weight you lift and Today now tells you what to use next time, right under the exercise: a little more (usually 2.5 kg on upper-body lifts, about 5% on legs) when every set reached the top of the reps.', 'Didn\'t finish all your sets last time? It says to stay at the same weight. Light dumbbells where the next one up is a big jump? Add a rep or two first.', 'Deload weeks suggest about 80% of your last weight (75% on PRO), and the week after takes you back to your usual weight.', 'Market prices (Santa Cruz Market, 20 Nov): lettuce down to J$700/lb, sweet potato J$400/lb and pumpkin J$300/lb; tomatoes up to J$400/lb and onions J$300/lb. PRO invoices now use J$158.98 per US$ (Bank of Jamaica, 26 Nov).'] },
    { d: '2026-11-20', t: 'More dishes: Chinese, Indian and Mexican styles', b: ['New dinners: sweet & sour chicken, pepper steak, chicken or egg chow mein, curry chicken & potato with roti, curry channa with roti, chicken burrito bowl and chicken fajita wraps.', 'New breakfasts and snacks: callaloo omelette, egg & bean breakfast wrap, tofu scramble, homemade peanut punch (no condensed milk), egg sandwich and crunchy roasted chickpeas.', 'They use foods already on your shopping list, keep to your diet, allergies and budget, and are sized to your calories like every other meal. Tap Swap to find them.', 'Market prices (Coronation Market, 13 Nov): Irish potato up to J$300/lb and lettuce up to J$1,200/lb. PRO invoices now use J$159.35 per US$ (Bank of Jamaica, 19 Nov).'] },
    { d: '2026-11-13', t: 'Food pictures', b: ['Every meal now has a small drawing beside its name: a bowl, plate, stew pot, porridge, sandwich, pasta, salad, wrap, fruit or shake, so you can see the kind of dish at a glance.', 'Build my own meal shows the pictures on each base and on the meal you build.', 'Market prices (Coronation Market, 6 Nov): tomatoes J$300/lb, carrots J$400/lb and lettuce J$1,000/lb are cheaper; sweet potato, Irish potato and onions unchanged.', 'PRO invoices now use the Bank of Jamaica rate of J$159.07 per US$ (10 Nov).'] },
    { d: '2026-11-13', t: 'Goal fixes in one tap', b: ['When your goal and goal weight don\'t match, the note now has buttons to fix it: for example Set goal to 94 kg, Switch to Lose fat, or Use my current weight.', 'Lifted for a year or more and picked Build muscle at about the same weight? The plan now adds a small calorie surplus (usually 150–300 kcal a day) for a slow gain, because muscle comes slowly at maintenance once you have trained a while. New or returning lifters still build at maintenance.', 'When you pass your goal weight by more than 1 kg, tap Set goal to raise it and keep building.'] },
    { d: '2026-11-06', t: 'Pick your goal', b: ['Setting up your plan now starts with one clear question: Lose fat, Build muscle or Stay the same. Then you enter your goal weight.', 'Plan shows your goal at the top. If your goal weight points the other way (say Build muscle with a lower goal weight), you get a plain note on how to fix it.', 'Your calories are worked out the same way as before, and plans saved earlier keep working: the goal is read from your goal weight until you pick one.', 'PRO invoices now use the Bank of Jamaica rate of J$159.62 per US$ (3 Nov).'] },
    { d: '2026-11-05', t: 'Back up your data to a file', b: ['Plan → Your data → Save backup file. On iPhone or iPad choose Save to Files (iCloud Drive is safest).', 'Restore from a backup brings your plan, weigh-ins and logs back on a new Home Screen icon or another phone. It shows what it found and asks first, and you can undo.', 'The card shows when you last saved a backup.'] },
    { d: '2026-10-30', t: 'Biceps and triceps work', b: ['Upper-body days (Upper, Push, Pull) now end with arm work: curls (dumbbell, hammer, cable or a loaded backpack) and triceps (overhead extension, rope pushdown or close-grip push-up). Each one has a short how-to.', 'Big lifts still come first and keep all their sets. Presses and rows already train your arms, so the arm work only uses the time that is left, and sessions stay at 45 minutes. When only one fits, the next upper day does the other, so each week gets both.', 'Beginners get at most one, marked Optional. PRO does the two back to back as a superset when they fit. With a sore shoulder you get pushdowns or close-grip push-ups instead of overhead work.', 'PRO invoices now use the Bank of Jamaica rate of J$159.67 per US$ (29 Oct).'] },
    { d: '2026-10-28', t: 'Real shelf prices from Shoppers Fair', b: ['Thanks to your photos: hard dough bread J$580 (Holsum 2 lb), bran bread J$590, Grace mackerel J$126, Grace sardines J$211, Grace tuna about J$223 and Eve corned beef (198 g) about J$459, with GCT where the shelf adds it.', 'Shoppers Fair is now a store you can pick when you edit a price.', 'Peanut butter stays on the big 40 oz jar: it is cheaper per spoon than Jif or Skippy.'] },
    { d: '2026-10-26', t: 'Bigger, bolder text', b: ['New on Plan: Text size. Pick Large to make the words about 15% bigger and the headings, numbers and buttons bolder.', 'It is saved on this phone only, so each phone can have its own size. Your plan and logs are not touched.', 'Prices: the Bank of Jamaica rate for PRO invoices is now J$159.65 per US$ (23 Oct).'] },
    { d: '2026-10-26', t: 'More Jamaican dishes', b: ['New: stew beef with rice & peas, baked chicken with baked or mashed potato and garden salad, corned beef & cabbage with white rice, corned beef with hard dough bread, liver & onions, and stewed kidney.', 'Brown stew mackerel is now brown stew fish (snapper), cooked the proper way. Stir-fry chicken now shows on Jamaican plans too, and brown stew chicken can come with mashed potato.', 'For plant-based plans: curry tofu and tofu stir-fry. Quinoa and sourdough show up on Premium.'] },
    { d: '2026-10-25', t: 'How to use OMGym', b: ['New ? button at the top: a short step-by-step tour of every tab, with a Show me button that takes you there.', 'First time on OMGym? A New here? card on Today offers the tour.', 'Spelling: hardo is now hard dough.'] },
    { d: '2026-10-25', t: 'Build my own meal', b: ['New on Meals: Build my own meal. Pick a wrap, rice bowl, sandwich, pasta or plate, choose up to 2 proteins, vegetables and extras, and see the calories, protein, whether it fits your goal, the packs to buy, where, and how to make it.', 'PRO: Fit to my goal resizes the meal for you, Add to lunch or dinner puts it in your plan and shopping list, and Save keeps up to 10 favourites.'] },
    { d: '2026-10-25', t: 'Log a day you forgot', b: ['Forgot to log a workout? On Today, tap that day in the week strip, then tick your sets, weights and habits and tap Log this workout.', 'Use the arrows to go back up to 4 weeks. Future days show a preview you can log on the day.'] },
    { d: '2026-10-25', t: 'Move my data', b: ['New on the Plan tab: Copy my data and Paste my data. Use them to move your plan, weigh-ins and workouts between the Home Screen app, Safari and the claude.ai version.', 'Nothing is uploaded: the code only goes where you paste it. Pasting shows what is in the code first, and you can undo once.', 'Fixed: pasting on iPhone no longer says the code is wrong.'] },
    { d: '2026-10-25', t: 'Brown-stew chicken', b: ['The "steamed chicken" dinner is now brown-stew chicken with steamed cabbage and boiled yam or sweet potato, properly seasoned the Jamaican way. Thanks for the tip!', 'Fixed: the dish name now matches the food on the plate (it said sweet potato when the plan gave yellow yam).'] },
    { d: '2026-10-25', t: 'More protein for vegetarians and vegans', b: ['New plant proteins: soya chunks (about half protein, dry) and tinned chickpeas, with new dishes like brown-stew soya chunks, curry chickpeas and a soya chunk hash for breakfast.', 'Vegetarian and vegan plans now reach about 63–77% of the protein target, up from about 50%. Your target has not changed, only the foods.', 'Soy is now in the allergy list, and soya chunks and chickpeas can be ticked under Foods I buy.', 'Price check: no newer supermarket or market prices this week; exchange rate unchanged (Bank of Jamaica, 22 Oct).'] },
    { d: '2026-10-24', t: 'Store paused', b: ['The OMGym Store is paused while we find a cheaper way to bring products into Jamaica. Nothing can be ordered for now.', 'Anything already in your bag is saved for when the Store reopens.', 'Meal plans that use whey now show a local shop price instead of the Store price.'] },
    { d: '2026-10-24', t: 'What\'s new button and price check', b: ['New sparkle button at the top: an orange dot shows when OMGym has something new. Tap it to see every update, newest first. The dot clears once you have looked.', 'Market prices from Coronation Market (23 Oct): tomatoes J$400/lb, Irish potato J$250/lb, onions J$250/lb and escallion J$300/lb are a little cheaper; sweet potato and carrot unchanged.', 'Store: Jamaica\'s environmental levy on imports went up from 0.5% to 0.85% on 1 October, so 8 Store items went up by J$50 (whey, ISO100, C4, jump rope, shaker, straps, wraps). Exchange rate unchanged at J$162 per US$.'] },
    { d: '2026-10-23', t: 'Food budgets and US meals', b: ['Choose a food budget: Budget, Standard or Premium. The Shopping list shows what a week of food costs at each level, and you can set a weekly limit.', 'Tick the foods you buy (Greek yogurt, cottage cheese, berries, whey, chicken breast, salmon and more) and the plan builds meals around them.', 'Switch between Jamaica, USA and elsewhere at the top of Meals and the Shopping list. The USA now gets American dishes with Walmart prices.', 'PRO: a daily protein top-up (tuna, whey, Greek yogurt or chicken breast) so cut and bulk plans reach the higher protein target.'] },
    { d: '2026-10-23', t: 'Store price check', b: ['Whey prices have gone up in the US: the 5 lb Gold Standard is now about US$115 and the 2 lb about US$65, so their Store prices went up.', 'Seller view now lists where each Amazon price came from and when, and marks the ones to confirm on Amazon before you order.', 'Exchange rate checked with the Bank of Jamaica (22 Oct): still J$162 per US$ with the card fee.'] },
    { d: '2026-10-23', t: 'OMGym PRO', b: ['New PRO section for lifters with 3+ years of training: choose cut, lean bulk or maintain, with higher protein on a cut, harder training weeks and weekly check-ins.', 'US$10 a month. Tap PRO at the top, create your invoice, pay by Scotiabank transfer or PayPal, and send your proof on WhatsApp.', 'PRO opens for 3 days while OMGym checks your payment, then runs for the month you paid for. Nothing renews by itself.'] },
    { d: '2026-10-23', t: 'Store: flavours, pictures, order links', b: ['Choose your flavour or glove size before adding to the bag.', 'Every Store item has a picture.', 'Your WhatsApp order now includes an order number and a link so OMGym can order exactly what you picked.'] },
    { d: '2026-10-23', t: 'OMGym Store', b: ['New Store tab: protein powder, creatine, pre-workout and gym gear, delivered to Jamaica in about 1–2 weeks.', 'Prices include shipping, customs duty and GCT. Order on WhatsApp.'] },
    { d: '2026-10-23', t: 'Supermarket packs and shellfish', b: ['Prices are now quoted per pack (a 2 kg bag of rice, a whole chicken, a tin of mackerel), with the store and date for each.', 'Shellfish added to allergies.', 'A rest timer starts when you tick a set; a week view shows your training days.', 'Each exercise links to demo videos. Plates keep a proper portion of starch.'] },
    { d: '2026-10-22', t: 'First version', b: ['Workouts, meals, shopping list, weigh-ins and calorie targets.'] }
  ];
  // "What's new" button: each entry is known by its date and title; the viewer's last seen key is kept in their browser.
  function changeKey(c) { return c.d + ' ' + c.t; }
  // How many entries the viewer has not seen yet (all of them on a first visit).
  function unseenChanges(list, lastKey) {
    list = list || CHANGES;
    if (!lastKey) return list.length;
    for (var i = 0; i < list.length; i++) if (changeKey(list[i]) === lastKey) return i;
    // the entry was renamed or removed: count entries dated after the last one seen
    var d = String(lastKey).slice(0, 10);
    return list.filter(function (c) { return c.d > d; }).length;
  }
  var SLOTS = [
    { key: 'b', name: 'Breakfast', share: 0.25, pshare: 0.26 },
    { key: 'l', name: 'Lunch', share: 0.30, pshare: 0.33 },
    { key: 'd', name: 'Dinner', share: 0.30, pshare: 0.33 },
    { key: 's', name: 'Snack', share: 0.15, pshare: 0.08 }
  ];

  function excludedTags(p) {
    var t = (p.allergies || []).slice();
    if (p.diet === 'pescatarian') t.push('meat');
    if (p.diet === 'vegetarian') t.push('meat', 'fish');
    if (p.diet === 'vegan') t.push('meat', 'fish', 'egg', 'dairy');
    return t;
  }
  function allowedIng(id, ex) { var tags = ING[id].tags || []; return !tags.some(function (t) { return ex.indexOf(t) >= 0; }); }

  function priceTable(p, custom) {
    var region = p.region === 'US' ? 'US' : p.region === 'JM' ? 'JM' : 'OTHER';
    var base = region === 'OTHER' ? PRICES.US : PRICES[region];
    var meta = region === 'OTHER'
      ? { currency: 'custom', symbol: p.currencySymbol || '$', decimals: p.currencyDecimals != null ? p.currencyDecimals : 2, label: p.regionName || 'Your area' }
      : { currency: base.currency, symbol: base.symbol, decimals: base.decimals, label: base.label };
    var items = {};
    Object.keys(base.items).forEach(function (id) {
      var b = base.items[id];
      var it = { u: b.u, g: b.g, pr: b.pr, weighed: !!b.weighed, store: b.store, src: b.src, date: b.date, conf: b.conf, tier: b.tier || 1, name: b.name || ING[id].name, short: b.short };
      if (b.fromStore && STORE.paused && b.local) { it.pr = b.local.pr; it.store = b.local.store; it.src = b.local.src; it.date = b.local.date; it.conf = b.local.conf; }
      else if (b.fromStore) { var sp = productById(b.fromStore); if (sp) it.pr = landed(sp).price; }
      if (region === 'OTHER') { it.conf = 'placeholder'; it.store = 'Placeholder'; it.src = 'US price used as a placeholder. Enter what your store charges.'; }
      var c = custom && custom[id];
      if (c && typeof c.pr === 'number') {
        it.pr = c.pr; it.conf = 'yours'; it.store = c.store || 'Your store'; it.src = 'Your price' + (c.store ? ' at ' + c.store : ''); it.date = c.date || '';
        if (c.u && c.g > 0) { it.u = c.u; it.g = c.g; it.weighed = !!c.weighed; }
      }
      items[id] = it;
    });
    meta.stores = (base.stores || []).slice();
    return { region: region, meta: meta, items: items };
  }
  function ingName(pt, id) { return (pt && pt.items[id] && pt.items[id].name) || ING[id].name; }
  function shortName(id, pt) { return (pt && pt.items[id] && pt.items[id].short) || ING[id].short || ING[id].name.toLowerCase(); }
  function cap1(t) { return t.charAt(0).toUpperCase() + t.slice(1); }
  function budgetTier(p) { var b = +(p && p.budget); return b === 2 || b === 3 ? b : 1; }
  function cuisineOf(p) { var c = p && p.cuisine; if (c === 'jm' || c === 'us' || c === 'mix') return c; return p && p.region === 'JM' ? 'jm' : p && p.region === 'US' ? 'us' : 'mix'; }
  // what the planner may use: diet/allergy tags, budget level, foods ticked under "Foods I buy", and dish style
  function mealCtx(p, pt) {
    var ex = excludedTags(p), tier = budgetTier(p), likes = (p.likes || []).filter(function (id) { return ING[id]; });
    var blocked = {};
    Object.keys(ING).forEach(function (id) { var t = pt && pt.items[id] ? pt.items[id].tier || 1 : 1; if (t > tier && likes.indexOf(id) < 0) blocked[id] = 1; });
    return { ex: ex, tier: tier, likes: likes, blocked: blocked, cu: cuisineOf(p), spread: BUDGETS[tier].spread, plantDiet: p.diet === 'vegetarian' || p.diet === 'vegan' };
  }
  function okIng(id, c) { return allowedIng(id, c.ex) && !c.blocked[id]; }
  function costPerGram(pt, id) { var it = pt.items[id]; return it.pr / it.g / ING[id].y; } // per edible gram

  function solveMeal(tpl, protId, carbId, kT, pT, ex, c) {
    var fixed = [];
    tpl.fx.forEach(function (f) {
      var id = f[0];
      if (!allowedIng(id, ex)) return;
      if (c && c.blocked[id]) { if (f[3] && okIng(f[3], c)) id = f[3]; else if (f[2]) return; }
      if (id !== protId && id !== carbId && !fixed.some(function (x) { return x.id === id; })) fixed.push({ id: id, g: f[1] });
    });
    var kF = 0, pF = 0;
    fixed.forEach(function (f) { kF += ING[f.id].k * f.g / 100; });
    if (kF > 0.4 * kT) { var sc = 0.4 * kT / kF; fixed.forEach(function (f) { f.g = Math.max(5, Math.round(f.g * sc / 5) * 5); }); }
    kF = 0;
    fixed.forEach(function (f) { kF += ING[f.id].k * f.g / 100; pF += ING[f.id].p * f.g / 100; });
    var P = ING[protId], C = ING[carbId];
    var a = P.k / 100, b = C.k / 100, c = P.p / 100, d = C.p / 100;
    var K = kT - kF, Q = pT - pF;
    var det = a * d - b * c;
    var xp, xc;
    var pMax = protId === 'pb' ? 40 : protId === 'redpeas' ? 150 : protId === 'egg' ? 200 : protId === 'milk' ? 350 : protId === 'whey' ? 47 : protId === 'greekyog' ? 400 : protId === 'cottage' ? 340 : protId === 'soya' ? 80 : protId === 'chickpeas' ? 360 : protId === 'tofu' ? 300 : protId === 'cornbeef' ? 170 : protId === 'liver' || protId === 'kidney' ? 200 : 260;
    var pMin = protId === 'egg' ? 50 : protId === 'pb' ? 10 : protId === 'whey' ? 25 : protId === 'soya' ? 20 : 30;
    var weak = (c / a) < 2 * (d / b); // protein item barely more protein-dense than the starch
    if (weak) { xp = 0.4 * K / a; }
    else if (Math.abs(det) > 1e-6) { xp = (K * d - b * Q) / det; } else { xp = pMax; }
    if (!isFinite(xp)) xp = pMax;
    var lean = P.p / P.k >= 0.09; // chicken, tinned fish
    xp = Math.min(xp, (lean ? 0.65 : 0.6) * K / a); // protein food never crowds out the whole plate
    xp = Math.max(pMin, Math.min(pMax, xp));
    if (protId === 'egg') { xp = Math.max(50, Math.round(xp / 50) * 50); if (a * xp > 0.7 * K && xp > 50) xp -= 50; }
    xc = (K - a * xp) / b;
    var isBread = carbId === 'bread' || carbId === 'wwbread' || carbId === 'sourdough';
    var cMax = isBread ? 160 : carbId === 'rbanana' ? 240 : carbId === 'berries' ? 250 : (C.k > 300 ? 160 : 450);
    var cMin = Math.max(isBread ? 32 : 15, Math.round(0.22 * K / b)); // at least ~22% of the meal from the starch
    xc = Math.max(cMin, Math.min(cMax, xc));
    if (carbId === 'bread') xc = Math.round(xc / 20) * 20;
    else if (carbId === 'sourdough') xc = Math.max(40, Math.round(xc / 40) * 40);
    else if (carbId === 'wwbread') xc = Math.max(32, Math.round(xc / 32) * 32);
    else if (carbId === 'tortilla') xc = Math.max(49, Math.min(147, Math.round(xc / 49) * 49));
    else xc = Math.round(xc / 5) * 5;
    if (protId === 'whey') xp = Math.max(25, Math.round(xp / 15.5) * 15.5);
    else if (protId !== 'egg') xp = Math.round(xp / 5) * 5;
    var items = [{ id: protId, g: xp, role: 'protein' }, { id: carbId, g: xc, role: 'carb' }].concat(fixed.map(function (f) { return { id: f.id, g: f.g, role: 'fixed' }; }));
    return items;
  }

  function mealTotals(items, pt) {
    var t = { k: 0, p: 0, c: 0, f: 0, cost: 0 };
    items.forEach(function (it) {
      var I = ING[it.id];
      t.k += I.k * it.g / 100; t.p += I.p * it.g / 100; t.c += I.c * it.g / 100; t.f += I.f * it.g / 100;
      it.cost = costPerGram(pt, it.id) * it.g; it.buyG = it.g / I.y;
      t.cost += it.cost;
    });
    return t;
  }

  function slotOptions(slotKey, ex, c) {
    var s = slotKey === 'l' || slotKey === 'd' ? 'ld' : slotKey;
    var plantOk = ex.indexOf('meat') >= 0 || ex.indexOf('egg') >= 0;
    var base = MEALS.filter(function (m) {
      if (m.slot !== s) return false;
      if (m.plant && !plantOk) return false;
      if (!m.pr.some(function (id) { return allowedIng(id, ex); })) return false;
      if (!m.cb.some(function (id) { return allowedIng(id, ex); })) return false;
      return m.fx.every(function (f) { return f[2] || allowedIng(f[0], ex); });
    });
    if (!c) return base;
    var cuOk = function (m) { return !m.cu || c.cu === 'mix' || m.cu === c.cu; };
    var fits = function (m) {
      return m.pr.some(function (id) { return okIng(id, c); }) && m.cb.some(function (id) { return okIng(id, c); }) &&
        m.fx.every(function (f) { return f[2] || okIng(f[0], c) || (f[3] && okIng(f[3], c)) || !allowedIng(f[0], c.ex); });
    };
    // need at least two dishes (lunch and dinner differ); widen to other dish styles, then ignore budget, if short
    var tries = [function (m) { return cuOk(m) && fits(m); }, fits, cuOk];
    var want = s === 'ld' ? 2 : 1, got = [];
    for (var i = 0; i < tries.length; i++) { var r = base.filter(tries[i]); if (r.length >= want) return r; if (r.length > got.length) got = r; }
    return got.length ? (base.length > got.length && got.length < want ? base : got) : base;
  }
  function usesLike(m, c) {
    if (!c.likes.length) return false;
    var ids = m.pr.concat(m.cb, m.fx.map(function (f) { return f[0]; }));
    return ids.some(function (id) { return c.likes.indexOf(id) >= 0 && allowedIng(id, c.ex); });
  }

  function planDay(dateStr, p, T, pt, swaps) {
    var c = mealCtx(p, pt), ex = c.ex;
    var dn = dayNum(dateStr);
    var sw = (swaps && swaps[dateStr]) || {};
    var meals = [];
    var usedIds = {};
    SLOTS.forEach(function (slot, si) {
      // PRO: a meal the person built themselves for this day and slot ("Build my own meal")
      var cdef = sw['c' + slot.key];
      if (cdef && slot.key !== 's') { var bm = builtMeal(cdef, p, T, pt, slot.key); if (bm.ok) { meals.push({ slot: slot, tpl: { id: 'custom', name: bm.name, fx: [], custom: true }, custom: true, def: cdef, items: bm.items, tot: bm.tot, options: 1, protId: bm.protId, carbId: bm.baseId, kT: bm.kT, pT: bm.pT, how: bm.how }); return; } }
      var opts = slotOptions(slot.key, ex, c);
      if (!opts.length) { meals.push({ slot: slot, empty: true }); return; }
      var base = hash(dn * 7 + si * 131 + (slot.key === 'd' ? 3 : 0)) % opts.length;
      // foods the person buys come up about two days in three
      var liked = opts.filter(function (m) { return usesLike(m, c); });
      if (liked.length && hash(dn * 5 + si * 17) % 3 !== 0) base = opts.indexOf(liked[hash(dn * 11 + si) % liked.length]);
      var k = (base + (sw[slot.key] || 0)) % opts.length;
      var tries = 0;
      while (usedIds[opts[k].id] && tries < opts.length) { k = (k + 1) % opts.length; tries++; }
      var tpl = opts[k]; usedIds[tpl.id] = 1;
      var pick = function (list) { var a = list.filter(function (id) { return okIng(id, c); }); return a.length ? a : list.filter(function (id) { return allowedIng(id, ex); }); };
      var prots = pick(tpl.pr).sort(function (a, b) { return costPerGram(pt, a) / ING[a].p - costPerGram(pt, b) / ING[b].p; });
      var likedP = prots.filter(function (id) { return c.likes.indexOf(id) >= 0; });
      var protId;
      if (likedP.length) protId = likedP[hash(dn * 3 + si) % likedP.length];
      else {
        // rotate among options within the budget level's spread of the cheapest cost per gram of protein
        var cheapest = costPerGram(pt, prots[0]) / ING[prots[0]].p;
        // plant diets may pay up to 4x the cheapest protein per gram for a denser one (US TVP vs dried beans)
        var near = prots.filter(function (id) { return costPerGram(pt, id) / ING[id].p <= cheapest * (c.plantDiet ? Math.max(c.spread, 4) : c.spread); });
        // Standard, Premium and PRO plans keep to the protein-dense choices in each dish (tuna over eggs, chicken over peas).
        // Vegetarian and vegan plans do too at every level (soya chunks over peas), because plant diets otherwise fall far short of protein.
        if (c.tier > 1 || T.pro || c.plantDiet) {
          var dens = function (id) { return ING[id].p / ING[id].k; };
          var best = Math.max.apply(null, near.map(dens));
          var dense = near.filter(function (id) { return dens(id) >= (c.tier > 2 || T.pro ? 0.8 : 0.65) * best; });
          if (dense.length) near = dense;
        }
        protId = near[hash(dn * 3 + si) % near.length];
      }
      // carb: a liked one if any, else rotate among the two cheapest per kcal
      var carbs = pick(tpl.cb).sort(function (a, b) { return costPerGram(pt, a) / ING[a].k - costPerGram(pt, b) / ING[b].k; });
      var likedC = carbs.filter(function (id) { return c.likes.indexOf(id) >= 0; });
      var carbId = likedC.length ? likedC[hash(dn + si) % likedC.length] : carbs[hash(dn + si) % Math.min(2, carbs.length)];
      var kT = T.kcal * slot.share, pT = T.protein * slot.pshare;
      var items = solveMeal(tpl, protId, carbId, kT, pT, ex, c);
      var tot = mealTotals(items, pt);
      meals.push({ slot: slot, tpl: tpl, items: items, tot: tot, options: opts.length, protId: protId, carbId: carbId, kT: kT, pT: pT, how: (tpl.hows && tpl.hows[protId]) || tpl.how });
    });
    // second pass: if the day is short on protein, lean harder on the lean-protein meals
    var pSum = meals.reduce(function (a, m) { return a + (m.tot ? m.tot.p : 0); }, 0);
    var short = T.protein - pSum;
    if (short > 0.05 * T.protein) {
      var leanMeals = meals.filter(function (m) { return m.tot && !m.custom && ING[m.protId].p / ING[m.protId].k >= 0.09; });
      leanMeals.forEach(function (m) {
        var items2 = solveMeal(m.tpl, m.protId, m.carbId, m.kT, m.pT + short / leanMeals.length, ex, c);
        var tot2 = mealTotals(items2, pt);
        if (tot2.p > m.tot.p) { m.items = items2; m.tot = tot2; }
      });
    }
    if (T.pro) proTopUp(meals, T, pt, c, dn);
    meals.forEach(function (m) { if (m.tpl && !m.custom) m.name = mealName(m, pt); else if (m.custom) m.name = m.tpl.name; });
    // method lines for optional ingredients only when they made it onto the plate (allergies and budget can drop them)
    meals.forEach(function (m) { if (m.tpl && m.tpl.howIf && !(m.tpl.hows && m.tpl.hows[m.protId])) { var has = {}; m.items.forEach(function (it) { has[it.id] = 1; }); Object.keys(m.tpl.howIf).forEach(function (id) { if (has[id]) m.how += m.tpl.howIf[id]; }); } });
    var day = { k: 0, p: 0, c: 0, f: 0, cost: 0 };
    meals.forEach(function (m) { if (m.tot) ['k', 'p', 'c', 'f', 'cost'].forEach(function (x) { day[x] += m.tot[x]; }); });
    return { date: dateStr, meals: meals, tot: day, budget: c.tier, cuisine: c.cu };
  }
  // PRO: the higher protein target (2.0–2.3 g/kg) is hard to reach with ordinary dishes inside a calorie deficit.
  // Add one protein top-up to the snack and trim starch in the other meals by the same calories.
  var TOPUP = { soya: { g: 50, step: 25, what: 'soya chunks (soaked) in a stew or soup' }, whey: { g: 31, step: 15.5, what: '1 scoop whey in water' }, tuna: { g: 142, step: 71, what: '1 tin of tuna' }, greekyog: { g: 250, step: 25, what: 'a bowl of Greek yogurt' }, cottage: { g: 225, step: 25, what: 'a cup of cottage cheese' }, sardines: { g: 106, step: 106, what: '1 tin of sardines' }, chickbreast: { g: 120, step: 20, what: 'extra chicken breast' }, redpeas: { g: 60, step: 20, what: 'extra red peas' } };
  function proTopUp(meals, T, pt, c, dn) {
    var have = meals.reduce(function (a, m) { return a + (m.tot ? m.tot.p : 0); }, 0);
    var gap = T.protein - have;
    if (gap < 0.04 * T.protein) return;
    var host = meals.filter(function (m) { return m.tot && m.slot.key === 's'; })[0] || meals.filter(function (m) { return m.tot && !m.custom; }).slice(-1)[0];
    if (!host) return;
    var opts = Object.keys(TOPUP).filter(function (id) { return okIng(id, c) && pt.items[id]; });
    var animal = opts.filter(function (id) { return id !== 'redpeas' && id !== 'soya'; });
    if (animal.length) opts = animal; // plant top-ups (soya chunks, then peas) only when nothing else fits (vegan, or vegetarian on a Budget level)
    if (!opts.length) return;
    var cpp = function (id) { return costPerGram(pt, id) / ING[id].p; };
    opts.sort(function (a, b) { return cpp(a) - cpp(b); });
    var liked = opts.filter(function (id) { return c.likes.indexOf(id) >= 0; });
    var pool = liked.length ? liked : opts.filter(function (id, i) { return i < 2 || cpp(id) <= cpp(opts[0]) * c.spread; });
    var id = pool[hash(dn * 13 + 7) % pool.length], tu = TOPUP[id];
    var g = Math.min(tu.g, gap / (ING[id].p / 100));
    g = Math.max(tu.step, Math.round(g / tu.step) * tu.step);
    var addK = ING[id].k * g / 100;
    host.items.push({ id: id, g: g, role: 'topup' });
    host.topup = tu.what;
    // take the same calories out of the starch in the other meals (never below half the original portion)
    var others = meals.filter(function (m) { return m.tot && m !== host && !m.custom; });
    var carbK = others.reduce(function (a, m) { var it = m.items.filter(function (x) { return x.role === 'carb'; })[0]; return a + (it ? ING[it.id].k * it.g / 100 : 0); }, 0);
    others.forEach(function (m) {
      var it = m.items.filter(function (x) { return x.role === 'carb'; })[0]; if (!it || !carbK) return;
      var kNow = ING[it.id].k * it.g / 100, cut = addK * kNow / carbK;
      var g2 = Math.max(it.g / 2, it.g - cut / (ING[it.id].k / 100));
      it.g = it.id === 'wwbread' ? Math.max(32, Math.round(g2 / 32) * 32) : it.id === 'bread' ? Math.max(40, Math.round(g2 / 20) * 20) : it.id === 'sourdough' ? Math.max(40, Math.round(g2 / 40) * 40) : Math.round(g2 / 5) * 5;
      m.tot = mealTotals(m.items, pt);
    });
    host.tot = mealTotals(host.items, pt);
  }
  function mealName(m, pt) {
    var fx = m.items.filter(function (it) { return it.role === 'fixed' && ING[it.id].grp === 'Vegetables & fruit'; })[0];
    var t = (m.tpl.names && m.tpl.names[m.protId]) || m.tpl.name;
    // nameIf (fixed 2026-12-25): a name that mentions optional foods follows what is actually in the meal, so a peanut
    // allergy never shows "peanut butter" in the dish name
    if (m.tpl.nameIf) { var has = {}; m.items.forEach(function (it) { has[it.id] = 1; }); var alt = m.tpl.nameIf.filter(function (a) { return a[0].every(function (id) { return has[id]; }); })[0]; if (alt) t = alt[1]; }
    t = t.replace('{p}', shortName(m.protId, pt)).replace('{c}', shortName(m.carbId, pt)).replace('{f}', fx ? shortName(fx.id, pt) : 'vegetables');
    return cap1(t);
  }
  // Food actually eaten in a week at each budget level (so people can see what Premium costs)
  function weekCostByTier(start, p, T, pt, swaps) {
    var out = {};
    [1, 2, 3].forEach(function (t) {
      var q = {}; Object.keys(p).forEach(function (k) { q[k] = p[k]; }); q.budget = t;
      var e = 0; for (var i = 0; i < 7; i++) e += planDay(addDays(start, i), q, T, pt, swaps).tot.cost;
      out[t] = e;
    });
    return out;
  }

  function shoppingList(startDate, nDays, p, T, pt, swaps) {
    var need = {};
    var total = 0, days = [];
    for (var i = 0; i < nDays; i++) {
      var d = addDays(startDate, i);
      var plan = planDay(d, p, T, pt, swaps);
      days.push(plan);
      plan.meals.forEach(function (m) { (m.items || []).forEach(function (it) { need[it.id] = (need[it.id] || 0) + it.buyG; }); });
    }
    var rows = Object.keys(need).map(function (id) {
      var it = pt.items[id], g = need[id];
      var qty, cost, qtyText;
      if (it.weighed) {
        var lb = g / 453.6;
        var lbR = Math.max(0.5, Math.ceil(lb * 2) / 2);
        qty = lbR; cost = lbR * 453.6 * it.pr / it.g;
        qtyText = lbR + ' lb, weighed (' + Math.round(lbR * 0.4536 * 10) / 10 + ' kg)';
      } else {
        qty = Math.max(1, Math.ceil(g / it.g - 0.05));
        cost = qty * it.pr; qtyText = qty + ' × ' + it.u;
      }
      total += cost;
      return { id: id, name: ingName(pt, id), grp: ING[id].grp, needG: g, qty: qty, qtyText: qtyText, cost: cost, price: it };
    });
    var order = ['Proteins', 'Starches', 'Ground provisions', 'Vegetables & fruit', 'Pantry'];
    rows.sort(function (a, b) { return order.indexOf(a.grp) - order.indexOf(b.grp) || b.cost - a.cost; });
    var eaten = days.reduce(function (a, d) { return a + d.tot.cost; }, 0);
    return { rows: rows, total: total, eatenCost: eaten, days: days };
  }

  /* ---------- store: supplements and gym gear bought on Amazon, shipped by a forwarder ---------- */
  // Pricing per item: Amazon price + US sales tax, converted to J$; freight per lb; Jamaica Customs charges on CIF;
  // then the seller's markup on the landed cost, rounded up.
  var STORE = {
    fx: 162, fxDate: '2026-12-23', fxNote: 'J$158.99 per US$ (Bank of Jamaica, 23 Dec 2026, the latest published rate found on 25 Dec: J$159.79 per the Jamaica Observer Forex report of the BOJ daily trading summary; buying not given, so the midpoint uses the usual ~J$1.6 buy/sell spread) plus about 2% card fee',
    freightPerLb: 600, freightNote: 'Freight forwarder rate, J$600 per lb (owner)',
    usSalesTax: 0.07, usTaxNote: 'Miami-Dade sales tax 7% on Amazon orders to a Florida forwarder; refundable through tax-exempt@amazon.com with the airway bill',
    duty: 0.20, gct: 0.15, scf: 0.003, envLevy: 0.0085, stampDuty: 100, stampOver: 5500,
    dutyNote: 'Jamaica Customs: 20% import duty, 15% GCT on CIF + duty, 0.3% standards fee and 0.85% environmental levy on CIF (levy raised from 0.5% on 1 Oct 2026), J$100 stamp duty when CIF is over J$5,500',
    markup: 0.15, roundTo: 50,
    whatsapp: '16582184432', // owner's WhatsApp, international form (+1 658 218 4432)
    orderBase: 'https://876lab.github.io/omgym/', // order links always open the public site
    leadTime: 'about 1–2 weeks',
    // Owner paused all Store sales on 24 Oct 2026 until import costs come down (see the import research doc).
    // While paused: no prices, no Add to bag, no WhatsApp orders, no add-on prompts. Saved bags are kept.
    // To reopen, set paused: false.
    paused: true,
    pauseNote: 'The OMGym Store is paused while we find a cheaper way to bring products into Jamaica, so we can offer better prices. Your bag is saved for when we reopen.'
  };
  // usd: typical Amazon price (check on Amazon before ordering), lb: billed shipping weight.
  var PRODUCTS = [
    { id: 'on-whey-5', pic: 'tub', q: 'Optimum Nutrition Gold Standard 100% Whey Protein 5 lb', vlabel: 'Flavour', variants: [{ id: 'drc', label: 'Double Rich Chocolate', asin: 'B000QSNYGI' }, { id: 'emc', label: 'Extreme Milk Chocolate', asin: 'B000QSTBNS' }, { id: 'vic', label: 'Vanilla Ice Cream', asin: 'B000GISU1M' }, { id: 'str', label: 'Delicious Strawberry', asin: 'B000QSRO1Y' }], cat: 'protein', name: 'Optimum Nutrition Gold Standard 100% Whey', size: '5 lb tub · 74 servings', usd: 114.99, lb: 6, servings: 74, perServing: '24 g protein a scoop', tags: ['dairy'], desc: 'The best-known whey. One scoop in water or milk after training.', src: 'Amazon price on the WheyIndex tracker, US$114.99 (top of its range); Optimum Nutrition\'s own store sells a tub for US$131.99 (2-pack price, 23 Oct 2026)', date: '2026-10-01', conf: 'tracker' },
    { id: 'on-whey-2', pic: 'tub', q: 'Optimum Nutrition Gold Standard 100% Whey Protein 2 lb', vlabel: 'Flavour', variants: [{ id: 'drc', label: 'Double Rich Chocolate' }, { id: 'vic', label: 'Vanilla Ice Cream' }, { id: 'emc', label: 'Extreme Milk Chocolate' }], cat: 'protein', name: 'Optimum Nutrition Gold Standard 100% Whey', size: '2 lb tub · 29 servings', usd: 64.99, lb: 3, servings: 29, perServing: '24 g protein a scoop', tags: ['dairy'], desc: 'Smaller tub to try a flavour first.', src: 'Vitacost US$64.99 (Amazon could not be read)', date: '2026-10-23', conf: 'retailer' },
    { id: 'iso100-5', pic: 'tub', q: 'Dymatize ISO100 Hydrolyzed Whey Isolate 5 lb', vlabel: 'Flavour', variants: [{ id: 'gch', label: 'Gourmet Chocolate' }, { id: 'gva', label: 'Gourmet Vanilla' }, { id: 'fbr', label: 'Fudge Brownie' }], cat: 'protein', name: 'Dymatize ISO100 Hydrolyzed Whey Isolate', size: '5 lb tub · 71 servings', usd: 119.99, lb: 6, servings: 71, perServing: '25 g protein a scoop', tags: ['dairy'], desc: 'Whey isolate: very low lactose, mixes thin.', src: 'Amazon US$109.99 on the Rocketium tracker (Jan 2026); Walmart lists US$203.98 (Oct 2026, likely a marketplace seller). Kept at US$119.99 until checked on Amazon', date: '2026-01-29', conf: 'estimate' },
    { id: 'orgain-plant', pic: 'plant', q: 'Orgain Organic Plant Based Protein Powder 2.03 lb', vlabel: 'Flavour', variants: [{ id: 'ccf', label: 'Creamy Chocolate Fudge' }, { id: 'vb', label: 'Vanilla Bean' }], cat: 'protein', name: 'Orgain Organic Plant-Based Protein', size: '2.03 lb tub · 20 servings', usd: 32.99, lb: 3, servings: 20, perServing: '21 g protein a scoop', tags: [], desc: 'Pea, rice and chia protein. Dairy-free and vegan.', src: 'Vitacost US$32.99 (Amazon could not be read)', date: '2026-10-23', conf: 'retailer' },
    { id: 'on-creatine', pic: 'jar', q: 'Optimum Nutrition Micronized Creatine Monohydrate Powder Unflavored 600g', cat: 'creatine', name: 'Optimum Nutrition Micronized Creatine', size: '600 g · 120 servings', usd: 34.99, lb: 2, servings: 120, perServing: '5 g creatine a scoop', tags: [], desc: 'The most researched supplement for strength. 5 g a day, any time.', src: 'Walmart US$32.50; kept at US$34.99 to allow for Amazon\'s price moving', date: '2026-10-23', conf: 'retailer' },
    { id: 'nutricost-creatine', pic: 'jar', q: 'Nutricost Creatine Monohydrate Micronized Powder 500g', cat: 'creatine', name: 'Nutricost Creatine Monohydrate', size: '500 g · 100 servings', usd: 19.95, lb: 1.5, servings: 100, perServing: '5 g creatine a scoop', tags: [], desc: 'Budget creatine, same active ingredient.', src: 'Typical Amazon price, not yet confirmed', date: '2026-10-22', conf: 'estimate' },
    { id: 'c4-original', pic: 'bolt', q: 'Cellucor C4 Original Pre Workout Powder 60 Servings', vlabel: 'Flavour', variants: [{ id: 'fp', label: 'Fruit Punch' }, { id: 'ibr', label: 'Icy Blue Razz' }, { id: 'cl', label: 'Cherry Limeade' }], cat: 'preworkout', name: 'Cellucor C4 Original Pre-Workout', size: '60 servings', usd: 42.99, lb: 1.5, servings: 60, perServing: '150 mg caffeine a scoop', tags: [], stim: true, desc: 'Energy before training. Contains caffeine: skip coffee that day.', src: 'Amazon list price US$49.99, often US$29.99 before coupons (Slickdeals, Apr 2026)', date: '2026-04-07', conf: 'estimate' },
    { id: 'gloves', pic: 'gloves', q: 'weightlifting gloves padded palm wrist support men women', vlabel: 'Size', variants: [{ id: 's', label: 'Small' }, { id: 'm', label: 'Medium' }, { id: 'l', label: 'Large' }, { id: 'xl', label: 'XL' }], cat: 'gear', name: 'Weightlifting gloves', size: 'Padded palm, wrist strap · S–XL', usd: 19.99, lb: 0.5, tags: [], desc: 'Better grip on bars and dumbbells, fewer calluses.', src: 'Typical Amazon price for this kind of item, not yet confirmed', date: '2026-10-22', conf: 'estimate' },
    { id: 'jump-rope', pic: 'rope', q: 'adjustable speed jump rope steel cable ball bearing', cat: 'gear', name: 'Adjustable speed jump rope', size: 'Steel cable, ball-bearing handles', usd: 9.99, lb: 0.5, tags: [], desc: 'Ten minutes of skipping covers a cardio finisher anywhere.', src: 'Typical Amazon price for this kind of item, not yet confirmed', date: '2026-10-22', conf: 'estimate' },
    { id: 'bands', pic: 'bands', q: 'resistance loop exercise bands set of 5', cat: 'gear', name: 'Resistance loop bands', size: 'Set of 5 strengths', usd: 12.99, lb: 0.5, tags: [], desc: 'Warm-ups, glute work and home sessions.', src: 'Typical Amazon price for this kind of item, not yet confirmed', date: '2026-10-22', conf: 'estimate' },
    { id: 'shaker', pic: 'shaker', q: 'BlenderBottle Classic Shaker Bottle 28 oz', cat: 'gear', name: 'BlenderBottle Classic shaker', size: '28 oz with whisk ball', usd: 9.99, lb: 0.5, tags: [], desc: 'Lump-free protein shakes.', src: 'Typical Amazon price for this kind of item, not yet confirmed', date: '2026-10-22', conf: 'estimate' },
    { id: 'straps', pic: 'straps', q: 'lifting straps padded cotton pair', cat: 'gear', name: 'Lifting straps', size: 'Padded cotton, pair', usd: 9.99, lb: 0.5, tags: [], desc: 'Hold heavier rows and deadlifts when grip gives out first.', src: 'Typical Amazon price for this kind of item, not yet confirmed', date: '2026-10-22', conf: 'estimate' },
    { id: 'wraps', pic: 'wraps', q: 'wrist wraps weightlifting 18 inch pair', cat: 'gear', name: 'Wrist wraps', size: '18 in, pair', usd: 11.99, lb: 0.5, tags: [], desc: 'Support for pressing days.', src: 'Typical Amazon price for this kind of item, not yet confirmed', date: '2026-10-22', conf: 'estimate' }
  ];
  var PRODUCT_PRICES_NOTE = 'Amazon blocks automated price checks, so each price comes from a price tracker or another US store, with its date. Confirm on Amazon before ordering, especially items marked "confirm".';
  // How sure each Amazon price is, and whether it needs checking again (over 30 days old or never confirmed).
  var PRICE_CONF = { amazon: 'Seen on Amazon', tracker: 'Amazon price tracker', retailer: 'Another US store', estimate: 'Estimate' };
  function priceCheck(prod, todayStr) {
    var age = prod.date ? dayNum(todayStr) - dayNum(prod.date) : null;
    var stale = age == null || age > 30;
    return { label: PRICE_CONF[prod.conf] || 'Estimate', age: age, stale: stale, confirm: prod.conf !== 'amazon' || stale };
  }

  function landed(prod, cfg) {
    cfg = cfg || STORE;
    var usd = prod.usd * (1 + cfg.usSalesTax);
    var goods = usd * cfg.fx;
    var freight = prod.lb * cfg.freightPerLb;
    var cif = goods + freight;
    var duty = cif * cfg.duty;
    var gct = (cif + duty) * cfg.gct;
    var fees = cif * (cfg.scf + cfg.envLevy) + (cif > cfg.stampOver ? cfg.stampDuty : 0);
    var cost = goods + freight + duty + gct + fees;
    var price = Math.ceil(cost * (1 + cfg.markup) / cfg.roundTo) * cfg.roundTo;
    return { usd: prod.usd, usTax: prod.usd * cfg.usSalesTax, goods: goods, freight: freight, cif: cif, duty: duty, gct: gct, fees: fees, cost: cost, price: price, profit: price - cost, perServing: prod.servings ? price / prod.servings : null };
  }
  // what a person may see: stimulants hidden for under-18, pregnancy or a health-screen "yes"; allergy and diet flags
  function productView(prod, p) {
    var ex = excludedTags(p || {});
    var blocked = !!prod.stim && p && (p.age < 18 || p.pregnant || (p.parq || []).some(Boolean));
    var conflict = prod.tags.filter(function (t) { return ex.indexOf(t) >= 0; });
    return { hidden: blocked, conflict: conflict };
  }
  // Encode for links sent on WhatsApp, which treats * _ ~ as formatting marks.
  function waSafe(x) { return encodeURIComponent(x).replace(/[!'()*~_]/g, function (c) { return '%' + c.charCodeAt(0).toString(16).toUpperCase(); }); }
  // Bag keys are "productId.variantId" ("productId" for items with no choices).
  function productById(id) { return PRODUCTS.filter(function (x) { return x.id === id; })[0]; }
  function variantOf(prod, vid) {
    if (!prod || !prod.variants || !prod.variants.length) return null;
    return prod.variants.filter(function (v) { return v.id === vid; })[0] || prod.variants[0];
  }
  function cartKey(id, vid) { var pr = productById(id), v = variantOf(pr, vid); return v ? id + '.' + v.id : id; }
  function parseKey(key) {
    var i = key.indexOf('.'), id = i < 0 ? key : key.slice(0, i), pr = productById(id);
    if (!pr) return null;
    var v = variantOf(pr, i < 0 ? '' : key.slice(i + 1));
    return { key: cartKey(id, v && v.id), prod: pr, variant: v };
  }
  // merge old or duplicate keys into one line per product and flavour/size
  function normalizeCart(cart) {
    var out = {};
    Object.keys(cart || {}).forEach(function (k) {
      var q = Math.max(0, Math.min(50, Math.round(cart[k] || 0))), pk = parseKey(k);
      if (!q || !pk) return; out[pk.key] = (out[pk.key] || 0) + q;
    });
    return out;
  }
  function amazonLink(prod, variant) {
    if (variant && variant.asin) return { url: 'https://www.amazon.com/dp/' + variant.asin, exact: true };
    var text = (prod.q || prod.name + ' ' + prod.size.split(' · ')[0]) + (variant && prod.vlabel === 'Flavour' ? ' ' + variant.label : '');
    return { url: 'https://www.amazon.com/s?k=' + encodeURIComponent(text), exact: false };
  }
  function itemTitle(pk) { return pk.prod.name + ', ' + pk.prod.size.split(' · ')[0] + (pk.variant ? ', ' + pk.variant.label : ''); }
  function shortHash(str) { var h = 2166136261; for (var i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); } var a = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', o = ''; h = h >>> 0; for (var j = 0; j < 4; j++) { o += a[h % 32]; h = Math.floor(h / 32); } return o; }
  // Same bag, name and day always give the same order number.
  function orderId(cart, name, dateStr) { var c = normalizeCart(cart); return 'OM-' + dateStr.slice(5, 7) + dateStr.slice(8, 10) + '-' + shortHash(Object.keys(c).sort().map(function (k) { return k + ':' + c[k]; }).join(',') + '|' + (name || '').trim().toLowerCase()); }
  function orderUrl(cart, name, id, cfg) {
    cfg = cfg || STORE; var c = normalizeCart(cart);
    var o = Object.keys(c).map(function (k) { var pk = parseKey(k); return pk.prod.id + '.' + (pk.variant ? pk.variant.id : 'x') + '.' + c[k]; }).join(',');
    return cfg.orderBase + '?o=' + waSafe(o) + '&id=' + waSafe(id) + (name ? '&n=' + waSafe(name.trim().slice(0, 40)) : '');
  }
  function parseOrder(search) {
    var q = {}; String(search || '').replace(/^\?/, '').split('&').forEach(function (kv) { if (!kv) return; var i = kv.indexOf('='); try { q[decodeURIComponent(i < 0 ? kv : kv.slice(0, i))] = decodeURIComponent((i < 0 ? '' : kv.slice(i + 1)).replace(/\+/g, ' ')); } catch (e) { } });
    if (!q.o) return null;
    var lines = [];
    q.o.split(',').forEach(function (part) {
      var f = part.split('.'); if (f.length < 3) return;
      var pk = parseKey(f[1] === 'x' ? f[0] : f[0] + '.' + f[1]), n = Math.max(0, Math.min(50, parseInt(f[2], 10) || 0));
      if (pk && n) lines.push({ pk: pk, qty: n });
    });
    return { id: (q.id || '').slice(0, 20), name: (q.n || '').slice(0, 40), lines: lines };
  }
  function orderSummary(lines, cfg) {
    cfg = cfg || STORE; var t = { usd: 0, usdTax: 0, lb: 0, freight: 0, cost: 0, price: 0, profit: 0, items: 0 };
    lines.forEach(function (ln) { var l = landed(ln.pk.prod, cfg); t.items += ln.qty; t.usd += ln.pk.prod.usd * ln.qty; t.usdTax += (ln.pk.prod.usd + l.usTax) * ln.qty; t.lb += ln.pk.prod.lb * ln.qty; t.freight += l.freight * ln.qty; t.cost += l.cost * ln.qty; t.price += l.price * ln.qty; t.profit += l.profit * ln.qty; });
    return t;
  }
  function orderText(cart, cfg, name, dateStr) {
    cfg = cfg || STORE;
    var c = normalizeCart(cart), lines = [], total = 0;
    Object.keys(c).forEach(function (k) {
      var pk = parseKey(k), q = c[k], l = landed(pk.prod, cfg); total += l.price * q;
      lines.push(q + ' × ' + itemTitle(pk) + ' — J$' + (l.price * q).toLocaleString('en-US'));
    });
    if (!lines.length) return { text: '', total: 0, count: 0, id: '', url: '' };
    var id = orderId(c, name, dateStr || ymd(new Date())), url = orderUrl(c, name, id, cfg);
    var text = 'Hi! I would like to order from OMGym (order ' + id + '):\n' + lines.join('\n') + '\nTotal: J$' + total.toLocaleString('en-US') + (name ? '\nName: ' + name.trim() : '') + '\n\nOrder details for OMGym:\n' + url;
    return { text: text, total: total, count: lines.length, id: id, url: url };
  }

  /* ---------- PRO subscription: invoices, payment proof and signed unlock links ---------- */
  // The owner confirms each payment and sends a link signed with a private key only he holds.
  // The app checks the signature with this public key, so links cannot be made up or edited.
  var PRO = {
    priceUsd: 10, graceDays: 3, graceEveryDays: 30, remindDays: 5,
    boj: { rate: 159.79, date: '2026-12-23', note: 'Bank of Jamaica rate, 23 Dec 2026 (the latest published found on 25 Dec, via the Jamaica Observer Forex report of the BOJ daily trading summary)' },
    bank: { holder: 'CARGILL BROWN', bank: 'Scotiabank', type: 'Chequing', number: '90605 000606999', currency: 'JMD' },
    paypal: 'Cargill.brown@gmail.com', // owner's PayPal (US$)
    lynk: '', // owner's Lynk username (J$ at the BOJ rate); when set, Lynk is offered first
    showBank: true, // owner can switch off the Scotiabank details once Lynk is set
    whatsapp: '16582184432', seller: 'OMGym (Cargill Brown)',
    siteBase: 'https://876lab.github.io/omgym/',
    publicKey: {"kty":"EC","crv":"P-256","x":"oVa72ChdJEDPKrJlMC9_0KOg1JTQjz3Rb7_WrtnZAIs","y":"ga295EpCdNJYf1qRQquywceMLBTEzi3Y78K6w5KIRm4"},
    terms: [
      'PRO is month to month. Nothing renews by itself: you only pay when you want another month.',
      'To cancel, just don\'t renew. You keep PRO until the end of the period you paid for.',
      'No refunds for part of a month already started.',
      'Full refund if OMGym can\'t unlock PRO within 3 working days of receiving your correct payment, or if you paid twice for the same period.',
      'If the amount received is different (for example a bank fee), OMGym will contact you to sort out the difference.',
      'Keep your payment screenshot until PRO is unlocked. OMGym deletes it once the payment is checked.'
    ]
  };
  var PRO_METHODS = { lynk: 'Lynk', bns: 'Scotiabank transfer', pp: 'PayPal', cash: 'Cash' };
  // payment options the customer sees, in order
  function proPayMethods() { var m = []; if (PRO.lynk) m.push('lynk'); if (PRO.showBank || !PRO.lynk) m.push('bns'); m.push('pp'); return m; }
  function compact(d) { return d.replace(/-/g, ''); }
  var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function niceDay(dateStr) { var d = parseYmd(dateStr); return d.getDate() + ' ' + MON[d.getMonth()] + ' ' + d.getFullYear(); }
  function expand(c) { return /^\d{8}$/.test(c) ? c.slice(0, 4) + '-' + c.slice(4, 6) + '-' + c.slice(6, 8) : ''; }
  function addMonths(dateStr, n) {
    var d = parseYmd(dateStr), day = d.getDate();
    d.setDate(1); d.setMonth(d.getMonth() + n);
    var last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
    d.setDate(Math.min(day, last)); return ymd(d);
  }
  function newProId(rand) { var a = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', o = ''; for (var i = 0; i < 6; i++) o += a[Math.floor((rand || Math.random)() * 32) % 32]; return o; }
  function proJmd(usd, rate) { return Math.round(usd * rate * 100) / 100; }
  function invoiceNo(proId, startStr, seq) { return 'PRO-' + startStr.slice(2, 4) + startStr.slice(5, 7) + '-' + proId + '-' + seq; }
  // What the customer sends on WhatsApp with their payment screenshot.
  function proProofText(inv, method) {
    var jmd = proJmd(PRO.priceUsd, PRO.boj.rate);
    return 'OMGym PRO payment\nName: ' + inv.name + '\nInvoice: ' + inv.no + '\nPRO ID: ' + inv.id +
      '\nPeriod: ' + niceDay(inv.start) + ' to ' + niceDay(inv.until) + '\nAmount: US$' + PRO.priceUsd.toFixed(2) +
      (method === 'bns' || method === 'lynk' ? ' (J$' + jmd.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' at the Bank of Jamaica rate of J$' + PRO.boj.rate + ', ' + niceDay(PRO.boj.date) + ')' : '') +
      '\nPaid by: ' + (PRO_METHODS[method] || method) + '\nMy payment screenshot is attached.\n\nRef: OMPRO.' + inv.id + '.' + compact(inv.start) + '.' + compact(inv.until) + '.' + inv.no + '.' + method;
  }
  // Read a customer's message (pasted into the PRO Desk).
  function parseProof(text) {
    var m = String(text || '').match(/OMPRO\.([A-Z2-9]{6})\.(\d{8})\.(\d{8})\.(PRO-\d{4}-[A-Z2-9]{6}-\d{1,3})\.([a-z]+)/);
    if (!m) return null;
    var nm = String(text).match(/^Name:\s*(.+)$/m);
    return { id: m[1], start: expand(m[2]), until: expand(m[3]), no: m[4], method: m[5], name: nm ? nm[1].trim().slice(0, 40) : '' };
  }
  // The signed facts in an unlock link.
  var PRO_FIELDS = ['id', 's', 'u', 'inv', 'n', 'm', 'amt', 'cur', 'pd'];
  function proCanon(f) { return ['OMPRO1'].concat(PRO_FIELDS.map(function (k) { return String(f[k] == null ? '' : f[k]); })).join('|'); }
  function proLink(f, sigHex) { return PRO.siteBase + '?pro=1&' + PRO_FIELDS.map(function (k) { return k + '=' + waSafe(f[k] == null ? '' : f[k]); }).join('&') + '&sig=' + sigHex; }
  function parseProLink(search) {
    var q = {}; String(search || '').replace(/^\?/, '').split('&').forEach(function (kv) { if (!kv) return; var i = kv.indexOf('='); try { q[decodeURIComponent(i < 0 ? kv : kv.slice(0, i))] = decodeURIComponent((i < 0 ? '' : kv.slice(i + 1)).replace(/\+/g, ' ')); } catch (e) { } });
    if (q.pro !== '1' || !q.sig) return null;
    var f = {}; PRO_FIELDS.forEach(function (k) { f[k] = q[k] || ''; }); f.sig = q.sig; return f;
  }
  function hexToBytes(h) { if (!/^[0-9a-f]+$/i.test(h) || h.length % 2) return null; var b = new Uint8Array(h.length / 2); for (var i = 0; i < b.length; i++) b[i] = parseInt(h.substr(i * 2, 2), 16); return b; }
  function bytesToHex(b) { return Array.prototype.map.call(new Uint8Array(b), function (x) { return ('0' + x.toString(16)).slice(-2); }).join(''); }
  function subtle() { var c = (typeof crypto !== 'undefined' && crypto) || (typeof globalThis !== 'undefined' && globalThis.crypto); return c && c.subtle; }
  function proVerify(f, jwk) {
    var sb = subtle(), sig = hexToBytes(f && f.sig || '');
    if (!sb || !sig || sig.length !== 64) return Promise.resolve(false);
    if (!/^[A-Z2-9]{6}$/.test(f.id) || !expand(f.s) || !expand(f.u) || f.s > f.u) return Promise.resolve(false);
    return sb.importKey('jwk', jwk || PRO.publicKey, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify'])
      .then(function (k) { return sb.verify({ name: 'ECDSA', hash: 'SHA-256' }, k, sig, new TextEncoder().encode(proCanon(f))); })
      .catch(function () { return false; });
  }
  function proSign(f, privJwk) {
    var sb = subtle();
    return sb.importKey('jwk', privJwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign'])
      .then(function (k) { return sb.sign({ name: 'ECDSA', hash: 'SHA-256' }, k, new TextEncoder().encode(proCanon(f))); })
      .then(bytesToHex);
  }
  // PRO status on this phone from verified unlocks and a grace period.
  // unlocks: verified link fields for this phone's id; grace: {start} or null.
  function proStatus(todayStr, proId, unlocks, grace) {
    var t = compact(todayStr), best = null;
    (unlocks || []).forEach(function (f) { if (f.id === proId && f.s <= t && t <= f.u && (!best || f.u > best.u)) best = f; });
    var lastUntil = (unlocks || []).filter(function (f) { return f.id === proId; }).reduce(function (a, f) { return f.u > a ? f.u : a; }, '');
    if (best) {
      var left = dayNum(expand(best.u)) - dayNum(todayStr);
      return { active: true, via: 'paid', until: expand(best.u), daysLeft: left, renewSoon: left <= PRO.remindDays, lastUntil: expand(lastUntil) };
    }
    if (grace && grace.start) {
      var end = addDays(grace.start, PRO.graceDays);
      if (todayStr >= grace.start && todayStr < end) return { active: true, via: 'grace', until: end, daysLeft: dayNum(end) - dayNum(todayStr), renewSoon: false, lastUntil: expand(lastUntil) };
    }
    return { active: false, via: null, until: null, lastUntil: expand(lastUntil) };
  }
  function graceAllowed(todayStr, graceLog) {
    return !(graceLog || []).some(function (g) { return dayNum(todayStr) - dayNum(g) < PRO.graceEveryDays; });
  }
  // Next PRO period: starts when the current one ends, or today.
  function nextPeriod(todayStr, lastUntil, months) {
    var start = lastUntil && lastUntil >= todayStr ? lastUntil : todayStr;
    return { start: start, until: addMonths(start, months || 1) };
  }

  /* ---------- progress ---------- */
  function trend(weights, todayStr, windowDays) {
    windowDays = windowDays || 21;
    var t0 = dayNum(todayStr);
    var pts = weights.filter(function (w) { var dn = dayNum(w.d); return dn <= t0 && dn > t0 - windowDays; }).map(function (w) { return [dayNum(w.d), w.kg]; });
    if (pts.length < 4) return null;
    var span = pts[pts.length - 1][0] - pts[0][0];
    var xs = pts.map(function (q) { return q[0]; });
    if (Math.max.apply(null, xs) - Math.min.apply(null, xs) < 10) return null;
    var n = pts.length, sx = 0, sy = 0, sxx = 0, sxy = 0;
    pts.forEach(function (q) { sx += q[0]; sy += q[1]; sxx += q[0] * q[0]; sxy += q[0] * q[1]; });
    var slope = (n * sxy - sx * sy) / (n * sxx - sx * sx);
    var mean = sy / n;
    return { perWeek: slope * 7, n: n, span: span, mean: mean };
  }

  function suggestAdjust(T, tr, w) {
    if (!tr) return null;
    if (T.pro) {
      // PRO: weekly check-in against the chosen rate, 100 kcal steps
      var want = T.goalType === 'lose' ? -T.proRate * w : T.goalType === 'gain' ? T.proRate * w : 0;
      var gap = tr.perWeek - want, tol = Math.max(0.1, 0.0015 * w);
      if (T.goalType === 'lose' && T.floorApplied && gap > 0) return null;
      if (gap > tol) return { delta: -100, why: 'Your 3-week trend is ' + (tr.perWeek >= 0 ? '+' : '') + tr.perWeek.toFixed(2) + ' kg/week against a target of ' + (want >= 0 ? '+' : '') + want.toFixed(2) + '. Remove 100 kcal a day.' };
      if (gap < -tol) return { delta: 100, why: 'Your 3-week trend is ' + (tr.perWeek >= 0 ? '+' : '') + tr.perWeek.toFixed(2) + ' kg/week against a target of ' + (want >= 0 ? '+' : '') + want.toFixed(2) + '. Add 100 kcal a day.' };
      return null;
    }
    var planned = T.plannedWeeklyKg, actual = tr.perWeek;
    if (T.goalType === 'lose') {
      if (actual > planned * 0.4 && !T.floorApplied) return { delta: -150, why: 'You are losing ' + Math.abs(actual).toFixed(2) + ' kg/week against a plan of ' + Math.abs(planned).toFixed(2) + ' kg. A small cut of 150 kcal should get things moving.' };
      if (actual < -0.012 * w) return { delta: 150, why: 'You are losing faster than 1.2% of body weight a week. Adding 150 kcal protects muscle and energy.' };
    } else if (T.goalType === 'gain') {
      if (actual < planned * 0.4) return { delta: 100, why: 'Weight is climbing slower than planned. Add 100 kcal.' };
      if (actual > planned * 2) return { delta: -100, why: 'Weight is climbing faster than planned, so more of it is likely fat. Remove 100 kcal.' };
    } else {
      if (actual > 0.0025 * w) return { delta: -100, why: 'Your weight is creeping up. Trim 100 kcal to hold steady.' };
      if (actual < -0.0025 * w) return { delta: 100, why: 'Your weight is drifting down. Add 100 kcal to hold steady.' };
    }
    return null;
  }

  /* ---------- Build my own meal (free: build and check; PRO: fit to goal, add to the plan, save) ---------- */
  // Portions are a regular single serving; size multiplies the base and the protein (Small 0.7, Regular 1, Large 1.4).
  var BUILD = {
    bases: [
      { id: 'wrap', ing: 'tortilla', g: 98, label: 'Wrap', how: 'Warm the wraps in a dry pan, 20 seconds a side. Fill down the middle, fold the bottom up, then roll tightly.' },
      { id: 'bowl', ing: 'rice', g: 75, label: 'Rice bowl', how: 'Cook the rice: 1 cup rice to 2 cups water with a pinch of salt, covered on low for 18 min. Spoon into a bowl and pile the rest on top.' },
      { id: 'sandwich', ing: 'bread', g: 80, label: 'Sandwich', how: 'Toast the bread and layer the fillings, wettest ones in the middle so the bread stays crisp.' },
      { id: 'wwsandwich', ing: 'wwbread', g: 64, label: 'Whole-wheat sandwich', how: 'Toast the bread and layer the fillings, wettest ones in the middle so the bread stays crisp.' },
      { id: 'quinoa', ing: 'quinoa', g: 70, label: 'Quinoa bowl', how: 'Rinse the quinoa, then simmer 1 part quinoa to 2 parts water, covered, 15 min. Fluff with a fork and pile the rest on top.' },
      { id: 'sourdough', ing: 'sourdough', g: 80, label: 'Sourdough sandwich', how: 'Toast the sourdough and layer the fillings, wettest ones in the middle.' },
      { id: 'pasta', ing: 'pasta', g: 75, label: 'Pasta bowl', how: 'Boil the pasta in salted water 10 min, drain and toss with the rest.' },
      { id: 'provisions', ing: 'yam', g: 250, label: 'Boiled food', how: 'Peel and boil the yam 20 min until a fork goes in easily.' },
      { id: 'sweetpot', ing: 'sweetpot', g: 250, label: 'Sweet potato plate', how: 'Boil the sweet potato 20 min, or roast at 200°C for 35 min.' }
    ],
    proteins: { chickbreast: 120, chicken: 160, tuna: 100, egg: 100, beef: 120, turkey: 120, salmon: 120, sardines: 106, mackerel: 155, cottage: 150, soya: 50, chickpeas: 150, redpeas: 60, tofu: 150, cornbeef: 85, stewbeef: 140, liver: 120, fish: 150 },
    veg: { cabbage: 60, tomato: 60, onion: 30, callaloo: 60, carrot: 40, broccoli: 80, mixveg: 80, scallion: 10, lettuce: 40, cucumber: 60 },
    extras: { oil: 5, greekyog: 50, pb: 16 },
    prep: {
      chickbreast: 'Season the chicken breast with garlic, thyme, black pepper and a little salt; pan-fry 6–7 min a side, rest 2 min and slice.',
      chicken: 'Season the chicken and stew, bake (200°C, 35 min) or jerk it; pull the meat off the bone.',
      tuna: 'Drain the tuna and mix with lime, black pepper and a little onion.', sardines: 'Mash the sardines with lime and pepper.', mackerel: 'Warm the mackerel in its sauce with onion and thyme.',
      egg: 'Scramble or boil the eggs (9 min for hard-boiled).', beef: 'Brown the mince with onion and garlic, pour off any fat, season with thyme and pepper.', turkey: 'Brown the turkey with onion and garlic and season well.',
      salmon: 'Season the salmon with lime and garlic; bake at 200°C for 12–15 min and flake.', cottage: 'Spoon the cottage cheese on cold.', tofu: 'Press the tofu dry, cube it and fry until golden, 6–8 min.', cornbeef: 'Sauté the corned beef with onion and tomato 3–4 min (no extra salt).', stewbeef: 'Stew the beef with onion, escallion, thyme and browning until tender (1½–2 hours, or 35 min in a pressure cooker).', liver: 'Slice the liver thin and fry quickly with onion, 2 min a side.', fish: 'Season the fish with lime, garlic and black pepper; fry or bake (200°C, 15 min) and flake off the bone.',
      soya: 'Soak the soya chunks in hot water 10 min, squeeze dry, then fry with seasoning 5 min.', chickpeas: 'Drain and rinse the chickpeas; warm with curry powder or mash lightly.', redpeas: 'Use red peas cooked ahead (soak overnight, boil 60 min); warm with garlic and thyme.'
    },
    sizes: { 0.7: 'Small', 1: 'Regular', 1.4: 'Large' }
  };
  var BUILD_SLOT = { l: SLOTS[1], d: SLOTS[2] };
  // which choices this person can pick (diet and allergies first; budget never hides a choice here)
  function buildChoices(p) {
    var ex = excludedTags(p || {}), ok = function (id) { return allowedIng(id, ex); };
    return {
      bases: BUILD.bases.filter(function (b) { return ok(b.ing); }),
      proteins: Object.keys(BUILD.proteins).filter(ok), veg: Object.keys(BUILD.veg).filter(ok), extras: Object.keys(BUILD.extras).filter(ok)
    };
  }
  function cleanDef(def, p) {
    var ch = buildChoices(p), d = def || {};
    var base = ch.bases.filter(function (b) { return b.id === d.base; })[0] || null;
    var pick = function (arr, allowed, max) { return (Array.isArray(arr) ? arr : []).filter(function (id, i, a) { return allowed.indexOf(id) >= 0 && a.indexOf(id) === i; }).slice(0, max); };
    var sz = function (v) { v = +v; return v === 0.7 || v === 1.4 ? v : 1; };
    return { base: base ? base.id : null, prot: pick(d.prot, ch.proteins, 2), veg: pick(d.veg, ch.veg, 6), extra: pick(d.extra, ch.extras, 3), bs: sz(d.bs), ps: sz(d.ps), fit: !!d.fit, name: typeof d.name === 'string' ? d.name.slice(0, 40) : '' };
  }
  function listJoin(a) { return a.length < 2 ? a.join('') : a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1]; }
  function builtName(d, pt) {
    if (d.name) return d.name;
    var b = BUILD.bases.filter(function (x) { return x.id === d.base; })[0];
    var ps = d.prot.map(function (id) { return shortName(id, pt); });
    var lbl = b.id === 'provisions' ? 'boiled food' : b.label.toLowerCase();
    return cap1((ps.length ? ps.join(' & ') + ' ' : '') + lbl);
  }
  // Build the meal: items in edible grams, totals, the slot's targets and a plain verdict for the person's goal.
  // fit (PRO): resize the base and the main protein to hit the slot's calories and protein, using the planner's solver.
  function builtMeal(def, p, T, pt, slotKey) {
    var d = cleanDef(def, p);
    if (!d.base) return { ok: false, msg: 'Pick a base first.' };
    var base = BUILD.bases.filter(function (b) { return b.id === d.base; })[0], slot = BUILD_SLOT[slotKey] || BUILD_SLOT.l;
    var kT = T.kcal * slot.share, pT = T.protein * slot.pshare, ex = excludedTags(p);
    var items;
    if (d.fit && d.prot.length) {
      var fx = d.prot.slice(1).map(function (id) { return [id, BUILD.proteins[id]]; }).concat(d.veg.map(function (id) { return [id, BUILD.veg[id]]; }), d.extra.map(function (id) { return [id, BUILD.extras[id]]; }));
      items = solveMeal({ fx: fx }, d.prot[0], base.ing, kT, pT, ex, null);
      // big appetites (muscle gain): let the base grow past the planner's caps, up to a plate one person can eat
      var kNow = mealTotals(items, pt).k, cb = items.filter(function (x) { return x.role === 'carb'; })[0];
      if (cb && kNow < 0.9 * kT) {
        var capG = { tortilla: 196, bread: 200, wwbread: 192, sourdough: 200, quinoa: 200, rice: 200, pasta: 200, yam: 600, sweetpot: 600 }[cb.id] || cb.g;
        var addG = (0.97 * kT - kNow) / (ING[cb.id].k / 100), g2 = Math.min(capG, cb.g + addG);
        cb.g = cb.id === 'tortilla' ? Math.round(g2 / 49) * 49 : cb.id === 'bread' ? Math.round(g2 / 20) * 20 : cb.id === 'sourdough' ? Math.round(g2 / 40) * 40 : cb.id === 'wwbread' ? Math.round(g2 / 32) * 32 : Math.round(g2 / 5) * 5;
      }
    } else {
      var bg = base.ing === 'tortilla' ? Math.max(49, Math.round(base.g * d.bs / 49) * 49) : base.ing === 'bread' || base.ing === 'sourdough' ? Math.round(base.g * d.bs / 40) * 40 : base.ing === 'wwbread' ? Math.max(32, Math.round(base.g * d.bs / 32) * 32) : Math.round(base.g * d.bs / 5) * 5;
      items = [{ id: base.ing, g: bg, role: 'carb' }];
      d.prot.forEach(function (id, i) { var g = BUILD.proteins[id] * d.ps * (d.prot.length > 1 ? 0.6 : 1); g = id === 'egg' ? Math.max(50, Math.round(g / 50) * 50) : Math.round(g / 5) * 5; items.splice(i, 0, { id: id, g: g, role: 'protein' }); });
      d.veg.forEach(function (id) { items.push({ id: id, g: BUILD.veg[id], role: 'fixed' }); });
      d.extra.forEach(function (id) { items.push({ id: id, g: BUILD.extras[id], role: 'fixed' }); });
    }
    var tot = mealTotals(items, pt);
    var r = tot.k / kT, goalWord = T.goalType === 'lose' ? 'losing fat' : T.goalType === 'gain' ? 'building muscle' : 'holding your weight';
    var kcal = r > 1.15 ? { ok: false, key: 'over', text: 'About ' + Math.round(tot.k - kT) + ' kcal more than a ' + slot.name.toLowerCase() + ' for ' + goalWord + '. Try a smaller base, one protein or less oil.' }
      : r < (d.fit ? 0.85 : 0.75) ? { ok: false, key: 'under', text: 'Light for a main meal (' + Math.round(kT - tot.k) + ' kcal under). ' + (d.fit ? 'This is as big as this plate gets: add a side (fruit, a glass of milk or peanut butter toast) or pick a rice or pasta base.' : 'Add a bigger base or more protein.') }
      : { ok: true, key: 'fits', text: 'Right size for a ' + slot.name.toLowerCase() + ' while ' + goalWord + '.' };
    var protein = tot.p >= 0.8 * pT ? { ok: true, text: 'Good protein: ' + Math.round(tot.p) + ' g of the ' + Math.round(pT) + ' g this meal should bring.' } : { ok: false, text: 'Short on protein by about ' + Math.round(pT - tot.p) + ' g. ' + (d.prot.length ? 'Pick Large protein or add a second one.' : 'Add a protein.') };
    var how = base.how + ' ' + d.prot.map(function (id) { return BUILD.prep[id]; }).join(' ') + (d.veg.length ? ' Wash and slice the ' + listJoin(d.veg.map(function (id) { return shortName(id, pt); })) + (d.veg.some(function (id) { return id === 'cabbage' || id === 'callaloo' || id === 'broccoli' || id === 'mixveg'; }) ? '; steam the greens 4–5 min or eat them raw.' : '.') : '') + (d.extra.indexOf('greekyog') >= 0 ? ' Stir lime, garlic and black pepper into the yogurt for a sauce.' : '');
    return { ok: true, def: d, name: builtName(d, pt), items: items, tot: tot, kT: kT, pT: pT, kcal: kcal, protein: protein, fits: kcal.ok && protein.ok, how: how, protId: d.prot[0] || base.ing, baseId: base.ing };
  }

  /* ---------- food pictures: our own simple drawings, one per dish type (owner request 2026-10-25) ---------- */
  var DISH_PICS = { bowl: 'Bowl', wrap: 'Wrap', plate: 'Plate', porridge: 'Porridge', sandwich: 'Sandwich or toast', stew: 'Stew', pasta: 'Pasta', salad: 'Salad', fruit: 'Fruit', shake: 'Shake' };
  var DISH_PIC = {
    b_oats: 'porridge', b_callaloo: 'plate', b_mackerel: 'stew', b_cornmeal: 'porridge', b_sardine: 'sandwich', m_broadbean: 'stew', b_pboats: 'porridge', b_peascallaloo: 'stew',
    m_stewchicken: 'plate', m_curry: 'stew', m_brownfish: 'plate', m_peasstew: 'stew', m_pumpkinrice: 'bowl', m_friedrice: 'bowl', m_tunasalad: 'salad', m_steamchicken: 'plate', m_peasrice: 'plate',
    s_pbbread: 'sandwich', s_banegg: 'fruit', s_tunabread: 'sandwich', s_pbbanana: 'fruit', s_peasdip: 'bowl', s_porridge: 'porridge', b_yogbowl: 'bowl', s_yogfruit: 'bowl', s_shake: 'shake', s_cottagetoast: 'sandwich',
    m_chickbowl: 'bowl', m_salmon: 'plate', m_beefpasta: 'pasta', b_eggtoast: 'sandwich', b_pbtoast: 'sandwich', m_chili: 'stew', m_stirfry: 'bowl', m_sheetpan: 'plate', m_tunapasta: 'pasta', m_beanbowl: 'bowl', m_beanpasta: 'pasta',
    s_pbtoast: 'sandwich', m_soyastew: 'plate', m_currychickpea: 'stew', b_soyahash: 'plate', m_stewbeef: 'plate', m_bakedchicken: 'plate', m_cornbeef: 'plate', b_cornbeef: 'plate', b_liver: 'plate', b_kidney: 'stew',
    m_tofucurry: 'stew', m_tofustir: 'bowl', s_chickpeamash: 'sandwich',
    m_sweetsour: 'bowl', m_peppersteak: 'bowl', m_chowmein: 'pasta', m_curryroti: 'stew', m_channaroti: 'stew', m_burritobowl: 'bowl', m_fajita: 'wrap',
    b_omelette: 'plate', b_eggwrap: 'wrap', b_tofuscramble: 'plate', s_peanutpunch: 'shake', s_eggsandwich: 'sandwich', s_roastchickpeas: 'bowl'
  };
  var BASE_PIC = { wrap: 'wrap', bowl: 'bowl', sandwich: 'sandwich', wwsandwich: 'sandwich', quinoa: 'bowl', sourdough: 'sandwich', pasta: 'pasta', provisions: 'plate', sweetpot: 'plate' };
  // which picture a meal gets: a planned meal (its template), a built meal (its base), a base id or a template id
  function dishPic(m) {
    if (!m) return 'plate';
    if (typeof m === 'string') return DISH_PIC[m] || BASE_PIC[m] || 'plate';
    if (m.def && m.def.base) return BASE_PIC[m.def.base] || 'plate';
    if (m.base) return BASE_PIC[m.base] || 'plate';
    var id = (m.tpl && m.tpl.id) || m.id;
    return DISH_PIC[id] || 'plate';
  }

  /* ---------- move my data: one text code, never uploaded anywhere ---------- */
  var DATA_PREFIX = 'OMGYM1:';
  function b64enc(str) { return btoa(unescape(encodeURIComponent(str))); }
  function b64dec(str) { return decodeURIComponent(escape(atob(str))); }
  function exportCode(state) { return DATA_PREFIX + b64enc(JSON.stringify(state)); }
  function dataSummary(d) {
    var days = d.days || {};
    return { name: (d.profile && d.profile.name) || 'No name', weighIns: (d.weights || []).length, workouts: Object.keys(days).filter(function (k) { return days[k] && days[k].done; }).length, since: d.startDate || null };
  }
  // Check a pasted code. Returns { ok, data, summary } or { ok: false, msg } in plain language.
  function parseDataCode(text) {
    var t = String(text || '').replace(/\s+/g, '');
    if (!t) return { ok: false, msg: 'Paste the code first.' };
    var at = t.toUpperCase().indexOf(DATA_PREFIX); // iPhone may lower-case the start when pasting
    if (at < 0) return { ok: false, msg: 'That isn\'t an OMGym data code. It starts with OMGYM1:' };
    var d;
    try { d = JSON.parse(b64dec(t.slice(at + DATA_PREFIX.length).replace(/[^A-Za-z0-9+/=]/g, ''))); } catch (e) { return { ok: false, msg: 'The code is incomplete or damaged. Copy it again and paste the whole thing.' }; }
    var pf = d && d.profile;
    if (!d || typeof d !== 'object' || d.v !== 1 || !pf || typeof pf !== 'object') return { ok: false, msg: 'That code has no OMGym plan in it.' };
    if (!(pf.weightKg > 0) || !(pf.heightCm > 0) || !(pf.age > 0)) return { ok: false, msg: 'That code is missing the profile details (age, height, weight).' };
    if (d.weights != null && !Array.isArray(d.weights)) return { ok: false, msg: 'That code\'s weigh-ins are damaged.' };
    return { ok: true, data: d, summary: dataSummary(d) };
  }

  return {
    ymd: ymd, parseYmd: parseYmd, dayNum: dayNum, addDays: addDays, weekday: weekday,
    navyBodyFat: navyBodyFat, calcTargets: calcTargets, buildWorkout: buildWorkout, sessionFor: sessionFor,
    candidates: candidates, EX: EX, ING: ING, PRICES: PRICES, MEALS: MEALS, SLOTS: SLOTS, TOPUP: TOPUP,
    BUDGETS: BUDGETS, LIKEABLE: LIKEABLE, budgetTier: budgetTier, cuisineOf: cuisineOf, ingName: ingName, weekCostByTier: weekCostByTier, mealCtx: mealCtx,
    priceTable: priceTable, planDay: planDay, shoppingList: shoppingList, excludedTags: excludedTags,
    trend: trend, suggestAdjust: suggestAdjust, nextLoad: nextLoad, topSetPlan: topSetPlan, backoffLoad: backoffLoad, TOP_OK: TOP_OK, BACKOFF_PCT: BACKOFF_PCT, proEffortLimit: proEffortLimit, proFocus: proFocus, FOCUS_PATTERNS: FOCUS_PATTERNS, fullSetsDisclaimer: fullSetsDisclaimer, LIMIT_SETS: LIMIT_SETS, parseLoad: parseLoad, topReps: topReps, GOAL_PICKS: GOAL_PICKS, goalFromWeight: goalFromWeight, goalPickOf: goalPickOf, goalCheck: goalCheck, DISH_PICS: DISH_PICS, DISH_PIC: DISH_PIC, BASE_PIC: BASE_PIC, dishPic: dishPic, CHANGES: CHANGES, changeKey: changeKey, unseenChanges: unseenChanges, BUILD: BUILD, buildChoices: buildChoices, cleanDef: cleanDef, builtMeal: builtMeal, exportCode: exportCode, parseDataCode: parseDataCode, dataSummary: dataSummary, PRO_PHASES: PRO_PHASES, weeklyVolume: weeklyVolume, PRO: PRO, PRO_METHODS: PRO_METHODS, addMonths: addMonths, newProId: newProId, proJmd: proJmd, invoiceNo: invoiceNo, proProofText: proProofText, parseProof: parseProof, proCanon: proCanon, proLink: proLink, parseProLink: parseProLink, proVerify: proVerify, proSign: proSign, proStatus: proStatus, graceAllowed: graceAllowed, nextPeriod: nextPeriod, compactDate: compact, proPayMethods: proPayMethods, expandDate: expand, niceDay: niceDay, PRO_FIELDS: PRO_FIELDS,
    STORE: STORE, PRODUCTS: PRODUCTS, productById: productById, variantOf: variantOf, cartKey: cartKey, parseKey: parseKey, normalizeCart: normalizeCart, amazonLink: amazonLink, itemTitle: itemTitle, orderId: orderId, orderUrl: orderUrl, parseOrder: parseOrder, orderSummary: orderSummary, waSafe: waSafe, PRODUCT_PRICES_NOTE: PRODUCT_PRICES_NOTE, PRICE_CONF: PRICE_CONF, priceCheck: priceCheck, landed: landed, productView: productView, orderText: orderText, slotOptions: slotOptions, LOSS_RATE: LOSS_RATE
  };
})();
if (typeof module !== 'undefined') module.exports = OM;
