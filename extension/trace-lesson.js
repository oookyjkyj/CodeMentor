const traceModel = globalThis.CodeMentorTrace;
const whatIfBox = document.getElementById("whatIfBox");
const whatIfCode = document.getElementById("whatIfCode");
const whatIfQuestion = document.getElementById("whatIfQuestion");
const whatIfAnswer = document.getElementById("whatIfAnswer");
const whatIfResult = document.getElementById("whatIfResult");
const whatIfStatus = document.getElementById("whatIfStatus");
const traceExplanationButton = document.getElementById("traceExplanationButton");

let traceLesson = null;
let pendingVariation = null;

function discardTraceLesson() {
  traceLesson = null;
  pendingVariation = null;
  traceExplanationButton.classList.add("hidden");
  traceExplanationButton.disabled = false;
  whatIfBox.classList.add("hidden");
  whatIfBox.open = false;
  whatIfCode.value = "";
  clearVariationResult();
}

function clearVariationResult() {
  pendingVariation = null;
  whatIfQuestion.classList.add("hidden");
  whatIfAnswer.value = "";
  whatIfResult.replaceChildren();
  whatIfStatus.textContent = "";
}

function traceSummary(result) {
  const iterator = result.rows[0]?.itemName;
  const output = result.outputs.at(-1)?.names.find(Boolean);
  const variable = output || result.assigned.at(-1);
  if (iterator && variable) {
    return "반복 원소 " + iterator + "에 따라 " + variable + "의 상태를 확인하는 코드예요. 질문에 나온 회차의 조건과 변수 갱신을 차례대로 살펴보세요.";
  }
  if (iterator) return "현재 원소 " + iterator + "를 하나씩 처리하는 코드예요. 조건과 대입이 실행되는 순서를 확인해 보세요.";
  return "변수 대입부터 출력까지 문장 순서대로 값을 따져볼 수 있는 코드예요.";
}

traceExplanationButton.addEventListener("click", async () => {
  const lesson = traceLesson;
  if (!lesson || !accountReadyForAI()) return;
  traceExplanationButton.disabled = true;
  try {
    const description = await callTutorAI("concept",lesson.code);
    if (!isCurrentLesson(lesson.revision) || traceLesson !== lesson) return;
    if (!description || /[\d?？]/.test(description) || description.length > 300) {
      tutorStatus.textContent = "정답을 드러내지 않는 짧은 설명을 만들지 못했어요. 실행 상태 학습을 이어갈 수 있어요.";
    } else {
      modeReason.textContent = description;
      traceExplanationButton.classList.add("hidden");
    }
  } catch (error) {
    if (isCurrentLesson(lesson.revision)) tutorStatus.textContent = explainAiError(error);
  } finally {
    if (isCurrentLesson(lesson.revision)) traceExplanationButton.disabled = false;
  }
});

function startTraceLesson(result, questions, code) {
  traceLesson = {result, questions, code, index: 0, revision: lessonRevision, current: null, answered: 0, completed: false};
  tutorState.mode = "understand";
  tutorState.language = "Python";
  modeBox.classList.remove("hidden");
  modeBadge.textContent = "Python 실행 상태 기반 학습";
  modeReason.textContent = traceSummary(result);
  whatIfBox.classList.remove("hidden");
  whatIfCode.value = code;
  chatArea.classList.remove("hidden");
  tutorBubble("tutor", modeReason.textContent);
  showTraceQuestion();
  traceExplanationButton.classList.remove("hidden");
}

function addRecordedBubble(role, text) {
  tutorState.history.push({role, text});
  return tutorBubble(role, text);
}

function showTraceQuestion() {
  const lesson = traceLesson;
  const question = lesson.questions[lesson.index];
  if (!question) {
    lesson.completed = true;
    lesson.current = null;
    offerReadyToFinish();
    return;
  }
  lesson.current = {question, wrong: 0, requestedHints: 0, suggested: false};
  tutorState.question = question.prompt;
  tutorState.hintLevel = 0;
  readyFinishBox.classList.add("hidden");
  answerArea.classList.remove("hidden");
  manualFinishButton.classList.remove("hidden");
  sendAnswerButton.disabled = false;
  hintButton.disabled = false;
  studentAnswer.disabled = false;
  addRecordedBubble("tutor", question.prompt);
  tutorStatus.textContent = "문항이 지정한 실행 시점의 값을 답해보세요.";
}

function traceAnswerText(value) {
  if (value === true) return "참 (True)";
  if (value === false) return "거짓 (False)";
  return traceModel.format(value);
}

function traceHint(question) {
  const row = question.row;
  if (question.type === "condition") {
    return traceModel.ordinal(row) + " 반복에서 " + row.itemName + " 값은 " + traceModel.format(row.item)
      + "이에요. 이 값을 " + question.condition.line + "행 조건식에 대입해 보세요.";
  }
  if (question.type === "value") {
    const when = row.conditions[0] ? " 그다음 이 회차의 조건식이 참인지 판단해 보세요." : " 그다음 이 회차에 실행되는 대입문을 적용해 보세요.";
    return traceModel.ordinal(row) + " 반복을 시작할 때 " + question.name + " 값을 먼저 확인해 보세요." + when;
  }
  if (question.type === "output") return question.output.line + "행 print()가 읽는 값이 언제 마지막으로 갱신되는지 확인해 보세요.";
  return question.name + "에 마지막으로 값을 대입하는 줄을 찾아보세요.";
}

function traceExplanation(question) {
  if (question.type === "value") {
    const row = question.row;
    const updates = row.updates.filter((update) => update.name === question.name);
    const before = traceModel.format(row.before[question.name]);
    const after = traceModel.format(row.after[question.name]);
    if (!updates.length) return traceModel.ordinal(row) + " 반복에서는 " + question.name + "의 대입문이 실행되지 않아 직전 값 " + before + "을 유지해요.";
    const steps = updates.map((update) => update.line + "행 " + update.source).join(", ");
    return "이 회차의 " + steps + " 대입을 순서대로 적용하면 " + question.name + " 값이 " + before + "에서 " + after + "(으)로 바뀌어요.";
  }
  if (question.type === "condition") {
    return "이 회차의 " + question.row.itemName + "=" + traceModel.format(question.row.item) + "을 조건에 대입하면 "
      + traceAnswerText(question.expected) + "으로 판정돼요.";
  }
  if (question.type === "output") return question.output.line + "행의 print()가 실행될 때 이 값을 읽어 출력해요.";
  return "마지막 대입까지 적용하면 " + question.name + " 값은 " + traceAnswerText(question.expected) + "이 돼요.";
}

function addDetails(container, entries) {
  const dl = document.createElement("dl");
  dl.className = "trace-details";
  for (const [label, value] of entries) {
    const dt = document.createElement("dt");
    const dd = document.createElement("dd");
    dt.textContent = label;
    dd.textContent = value;
    dl.append(dt, dd);
  }
  container.append(dl);
}

function traceSnapshot(question, showAnswer) {
  const row = question.row ?? question.output?.point;
  const rows = [];
  if (row) {
    const requestedName = question.name ?? question.output?.names.find((name) => name && Object.hasOwn(row.before, name));
    const name = requestedName ?? row.updates.at(-1)?.name;
    rows.push(["실행 시점", traceModel.ordinal(row) + " 반복"], ["현재 원소", row.itemName + " = " + traceModel.format(row.item)]);
    if (name && Object.hasOwn(row.before, name)) rows.push(["갱신 전", name + " = " + traceModel.format(row.before[name])]);
    for (const condition of row.conditions.slice(0, 4)) {
      const value = question.type === "condition" && condition === question.condition && !showAnswer ? "?" : traceAnswerText(condition.result);
      rows.push([condition.line + "행 조건", condition.source + " → " + value]);
    }
    const updates = name ? row.updates.filter((update) => update.name === name) : row.updates;
    const lines = updates.slice(0, 3).map((update) => update.source);
    rows.push(["이 회차에 실행한 대입", lines.length ? lines.join("\n") : "관련 변수에 대한 대입 없음"]);
    if (name && Object.hasOwn(row.after, name)) rows.push(["갱신 후", name + " = " + (showAnswer ? traceModel.format(row.after[name]) : "?")]);
  }
  if (question.type === "output") {
    rows.push(["출력 시점", question.output.line + "행"]);
    if (showAnswer) {
      for (const name of new Set(question.output.names.filter(Boolean))) {
        rows.push(["출력 당시 " + name, traceModel.format(question.output.variables[name])]);
      }
    }
    rows.push(["출력값", showAnswer ? traceAnswerText(question.expected) : "?"]);
  }
  if (question.type === "variable") rows.push(["변수", question.name], ["실행 직후", showAnswer ? traceAnswerText(question.expected) : "?"]);
  return rows;
}

function addTraceSnapshot(bubble, question, showAnswer = false) {
  const card = document.createElement("section");
  card.className = "trace-card";
  const heading = document.createElement("strong");
  heading.textContent = "실행 상태";
  card.append(heading);
  addDetails(card, traceSnapshot(question, showAnswer));
  bubble.append(card);
  chatArea.scrollTop = chatArea.scrollHeight;
}

function offerVariation(current, bubble) {
  if (current.suggested) return;
  current.suggested = true;
  const lesson = traceLesson;
  const candidate = traceModel.suggestVariation(lesson.code, lesson.result, current.question);
  if (!candidate) return;
  const proposal = document.createElement("p");
  proposal.className = "trace-variation-caption";
  proposal.textContent = candidate.from + " → " + candidate.to;
  const button = document.createElement("button");
  button.className = "secondary trace-variation-button";
  button.type = "button";
  button.textContent = "변경한 코드로 예측하기";
  button.addEventListener("click", () => {
    if (traceLesson !== lesson || lesson.current !== current) return;
    whatIfBox.open = true;
    whatIfCode.value = candidate.code;
    prepareVariation();
    whatIfBox.scrollIntoView({behavior: "smooth", block: "nearest"});
  });
  bubble.append(proposal, button);
}

function advanceTraceQuestion() {
  traceLesson.index++;
  showTraceQuestion();
}

async function respondToTrace(kind) {
  const current = traceLesson?.current;
  if (!current) return;
  const question = current.question;
  const reply = studentAnswer.value.trim();

  if (kind === "hint") {
    current.requestedHints++;
    tutorState.hintLevel = current.requestedHints;
    const bubble = addRecordedBubble("tutor", traceHint(question));
    if (current.requestedHints >= 2) addTraceSnapshot(bubble, question);
    tutorStatus.textContent = "힌트 " + current.requestedHints + "단계 · 같은 질문에 다시 답해보세요.";
    return;
  }

  if (!reply) {
    tutorStatus.textContent = "답변을 입력해 주세요.";
    return;
  }
  const reveal = traceModel.askForSolution(reply);
  if (!reveal && userAskedToFinish(reply)) {
    studentAnswer.value = "";
    addRecordedBubble("student", reply);
    await finishLearningSession("user_exit");
    return;
  }

  const grade = reveal ? "reveal" : traceModel.grade(question.expected, reply);
  studentAnswer.value = "";
  addRecordedBubble("student", reply);
  tutorState.turn++;
  if (grade === "correct" || grade === "reveal") {
    if (grade === "correct") traceLesson.answered++;
    const text = (grade === "correct" ? "맞아요. " : "정답은 " + traceAnswerText(question.expected) + "이에요. ") + traceExplanation(question);
    const bubble = addRecordedBubble("tutor", text);
    addTraceSnapshot(bubble, question, true);
    advanceTraceQuestion();
    return;
  }

  if (grade === "unknown") {
    addRecordedBubble("tutor", "답을 하나로 읽기 어려웠어요. " + (question.type === "condition" ? "참 또는 거짓" : "생각한 값 한 가지") + "을 적어주세요.");
    tutorStatus.textContent = "오답 횟수는 그대로예요.";
    return;
  }

  current.wrong++;
  const bubble = addRecordedBubble("tutor", traceHint(question));
  if (current.wrong >= 2) addTraceSnapshot(bubble, question);
  offerVariation(current, bubble);
  tutorStatus.textContent = "오답 " + current.wrong + "회 · 같은 질문에 다시 답해보세요.";
}

function deepenTraceLesson() {
  const lesson = traceLesson;
  if (!lesson) return false;
  completionCard.classList.add("hidden");
  readyFinishBox.classList.add("hidden");
  manualFinishButton.classList.remove("hidden");
  whatIfBox.classList.remove("hidden");
  whatIfBox.open = true;
  const start = lesson.questions[0];
  const example = start && traceModel.suggestVariation(lesson.code, lesson.result, start);
  if (example) {
    whatIfCode.value = example.code;
    prepareVariation();
  } else {
    whatIfStatus.textContent = "코드를 한 줄 바꾸고 결과를 예측해 보세요.";
  }
  whatIfBox.scrollIntoView({behavior: "smooth", block: "nearest"});
  return true;
}

function traceNote() {
  const lesson = traceLesson;
  const first = lesson.questions[0];
  const items = [
    "규칙 기반 실행 추적으로 " + lesson.result.rows.length + "회 반복을 확인했어요.",
    "학습 질문 중 " + lesson.answered + "개를 참조값과 일치하게 답했어요.",
  ];
  if (lesson.result.outputs.length) items.push("마지막 출력: " + lesson.result.outputs.at(-1).text);
  return {title: first?.name ? first.name + "의 실행 상태" : "Python 실행 상태 연습", summary: items.join("\n"),
    confused: "", keyPoint: "같은 회차의 현재 원소, 조건 판정, 갱신 전후 값을 함께 확인해요."};
}

function prepareVariation() {
  if (!traceLesson) return;
  clearVariationResult();
  const changed = whatIfCode.value.trim();
  if (changed === traceLesson.code) {
    whatIfStatus.textContent = "비교할 코드에서 값이나 조건을 한 가지 바꿔주세요.";
    return;
  }
  const result = traceModel.trace(changed);
  if (!result.ok) {
    whatIfStatus.textContent = result.message;
    return;
  }
  const question = traceModel.outputQuestion(result) ?? traceModel.questions(result)[0];
  if (!question) {
    whatIfStatus.textContent = "변경한 코드에서 비교할 값이나 print()를 찾지 못했어요.";
    return;
  }
  pendingVariation = {source: changed, result, question};
  document.getElementById("whatIfPrompt").textContent = "변경한 코드 · " + question.prompt;
  whatIfQuestion.classList.remove("hidden");
  whatIfStatus.textContent = "예측을 적으면 원본과 변경본의 출력과 회차별 상태를 비교해요.";
  whatIfAnswer.focus({preventScroll: true});
}

function variationValue(row, target) {
  if (!row) return "해당 회차 없음";
  const condition = row.conditions.map((c) => traceAnswerText(c.result)).join(", ");
  const variables = target && Object.hasOwn(row.after, target) ? [target] : [...new Set(row.updates.map((item) => item.name))];
  const updates = variables.map((name) => name + " " + traceModel.format(row.before[name]) + " → " + traceModel.format(row.after[name]));
  return [row.itemName + "=" + traceModel.format(row.item), ...(condition ? ["조건 " + condition] : []), ...updates].join("\n");
}

function displayVariation(reveal = false) {
  const work = pendingVariation;
  const lesson = traceLesson;
  if (!work || !lesson || work.source !== whatIfCode.value.trim()) return;
  const grade = reveal ? "reveal" : traceModel.grade(work.question.expected, whatIfAnswer.value);
  if (grade === "unknown" && !traceModel.askForSolution(whatIfAnswer.value)) {
    whatIfStatus.textContent = "예측값 하나를 입력하거나 결과 보기를 눌러주세요.";
    return;
  }
  whatIfStatus.textContent = grade === "correct" ? "맞아요. 두 코드의 실행을 비교해 보세요."
    : "변경한 코드에서 묻는 값은 " + traceAnswerText(work.question.expected) + "이에요.";
  const left = lesson.result;
  const right = work.result;
  whatIfResult.replaceChildren();
  const outputs = document.createElement("div");
  outputs.className = "trace-card";
  addDetails(outputs, [
    ["원본 출력", left.outputs.map((item) => item.text).join("\n") || "출력문 없음"],
    ["변경 출력", right.outputs.map((item) => item.text).join("\n") || "출력문 없음"],
  ]);
  whatIfResult.append(outputs);
  const max = Math.max(left.rows.length, right.rows.length);
  if (!max) return;
  const display = document.createElement("section");
  display.className = "trace-card";
  const controls = document.createElement("div");
  controls.className = "what-if-controls";
  const prev = document.createElement("button");
  const next = document.createElement("button");
  const heading = document.createElement("strong");
  prev.type = next.type = "button";
  prev.className = next.className = "secondary";
  prev.textContent = "이전";
  next.textContent = "다음";
  controls.append(prev, heading, next);
  display.append(controls, document.createElement("div"));
  const panel = display.lastElementChild;
  const target = work.question.name ?? right.outputs.at(-1)?.names.find(Boolean) ?? left.outputs.at(-1)?.names.find(Boolean);
  const firstDiff = Array.from({length: max}, (_, i) => i).find((i) => variationValue(left.rows[i], target) !== variationValue(right.rows[i], target));
  let cursor = firstDiff ?? 0;
  function renderRow() {
    heading.textContent = (cursor + 1) + " / " + max + "회차";
    prev.disabled = cursor === 0;
    next.disabled = cursor + 1 === max;
    panel.replaceChildren();
    addDetails(panel, [["원본", variationValue(left.rows[cursor], target)], ["변경", variationValue(right.rows[cursor], target)]]);
  }
  prev.addEventListener("click", () => { if (cursor > 0) cursor--; renderRow(); });
  next.addEventListener("click", () => { if (cursor + 1 < max) cursor++; renderRow(); });
  renderRow();
  whatIfResult.append(display);
}

whatIfCode.addEventListener("input", clearVariationResult);
document.getElementById("prepareWhatIfButton").addEventListener("click", prepareVariation);
document.getElementById("submitWhatIfButton").addEventListener("click", () => displayVariation());
document.getElementById("showWhatIfButton").addEventListener("click", () => displayVariation(true));
document.getElementById("closeWhatIfButton").addEventListener("click", () => {
  whatIfBox.open = false;
  if (traceLesson?.current) studentAnswer.focus({preventScroll: true});
});
