// Game plan tests
// Run with: npm test     (or: node gp_test.js)
//
// These tests run against the REAL functions in src/main.js — they are
// extracted at runtime, not pasted in. Do NOT paste copies of main.js
// functions into this file: a copy can pass while the shipped code is broken.
//
// Since the Dec 2026 redesign the model chooses every clock time (via the
// publish_plan tool) and the app only CHECKS the plan. So these tests cover
// the checker (gpValidatePlan), the display conversion, and the wiring.

var fs = require('fs')
var path = require('path')

// ── LOCATE FILES ──
function find(cands) {
  for (var i = 0; i < cands.length; i++) {
    var p = path.resolve(__dirname, cands[i])
    if (fs.existsSync(p)) return p
  }
  return null
}
var mainPath = find(['src/main.js', 'main.js', '../src/main.js', '../main.js'])
if (!mainPath) {
  console.error('Could not find main.js. Run from the repo root, or restore it with:')
  console.error('  curl -s "https://raw.githubusercontent.com/hellokevintaylor-ui/nourish-app/main/src/main.js" > src/main.js')
  process.exit(1)
}
var chatPath = find(['api/chat.js', '../api/chat.js'])
var MAIN_SRC = fs.readFileSync(mainPath, 'utf8')

// ── EXTRACT FUNCTIONS BY BRACE MATCHING ──
function extractFn(src, name) {
  var start = src.indexOf('function ' + name + '(')
  if (start < 0) throw new Error('Function not found in main.js: ' + name)
  var depth = 0, started = false
  for (var j = start; j < src.length; j++) {
    var c = src[j]
    if (c === '{') { depth++; started = true }
    else if (c === '}') {
      depth--
      if (started && depth === 0) return src.slice(start, j + 1)
    }
  }
  throw new Error('Unbalanced braces while extracting: ' + name)
}

var FN_NAMES = ['gpFormatTime', 'gpParseClock', 'gpAbsLabel', 'gpNowAbs',
                'gpValidatePlan', 'gpPlanToTimeline', 'gpTimelineText', 'gpApiMessages']
var body = FN_NAMES.map(function(n) { return extractFn(MAIN_SRC, n) }).join('\n\n') +
           '\nreturn { ' + FN_NAMES.join(', ') + ' };'
var gp = new Function(body)()

// ── TEST RUNNER ──
var passed = 0, failed = 0
function test(name, fn) {
  try { fn(); console.log('PASS  ' + name); passed++ }
  catch (e) { console.log('FAIL  ' + name + '\n      ' + e.message); failed++ }
}
function assert(cond, msg) { if (!cond) throw new Error(msg) }
function has(problems, re) { return problems.some(function(p) { return re.test(p) }) }
function step(day, start, end, task, hands_on, recipe) {
  return { day: day, start: start, end: end, task: task, hands_on: hands_on, recipe: recipe }
}

// A realistic weeknight dinner: chicken roasts while the cook makes a salad.
var GOOD = {
  eat_time: '7:00 PM',
  steps: [
    step('meal_day', '5:45 PM', '5:55 PM', 'Season the chicken', true, 'Roast Chicken'),
    step('meal_day', '5:55 PM', '6:40 PM', 'Roast at 425°F', false, 'Roast Chicken'),
    step('meal_day', '6:05 PM', '6:25 PM', 'Make the salad and dressing', true, 'Salad'),
    step('meal_day', '6:40 PM', '6:50 PM', 'Rest the chicken', false, 'Roast Chicken'),
    step('meal_day', '6:50 PM', '7:00 PM', 'Carve and plate', true, 'Roast Chicken')
  ]
}

// ── CLOCK PARSING ──
test('gpParseClock reads common forms and rejects junk', function() {
  var P = gp.gpParseClock
  assert(P('7pm') === 19 * 60, '7pm')
  assert(P('7:30 PM') === 19 * 60 + 30, '7:30 PM')
  assert(P('12:00 AM') === 0, 'midnight is 0, not "invalid"')
  assert(P('12 PM') === 12 * 60, 'noon')
  assert(P('8:05 a.m.') === 8 * 60 + 5, 'a.m.')
  assert(P('19:00') === null, '24h form is rejected (prompt asks for 12h)')
  assert(P('13 PM') === null, '13 PM rejected')
  assert(P('soon') === null && P('') === null && P(null) === null, 'junk rejected')
})

// ── THE CHECKER ──
test('A good overlapping plan passes with no problems', function() {
  var r = gp.gpValidatePlan(GOOD, {})
  assert(r.problems.length === 0, 'unexpected problems: ' + r.problems.join(' | '))
  assert(r.eatMins === 19 * 60, 'eat time')
})

test('Steps come back sorted even when the model sends them out of order', function() {
  var shuffled = { eat_time: GOOD.eat_time, steps: GOOD.steps.slice().reverse() }
  var r = gp.gpValidatePlan(shuffled, {})
  for (var i = 1; i < r.steps.length; i++) assert(r.steps[i].startAbs >= r.steps[i - 1].startAbs, 'not sorted at ' + i)
})

test('Two hands-on steps at once are flagged', function() {
  var bad = { eat_time: '7:00 PM', steps: [
    step('meal_day', '6:00 PM', '6:30 PM', 'Sear the steak', true),
    step('meal_day', '6:15 PM', '6:45 PM', 'Whisk the hollandaise', true),
    step('meal_day', '6:45 PM', '7:00 PM', 'Plate', true)
  ] }
  assert(has(gp.gpValidatePlan(bad, {}).problems, /overlap/i), 'overlap not caught')
})

test('Hands-off steps may overlap hands-on work', function() {
  var r = gp.gpValidatePlan(GOOD, {})
  assert(!has(r.problems, /overlap/i), 'roasting during salad prep should be fine')
})

test('A step ending after eat time is flagged', function() {
  var bad = { eat_time: '7:00 PM', steps: [step('meal_day', '6:30 PM', '7:20 PM', 'Bake the bread', false), step('meal_day', '6:50 PM', '7:00 PM', 'Plate', true)] }
  assert(has(gp.gpValidatePlan(bad, {}).problems, /after the 7:00 PM eat time/), 'late step not caught')
})

test('Food finishing long before eat time is flagged', function() {
  var bad = { eat_time: '7:00 PM', steps: [step('meal_day', '5:00 PM', '6:00 PM', 'Cook the pasta', true)] }
  assert(has(gp.gpValidatePlan(bad, {}).problems, /would sit/), 'early finish not caught')
})

test('Overnight marinade the night before is valid and crosses midnight', function() {
  var plan = { eat_time: '7:00 PM', steps: [
    step('day_before', '9:00 PM', '8:00 AM', 'Marinate the pork in the fridge', false),
    step('day_before', '8:45 PM', '9:00 PM', 'Mix the marinade', true),
    step('meal_day', '6:00 PM', '6:50 PM', 'Roast the pork', true),
    step('meal_day', '6:50 PM', '7:00 PM', 'Slice and serve', true)
  ] }
  var r = gp.gpValidatePlan(plan, {})
  assert(r.problems.length === 0, 'unexpected: ' + r.problems.join(' | '))
  var marinade = r.steps.find(function(s) { return /Marinate/.test(s.task) })
  assert(marinade.startAbs === -180 && marinade.endAbs === 480, 'abs times ' + marinade.startAbs + '..' + marinade.endAbs)
})

test('Hands-on work outside the user\'s free time is flagged; hands-off is not', function() {
  var plan = { eat_time: '7:00 PM',
    available_windows: [{ day: 'meal_day', start: '5:00 PM', end: '7:00 PM' }],
    steps: [
      step('meal_day', '2:00 PM', '6:00 PM', 'Braise the short ribs', false),
      step('meal_day', '1:45 PM', '2:00 PM', 'Brown the short ribs', true),
      step('meal_day', '6:30 PM', '7:00 PM', 'Make polenta and plate', true)
    ] }
  var p = gp.gpValidatePlan(plan, {}).problems
  assert(has(p, /Brown the short ribs.*outside the times/), 'busy-time hands-on step not caught: ' + p.join(' | '))
  assert(!has(p, /Braise/), 'hands-off braise during busy time should be allowed')
})

test('Steps that start before "now" are flagged', function() {
  var p = gp.gpValidatePlan(GOOD, { nowAbs: 18 * 60 }).problems
  assert(has(p, /already passed/), 'past step not caught')
  assert(gp.gpValidatePlan(GOOD, { nowAbs: 17 * 60 }).problems.length === 0, 'future plan should pass')
})

test('Unreadable times and missing steps are reported, not crashed on', function() {
  var p = gp.gpValidatePlan({ eat_time: 'dinner', steps: [step('meal_day', 'later', '6pm', 'Do something', true)] }, {}).problems
  assert(has(p, /eat_time/), 'bad eat time')
  assert(has(p, /unreadable/), 'bad step time')
  assert(has(gp.gpValidatePlan({ eat_time: '7pm' }, {}).problems, /no steps/), 'no steps')
})

// ── NOW RELATIVE TO MEAL DAY ──
test('gpNowAbs: today, tomorrow and yesterday', function() {
  var now = new Date(2026, 11, 14, 9, 46)  // Dec 14, 9:46 AM local
  assert(gp.gpNowAbs('2026-12-14', now) === 586, 'today')
  assert(gp.gpNowAbs('2026-12-15', now) === 586 - 1440, 'meal tomorrow → now is "the day before"')
  assert(gp.gpNowAbs('2026-12-13', now) === 586 + 1440, 'meal yesterday')
})

// ── DISPLAY ──
test('Timeline shows the model\'s times, labels hands-off time, ends with serving', function() {
  var r = gp.gpValidatePlan(GOOD, {})
  var t = gp.gpPlanToTimeline(r.steps, r.eatMins, 'Dinner')
  assert(t[0].time === '5:45 PM', 'first time ' + t[0].time)
  var roast = t.find(function(i) { return /Roast at/.test(i.step) })
  assert(/hands-off until 6:40 PM/.test(roast.step), 'hands-off label: ' + roast.step)
  assert(/^Roast Chicken: /.test(roast.step), 'multi-recipe plans name the recipe')
  var last = t[t.length - 1]
  assert(last.time === '7:00 PM' && /Dinner is served/.test(last.step), 'serve line')
})

test('Night-before steps are labelled with their day, never a bare clock time', function() {
  var r = gp.gpValidatePlan({ eat_time: '7:00 PM', steps: [
    step('day_before', '9:00 PM', '8:00 AM', 'Marinate', false),
    step('meal_day', '6:30 PM', '7:00 PM', 'Grill and serve', true)
  ] }, {})
  var t = gp.gpPlanToTimeline(r.steps, r.eatMins, 'Dinner')
  assert(t[0].time === 'Night before · 9:00 PM', 'got ' + t[0].time)
  assert(/until 8:00 AM the next day/.test(t[0].step), 'got ' + t[0].step)
})

// ── API MESSAGES ──
test('gpApiMessages starts with the user and merges repeated roles', function() {
  var m = gp.gpApiMessages([
    { role: 'assistant', content: 'When can you start?' },
    { role: 'assistant', content: 'Here is the current plan after my edits' },
    { role: 'user', content: '5pm' },
    { role: 'user', content: 'busy 6-6:15' },
    { role: 'assistant', content: '' }
  ])
  assert(m[0].role === 'user', 'must start with user')
  for (var i = 1; i < m.length; i++) assert(m[i].role !== m[i - 1].role, 'roles must alternate at ' + i)
  assert(m[m.length - 1].role === 'user' && /busy/.test(m[m.length - 1].content), 'user turns merged, empty dropped')
})

// ── WIRING ──
test('Old regex scheduler is gone and the planner uses the tool', function() {
  ;['gpBuildTimeline(', 'gpParseConstraints(', 'generateGamePlan('].forEach(function(n) {
    assert(MAIN_SRC.indexOf('function ' + n) < 0, n + ' should be removed')
  })
  assert(/tools:\s*\[GP_PUBLISH_TOOL\]/.test(MAIN_SRC), 'planner must send the publish_plan tool')
})

test('The server proxy allows the planner\'s model (or every plan silently downgrades)', function() {
  var m = MAIN_SRC.match(/var GP_MODEL = '([^']+)'/)
  assert(m, 'GP_MODEL not found in main.js')
  assert(chatPath, 'api/chat.js not found')
  var chat = fs.readFileSync(chatPath, 'utf8')
  assert(chat.indexOf("'" + m[1] + "'") >= 0, 'api/chat.js does not allow ' + m[1])
  assert(/body\.tools\s*=/.test(chat) && /body\.tool_choice\s*=/.test(chat), 'api/chat.js must pass tools and tool_choice through')
})

console.log('\n' + passed + ' passed, ' + failed + ' failed')
process.exit(failed > 0 ? 1 : 0)
