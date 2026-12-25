import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import '../extension/python-trace.js';

const api = globalThis.CodeMentorTrace;
const account = (items) => [
  'wallet = 50', 'for cost in ' + JSON.stringify(items) + ':',
  '    if cost >= 12:', '        wallet -= cost', 'print(wallet)',
].join('\n');
const t01 = api.trace(account([8,13,5,17]));
const swapped = api.trace(account([8,17,5,13]));
assert.equal(t01.ok,true);
assert.deepEqual(t01.rows.map((row)=>row.after.wallet),[50,37,37,20]);
assert.deepEqual(swapped.rows.map((row)=>row.after.wallet),[50,33,33,20]);
assert.equal(t01.outputs[0].values[0],20);
assert.equal(swapped.outputs[0].values[0],20);
assert.deepEqual(t01.rows.map((r)=>r.conditions[0].result),[false,true,false,true]);
assert.deepEqual(t01.rows[1].updates[0],{
  name:'wallet', before:50, after:37, source:'wallet -= cost', line:4,
});
const questions = api.questions(t01);
assert.deepEqual(questions.slice(0,2).map((q)=>q.expected),[37,20]);
assert.equal(api.questions(swapped)[0].expected,33);
assert.deepEqual(questions.slice(0,2).map((q)=>q.type),['value','output']);
const suggestion = api.suggestVariation(account([8,13,5,17]),t01,questions[0]);
assert.ok(suggestion);
assert.ok(api.trace(suggestion.code).outputs[0].values[0] !== 20 || api.questions(api.trace(suggestion.code))[0].expected !== 37);

const t06 = (condition) => [
  'passed_total = 0','for grade in [9, 3, 7]:',
  ...(condition ? ['    if grade '+condition+ ' 7:', '        passed_total += grade'] : ['    passed_total += grade']),
  'print(passed_total)',
].join('\n');
assert.deepEqual(['>=','>',''].map((cond)=>api.trace(t06(cond)).outputs[0].values[0]),[16,9,19]);
assert.equal(api.trace(t06('>=')).rows[1].after.passed_total,9);
assert.equal(api.trace(t06('>=')).rows[1].conditions[0].result,false);

const focused = [
  ['x = 3\nprint(x)', [3]],
  ['print(-8 // 3, -8 % 3, 8 // -3, 8 % -3)', [-3,1,-3,-1]],
  ['print(1.0 // 0.1, -1.0 // 0.1)', [9,-10]],
  ['print(0.5 + .25, 1e2 / 4)', [.75,25]],
  ['print(not 2 < 3, 1 < 2 < 4, 1 < 2 > 4)', [false,true,false]],
  ['print(True or missing, False and missing, 0 or 7)', [true,false,7]],
  ['values = [1,\\n    4, 7,\\n]\\nprint(values[-2], len(values))'.replaceAll('\\n','\n'), [4,3]],
  ['print("a#b") # comment', ['a#b']],
  ['print(len(range(0, 10, 3)), abs(-7), sum([2,3]))', [4,7,5]],
  ['print(1.1 - .1, len([0.0]), abs(-1.5), sum([2.5,3]))', [1,1,1.5,5.5]],
  ['print(1 == 1.0, 0.0 or 7, 3.0 != "3")', [true,7,true]],
  ['x = 2\nif x > 2:\n   x += 1\nelif x == 2:\n   x -= 1\nelse:\n   x += 10\nprint(x)', [1]],
  ['total = 0\nfor x in [1, 2, 4, 5]:\n    if x == 2:\n        continue\n    if x == 5:\n        break\n    total += x\nprint(total)', [5]],
  ['nums = [2,5,3,6]\ntotal = 0\nfor n in nums:\n    if n % 2 == 0:\n        total += n\nprint(total)', [8]],
  ['vals = [4,7,2,9]\ncount = 0\nfor v in vals:\n    if v > 5:\n        count += 1\nprint(count)', [2]],
];
for (const [code, expect] of focused) {
  const result = api.trace(code);
  assert.ok(result.ok, code + ' -> ' + result.message);
  assert.deepEqual(result.outputs.at(-1).values,expect,code);
}

for (const [code, kind] of [
  ['for x in numbers:\n    total += x','incomplete'],
  ['for x in [2]:\n    total += x','incomplete'],
  ['x = [2,\nprint(x)','incomplete'],
  ['for i in [1]:','incomplete'],
  ['try:\n    x = 1 / 0\nexcept ZeroDivisionError:\n    pass','unsupported'],
  ['def example():\n    return 1\nprint(example())','unsupported'],
  ['while True:\n    pass','unsupported'],
  ['for i in [1]:\n    for j in [2]:\n        print(j)','unsupported'],
  ['print(1 / 0)','runtime'],
  ['print([1][7])','runtime'],
  ['for i in range(3.0):\n    pass','runtime'],
  ['n = 6 / 2\nfor i in range(n):\n    pass','runtime'],
  ['print([1, 2][1.0])','runtime'],
  ['len = 0\nprint(len([1, 2]))','runtime'],
  ['range = [1, 2]\nfor i in range(3):\n    print(i)','runtime'],
  ['print = 0\nprint(4)','runtime'],
  ['sum = 0\nprint(sum([1, 2]))','runtime'],
  ['abs = 0\nprint(abs(-2))','runtime'],
  ['for i in range(0, 9, 0):\n    pass','runtime'],
  ['for i in range(10000):\n    pass','unsupported'],
  ['print(9007199254740992)','unsupported'],
  ['print(1 + not False)','incomplete'],
  ['print("\\\\b" + "\\a")','unsupported'],
]) {
  const result=api.trace(code);
  assert.equal(result.ok,false,code);
  assert.equal(result.kind,kind,code);
}

const builtinVariable = api.trace('len = 5\nprint(len)');
assert.deepEqual(builtinVariable.outputs[0].values,[5]);
const priorOutputAndError = api.trace('print(7)\nrange = [1, 2]\nfor i in range(3):\n    print(i)');
assert.equal(priorOutputAndError.kind,'runtime');
assert.deepEqual(api.questions(priorOutputAndError),[]);

const printsEarly = api.trace('x = 100\nprint(x)\nfor y in [1, 2]:\n    x += y');
assert.equal(printsEarly.outputs[0].variables.x,100);
assert.equal(printsEarly.outputs[0].point,null);
assert.equal(printsEarly.rows.at(-1).after.x,103);
const printsBeforeUpdate = api.trace('x = 100\nfor y in [1, 2]:\n    print(x)\n    x += y');
assert.equal(printsBeforeUpdate.outputs.at(-1).point.after.x,101);
assert.equal(printsBeforeUpdate.outputs.at(-1).point.updates.length,0);
assert.equal(printsBeforeUpdate.rows.at(-1).after.x,103);

const answers = {
  correct: ['37','37입니다','37 입니다.','37이에요','37원','37원입니다',' ３７ ','\x6037\x60','답은 37','정답은 37입니다.',
    'wallet = 37','wallet의 값은 37','값은 37입니다','37이라고 생각해요','37인 것 같아요','37.0','3.7e1','50 - 13 = 37',
    '37입니다. 왜냐하면 50에서 13을 뺐기 때문이에요.','50에서 13을 빼고 따라서 37입니다.'],
  wrong: ['20','20입니다','137','-37','37.1','37.0001','0','답은 1,000입니다','wallet=13','값은 50','3.7'],
  unknown: ['모르겠어요','글쎄요','37 또는 20','37이나 20','37 / 20','37,20','37-20','1 37','몇일까요','약 37인듯?','37인지 20인지 모르겠습니다','정답 알려줘'],
};
for (const [status, list] of Object.entries(answers)) {
  for (const answer of list) assert.equal(api.grade(37,answer),status,answer);
}
for (const answer of ['참','True','참입니다','네','조건을 만족합니다']) assert.equal(api.grade(true,answer),'correct',answer);
for (const answer of ['거짓','False','거짓이에요','아니요','조건을 만족하지 않습니다']) assert.equal(api.grade(false,answer),'correct',answer);
for (const answer of ['참 또는 거짓','True False','0','모르겠어요']) assert.equal(api.grade(true,answer),'unknown',answer);
assert.equal(api.grade(false,'True'),'wrong');
assert.equal(api.grade(-3,'-3입니다'),'correct');
assert.equal(api.grade(.1+.2,'0.3'),'correct');
assert.equal(api.grade([4,3],'[4, 3]'),'correct');
assert.equal(api.grade([4,3],'[3,4]'),'wrong');
assert.equal(api.grade('aria','"aria"'),'correct');
for (const answer of ['모르겠어요','정답 알려줘','풀이 보여 주세요','정답을 말해줘']) assert.ok(api.askForSolution(answer),answer);

let rng=4751;
function rand(lo,hi) {
  rng=(Math.imul(rng,1664525)+1013904223)>>>0;
  return lo+(rng%(hi-lo+1));
}
const specs = [];
for (let i=0;i<140;i++) {
  specs.push({
    values:Array.from({length:rand(1,13)},()=>rand(-20,30)), initial:rand(-9,50), 
    comparison:['>=','>','<=','<','==','!='][i%6], target:rand(-12,12), add:i%2===0,
  });
}
for (let i=0;i<30;i++) {
  specs.push({
    bounds:i<10?[rand(0,22)]:i<20?[rand(-9,9),rand(10,25)]:[rand(8,25),rand(-6,5),-rand(1,6)],
    initial:rand(-20,20), comparison:['>=','>','<=','<','==','!='][i%6], target:rand(-12,12), add:i%2===0,
  });
}
const python = process.env.PYTHON || (process.platform === 'win32' ? 'py' : 'python3');
const pythonArgs = python === 'py' ? ['-3'] : [];
const oracle=spawnSync(python,[...pythonArgs,'-I','-c',[
  'import json, operator, sys',
  'ops = {">=": operator.ge, ">": operator.gt, "<=": operator.le, "<": operator.lt, "==": operator.eq, "!=": operator.ne}',
  'results = []',
  'for spec in json.load(sys.stdin):',
  '    values = spec["values"] if "values" in spec else range(*spec["bounds"])',
  '    running = spec["initial"]',
  '    rows = []',
  '    condition = ops[spec["comparison"]]',
  '    for value in values:',
  '        before = running',
  '        passed = condition(value, spec["target"])',
  '        if passed:',
  '            running = running + value if spec["add"] else running - value',
  '        rows.append([value, before, passed, running])',
  '    results.append([running, rows])',
  'print(json.dumps(results))',
].join('\n')], {input:JSON.stringify(specs), encoding:'utf8'});
assert.equal(oracle.status,0,oracle.stderr);
const expected=JSON.parse(oracle.stdout);
let comparedRows=0;
for (const [i,spec] of specs.entries()) {
  const iterable=spec.bounds?'range('+spec.bounds.join(', ')+')':JSON.stringify(spec.values);
  const code=['total = '+spec.initial,'for value in '+iterable+':',
    '    if value '+spec.comparison+' '+spec.target+':','        total '+(spec.add?'+=':'-=')+' value','print(total)'].join('\n');
  const compiled=api.trace(code);
  assert.equal(compiled.ok,true,code);
  const rows=compiled.rows.map((row)=>[row.item,row.before.total,row.conditions[0].result,row.after.total]);
  assert.deepEqual([compiled.outputs[0].values[0],rows],expected[i],code);
  comparedRows+=rows.length;
}
console.log('Core T01, T06, A/B, 15 focused cases, 23 rejection cases, and grading variants passed.');
console.log('Python comparison: '+specs.length+'/'+specs.length+' programs, '+comparedRows+' iteration states.');
