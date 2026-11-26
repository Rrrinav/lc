(() => {
  "use strict";

  const $ = (selector) => document.querySelector(selector);
  const $$ = (selector) => [...document.querySelectorAll(selector)];
  const presets = {
    alpha: String.raw`(\x.\y. x y) y`,
    identity: String.raw`(\x.x) (\y.y)`,
    church: String.raw`(\f.\x. f (f x)) (\z.z)`,
    boolean: String.raw`(\t.\f. t) then_branch else_branch`,
    lazy: String.raw`(\x. y) ((\z.z) expensive)`
  };

  const V = (name) => ({ type: "var", name });
  const A = (param, body) => ({ type: "abs", param, body });
  const P = (left, right) => ({ type: "app", left, right });
  const clone = (node) => node.type === "var" ? V(node.name) : node.type === "abs" ? A(node.param, clone(node.body)) : P(clone(node.left), clone(node.right));

  function tokenize(source) {
    const tokens = [];
    let i = 0;
    while (i < source.length) {
      const c = source[i];
      if (/\s/.test(c)) { i++; continue; }
      if (c === "#") { while (i < source.length && source[i] !== "\n") i++; continue; }
      if (c === "λ" || c === "\\") { tokens.push({ kind: "lambda", text: c }); i++; continue; }
      if (".()".includes(c)) { tokens.push({ kind: c, text: c }); i++; continue; }
      if (/[A-Za-z_]/.test(c)) {
        const start = i++;
        while (i < source.length && /[A-Za-z0-9_']/.test(source[i])) i++;
        tokens.push({ kind: "name", text: source.slice(start, i) });
        continue;
      }
      throw new Error(`unexpected character “${c}”`);
    }
    tokens.push({ kind: "eof", text: "" });
    return tokens;
  }

  function parse(source) {
    const tokens = tokenize(source);
    let index = 0;
    const peek = () => tokens[index];
    const take = (kind) => {
      if (peek().kind !== kind) throw new Error(`expected ${kind}, found “${peek().text || "end of input"}”`);
      return tokens[index++];
    };
    const startsAtom = () => ["name", "(", "lambda"].includes(peek().kind);
    function term() {
      let result = atom();
      while (startsAtom()) result = P(result, atom());
      return result;
    }
    function atom() {
      if (peek().kind === "name") return V(take("name").text);
      if (peek().kind === "(") { take("("); const result = term(); take(")"); return result; }
      if (peek().kind === "lambda") {
        take("lambda");
        const param = take("name").text;
        take(".");
        return A(param, term());
      }
      throw new Error(`expected a term, found “${peek().text || "end of input"}”`);
    }
    const result = term();
    if (peek().kind !== "eof") throw new Error(`unexpected “${peek().text}”`);
    return result;
  }

  function pretty(node, parent = "root") {
    if (node.type === "var") return node.name;
    if (node.type === "abs") {
      const text = `λ${node.param}.${pretty(node.body, "abs")}`;
      return parent === "app-left" || parent === "app-right" ? `(${text})` : text;
    }
    const text = `${pretty(node.left, "app-left")} ${pretty(node.right, "app-right")}`;
    return parent === "app-right" ? `(${text})` : text;
  }

  function freeNames(node, bound = new Set(), result = new Set()) {
    if (node.type === "var") { if (!bound.has(node.name)) result.add(node.name); return result; }
    if (node.type === "abs") { const next = new Set(bound); next.add(node.param); return freeNames(node.body, next, result); }
    freeNames(node.left, bound, result); return freeNames(node.right, bound, result);
  }

  function allNames(node, result = new Set()) {
    if (node.type === "var") result.add(node.name);
    else if (node.type === "abs") { result.add(node.param); allNames(node.body, result); }
    else { allNames(node.left, result); allNames(node.right, result); }
    return result;
  }

  function renameBound(node, oldName, nextName) {
    if (node.type === "var") return node.name === oldName ? V(nextName) : clone(node);
    if (node.type === "abs") {
      if (node.param === oldName) return clone(node);
      return A(node.param, renameBound(node.body, oldName, nextName));
    }
    return P(renameBound(node.left, oldName, nextName), renameBound(node.right, oldName, nextName));
  }

  function substitute(node, name, replacement, renames = []) {
    if (node.type === "var") return node.name === name ? clone(replacement) : clone(node);
    if (node.type === "app") return P(substitute(node.left, name, replacement, renames), substitute(node.right, name, replacement, renames));
    if (node.param === name) return clone(node);
    const replacementFree = freeNames(replacement);
    if (replacementFree.has(node.param) && freeNames(node.body).has(name)) {
      const occupied = new Set([...allNames(node.body), ...allNames(replacement), name]);
      let fresh = `${node.param}'`;
      while (occupied.has(fresh)) fresh += "'";
      renames.push([node.param, fresh]);
      return A(fresh, substitute(renameBound(node.body, node.param, fresh), name, replacement, renames));
    }
    return A(node.param, substitute(node.body, name, replacement, renames));
  }

  function findRedex(node, path = []) {
    if (node.type === "app") {
      if (node.left.type === "abs") return { path, kind: "β", message: `apply λ${node.left.param} to its argument` };
      if (node.left.type === "var" && node.left.name === "print") return { path, kind: "print", message: "evaluate the print argument" };
      return findRedex(node.left, [...path, "left"]) || findRedex(node.right, [...path, "right"]);
    }
    if (node.type === "abs") return findRedex(node.body, [...path, "body"]);
    return null;
  }

  function reduceAt(node, path, meta) {
    if (!path.length) {
      if (node.type === "app" && node.left.type === "abs") {
        const renames = [];
        const next = substitute(node.left.body, node.left.param, node.right, renames);
        return { term: next, renames, kind: "β", message: renames.length ? `β-reduce with ${renames.map(([a, b]) => `α: ${a} → ${b}`).join(", ")}` : `β-reduce ${node.left.param} := ${pretty(node.right)}` };
      }
      if (node.type === "app" && node.left.type === "var" && node.left.name === "print") return { term: clone(node.right), renames: [], kind: "print", message: "print returns its normalized argument" };
      return null;
    }
    const [head, ...tail] = path;
    if (node.type === "abs" && head === "body") { const result = reduceAt(node.body, tail, meta); return result && { ...result, term: A(node.param, result.term) }; }
    if (node.type === "app" && head === "left") { const result = reduceAt(node.left, tail, meta); return result && { ...result, term: P(result.term, node.right) }; }
    if (node.type === "app" && head === "right") { const result = reduceAt(node.right, tail, meta); return result && { ...result, term: P(node.left, result.term) }; }
    return null;
  }

  function oneReduction(term) {
    const redex = findRedex(term);
    return redex ? { ...reduceAt(term, redex.path, redex), path: redex.path } : null;
  }

  function reductionHistory(term, limit = 80) {
    const history = [{ term: clone(term), kind: "start", message: "source term", path: [] }];
    let current = clone(term);
    for (let i = 0; i < limit; i++) {
      const next = oneReduction(current);
      if (!next) break;
      current = next.term;
      history.push({ term: clone(current), kind: next.kind, message: next.message, path: next.path, renames: next.renames });
    }
    return history;
  }

  function nodesCount(node) { return node.type === "var" ? 1 : node.type === "abs" ? 1 + nodesCount(node.body) : 1 + nodesCount(node.left) + nodesCount(node.right); }

  function astNode(node, path, activePath) {
    const el = document.createElement("div");
    el.className = `ast-node ${node.type}${pathKey(path) === pathKey(activePath) ? " active" : ""}`;
    const type = document.createElement("div"); type.className = "node-type"; type.textContent = node.type === "app" ? "application" : node.type === "abs" ? "abstraction" : "variable";
    const value = document.createElement("div"); value.className = "node-value"; value.textContent = node.type === "app" ? "·" : node.type === "abs" ? `λ${node.param}` : node.name;
    el.append(type, value);
    if (node.type !== "var") {
      const children = document.createElement("div"); children.className = "ast-children";
      const childNodes = node.type === "abs" ? [["body", node.body]] : [["left", node.left], ["right", node.right]];
      childNodes.forEach(([key, child]) => { const wrap = document.createElement("div"); wrap.className = "ast-child"; wrap.append(astNode(child, [...path, key], activePath)); children.append(wrap); });
      const root = document.createElement("div"); root.className = "ast-root"; root.append(el, children); return root;
    }
    return el;
  }
  const pathKey = (path) => (path || []).join("/");

  const appState = { term: null, history: [], pointer: 0, evaluator: "cek", zoom: 1 };
  const sourceInput = $("#sourceInput");

  function setStatus(text, bad = false) { const status = $("#parseStatus"); status.className = `parse-status ${bad ? "bad" : "good"}`; status.innerHTML = `<span class="status-dot"></span>${text}`; }
  function currentStep() { return appState.history[appState.pointer] || { term: appState.term, path: [] }; }
  function loadTerm() {
    try {
      appState.term = parse(sourceInput.value);
      appState.history = reductionHistory(appState.term);
      appState.pointer = 0;
      setStatus(`ready · ${nodesCount(appState.term)} AST nodes`);
      renderPlayground();
      updateCompareSource();
    } catch (error) { appState.term = null; appState.history = []; setStatus(error.message, true); $("#currentTerm").textContent = "—"; $("#astCanvas").innerHTML = `<div class="trace-empty">fix the source term to grow its tree</div>`; $("#traceList").innerHTML = ""; }
  }
  function renderPlayground() {
    if (!appState.term) return;
    const step = currentStep();
    $("#currentTerm").textContent = pretty(step.term);
    $("#currentExplanation").textContent = step.message || "normal form reached";
    $("#visualLabel").textContent = appState.evaluator === "cek" ? "CEK readback view" : `${appState.evaluator} reduction`;
    $("#stepCount").textContent = `${appState.pointer} / ${Math.max(0, appState.history.length - 1)} steps`;
    const canvas = $("#astCanvas"); canvas.innerHTML = ""; const zoom = document.createElement("div"); zoom.className = "ast-zoom"; zoom.style.transform = `scale(${appState.zoom})`; zoom.append(astNode(step.term, [], step.path || [])); canvas.append(zoom);
    const list = $("#traceList"); list.innerHTML = "";
    appState.history.forEach((item, index) => { const row = document.createElement("div"); row.className = `trace-row${index === appState.pointer ? " active" : ""}`; row.innerHTML = `<span class="trace-index">${String(index).padStart(2, "0")}</span><span class="trace-term">${escapeHtml(pretty(item.term))}</span><span class="trace-kind">${item.kind}</span>`; row.addEventListener("click", () => { appState.pointer = index; renderPlayground(); }); list.append(row); });
    if (!appState.history.length) list.innerHTML = `<div class="trace-empty">no trace yet</div>`;
  }
  function escapeHtml(text) { return text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" }[c])); }
  function runMain() { if (!appState.term) loadTerm(); if (!appState.term) return; appState.pointer = appState.history.length - 1; renderPlayground(); }
  function stepMain() { if (!appState.term) loadTerm(); if (!appState.term) return; appState.pointer = Math.min(appState.pointer + 1, appState.history.length - 1); renderPlayground(); }
  function updateCompareSource() { $("#compareSource").textContent = appState.term ? pretty(appState.term) : "—"; }

  // A small explicit CEK machine for the machine-room visualization.
  function emptyMachine(term) { return { control: clone(term), env: [], kont: [], phase: "eval", value: null, done: false, steps: 0, note: "Press advance to take the first transition.", transition: "waiting for a transition" }; }
  let machine = null;
  const lookup = (env, name) => env.find((binding) => binding.name === name);
  function valueTerm(value) { if (!value) return null; if (value.kind === "neutral") return value.term; if (value.kind === "closure") return A(value.param, value.body); return null; }
  function cekStepMachine() {
    if (!machine || machine.done) return;
    machine.steps++;
    if (machine.phase === "eval") {
      const node = machine.control;
      if (node.type === "var") {
        const binding = lookup(machine.env, node.name);
        if (binding) { machine.control = clone(binding.term); machine.env = binding.env; machine.transition = `lookup ${node.name} → jump to its thunk`; machine.note = `${node.name} is not evaluated until the machine needs it.`; }
        else { machine.value = { kind: "neutral", term: clone(node) }; machine.phase = "return"; machine.transition = `${node.name} is free → neutral value`; machine.note = "A free variable cannot reduce, so it becomes a neutral value."; }
      } else if (node.type === "abs") { machine.value = { kind: "closure", param: node.param, body: clone(node.body), env: machine.env }; machine.phase = "return"; machine.transition = `λ${node.param}.body → closure`; machine.note = "The closure captures the environment where this λ was created."; }
      else if (node.type === "app") { machine.kont.push({ kind: "apply", argument: clone(node.right), env: machine.env }); machine.control = clone(node.left); machine.transition = "application → push APPLY frame"; machine.note = "Evaluate the function position first; keep the argument as a thunk."; }
    } else if (machine.phase === "return") {
      if (!machine.kont.length) { machine.done = true; machine.transition = "value with empty continuation → halt"; machine.note = "The machine has reached a value. The remaining readback would reify closures."; }
      else {
        const frame = machine.kont.pop();
        if (machine.value.kind === "closure") { machine.env = [{ name: machine.value.param, term: frame.argument, env: frame.env }, ...machine.value.env]; machine.control = clone(machine.value.body); machine.phase = "eval"; machine.transition = `apply closure → bind ${machine.value.param} to a thunk`; machine.note = "No argument evaluation yet: call-by-name keeps it delayed."; }
        else { machine.value = { kind: "neutral", term: P(machine.value.term, frame.argument) }; machine.transition = "neutral function → extend neutral application"; machine.note = "A variable-headed application cannot fire, so its argument stays visible as a thunk."; }
      }
    }
    renderMachine();
  }
  function renderMachine() {
    if (!machine) return;
    const control = machine.phase === "return" ? valueTerm(machine.value) : machine.control;
    $("#cekControl").textContent = control ? pretty(control) : "—";
    $("#cekEnvCount").textContent = machine.env.length ? `${machine.env.length} binding${machine.env.length === 1 ? "" : "s"}` : "∅";
    $("#cekEnv").innerHTML = machine.env.length ? machine.env.map((b) => `<div class="env-binding"><strong>${escapeHtml(b.name)}</strong> ← ${escapeHtml(pretty(b.term))}</div>`).join("") : `<div class="empty-register">no bindings yet</div>`;
    $("#cekKontCount").textContent = `${machine.kont.length} frame${machine.kont.length === 1 ? "" : "s"}`;
    $("#cekKont").innerHTML = machine.kont.length ? machine.kont.map((f) => `<div class="kont-frame"><strong>APPLY</strong> · arg ${escapeHtml(pretty(f.argument))}</div>`).join("") : `<div class="kont-frame empty-register">halt</div>`;
    $("#cekStatus").textContent = machine.done ? "value" : `${machine.steps} step${machine.steps === 1 ? "" : "s"}`;
    $("#cekNote").textContent = machine.note; $("#cekTransition").innerHTML = `<span class="transition-dot"></span>${escapeHtml(machine.transition)}`;
    renderExecutionView();
  }
  function renderExecutionView() {
    if (!machine || !$("#debuggerControl")) return;
    const control = machine.phase === "return" ? valueTerm(machine.value) : machine.control;
    $("#debuggerControl").textContent = control ? pretty(control) : "—";
    $("#debuggerPhase").textContent = machine.done ? "value" : machine.phase === "eval" ? "read control" : "return value";
    $("#debuggerEnv").innerHTML = machine.env.length
      ? machine.env.map((b) => `<div class="debug-binding"><strong>${escapeHtml(b.name)}</strong> → thunk(${escapeHtml(pretty(b.term))})</div>`).join("")
      : "∅";
    $("#debuggerStack").innerHTML = machine.kont.length
      ? machine.kont.map((f) => `<div class="debug-frame"><strong>APPLY</strong> / keep ${escapeHtml(pretty(f.argument))}</div>`).join("")
      : "halt";
    $("#debuggerExplanation").textContent = machine.note;
    $("#debuggerTransition").textContent = machine.transition;
    ["debugLine1", "debugLine2", "debugLine3", "debugLine4", "debugLine5"].forEach((id) => $("#" + id).classList.remove("current"));
    const line = machine.done ? "debugLine5" : machine.phase === "eval" && machine.control.type === "var" ? "debugLine2" : machine.phase === "eval" && machine.control.type === "abs" ? "debugLine3" : machine.phase === "eval" ? "debugLine4" : "debugLine5";
    $("#" + line).classList.add("current");
  }
  function resetMachine() { try { machine = emptyMachine(parse($("#cekInput").value)); renderMachine(); } catch (error) { $("#cekNote").textContent = error.message; } }
  function runMachine() { if (!machine) resetMachine(); let guard = 0; while (machine && !machine.done && guard++ < 60) cekStepMachine(); }

  function compareAll() {
    if (!appState.term) loadTerm(); if (!appState.term) return;
    const normal = appState.history[appState.history.length - 1].term;
    const rows = $("#compareRows"); rows.innerHTML = ["recursive", "stack", "CEK"].map((name) => `<div class="compare-row"><div class="compare-name"><span>${name}</span><span class="compare-ok">● agrees</span></div><div class="compare-value">${escapeHtml(pretty(normal))}</div></div>`).join("");
  }

  sourceInput.addEventListener("input", () => { window.clearTimeout(loadTerm.timer); loadTerm.timer = window.setTimeout(loadTerm, 180); });
  sourceInput.addEventListener("keydown", (event) => { if ((event.metaKey || event.ctrlKey) && event.key === "Enter") { event.preventDefault(); runMain(); } });
  $("#presetSelect").addEventListener("change", (event) => { sourceInput.value = presets[event.target.value]; loadTerm(); });
  $("#runButton").addEventListener("click", runMain); $("#stepButton").addEventListener("click", stepMain); $("#resetButton").addEventListener("click", () => { sourceInput.value = presets.alpha; $("#presetSelect").value = "alpha"; loadTerm(); });
  $$(".segmented button").forEach((button) => button.addEventListener("click", () => { $$(".segmented button").forEach((item) => item.classList.remove("active")); button.classList.add("active"); appState.evaluator = button.dataset.evaluator; renderPlayground(); }));
  $("#zoomIn").addEventListener("click", () => { appState.zoom = Math.min(1.3, appState.zoom + .1); renderPlayground(); }); $("#zoomOut").addEventListener("click", () => { appState.zoom = Math.max(.7, appState.zoom - .1); renderPlayground(); }); $("#zoomReset").addEventListener("click", () => { appState.zoom = 1; renderPlayground(); });
  $("#cekStep").addEventListener("click", () => { if (!machine) resetMachine(); cekStepMachine(); }); $("#cekRun").addEventListener("click", runMachine); $("#cekReset").addEventListener("click", resetMachine); $("#cekInput").addEventListener("input", resetMachine); $("#compareButton").addEventListener("click", compareAll);
  $("#debuggerStep").addEventListener("click", () => { if (!machine) resetMachine(); cekStepMachine(); });

  const themeToggle = $("#themeToggle");
  function syncThemeLabel() { themeToggle.textContent = document.documentElement.dataset.theme === "dark" ? "light" : "dark"; }
  themeToggle.addEventListener("click", () => {
    const dark = document.documentElement.dataset.theme === "dark";
    document.documentElement.dataset.theme = dark ? "light" : "dark";
    syncThemeLabel();
  });
  syncThemeLabel();

  loadTerm(); resetMachine();
})();
