import { createRequire } from "node:module";
import { filledRows, nameSentence, row } from "./review-blocks.mjs";

// The repo's TypeScript 7 has no parser API for scripts, so this borrows the TypeScript 6 the checker ships with.
const ts = createRequire(createRequire(import.meta.url).resolve("tla/package.json"))("@typescript/typescript6");

const PURE_METHODS = new Set(
  "at concat entries every filter find findIndex flat flatMap forEach get has includes indexOf join keys lastIndexOf map reduce slice some toSorted toString values with".split(
    " ",
  ),
);
const TIMING = [
  ["always", "Every step"],
  ["eventually", "Eventually"],
  ["alwaysEventually", "Again and again"],
  ["eventuallyAlways", "In the end, always"],
  ["leadsTo", "Once"],
];
const FAIRNESS = {
  fair: "Must run in the end if it stays able to",
  strongFair: "Must run in the end if it is able to again and again",
};

const isFunction = (node) => node && (ts.isArrowFunction(node) || ts.isFunctionExpression(node));
const exported = (statement) => /^export\b/.test(statement.getText());

/** Returns a node's source, with lines after the first moved left to sit under `pad`. */
function code(node, pad = "") {
  const { character } = node.getSourceFile().getLineAndCharacterOfPosition(node.getStart());
  const indent = new RegExp(`^ {0,${character}}`);
  const lines = node.getText().replace(/;$/, "").split("\n");
  return lines.map((line, index) => (index ? pad + line.replace(indent, "") : line)).join("\n");
}

function tagsOf(node) {
  return new Map(ts.getJSDocTags(node).map((tag) => [tag.tagName.text, ts.getTextOfJSDocComment(tag.comment) ?? ""]));
}

function declarationParts(statement) {
  const isState = statement.declarationList.flags & ts.NodeFlags.Let;
  return statement.declarationList.declarations.map((node) => {
    const name = node.name.getText();
    if (isState) return { kind: "state", name, node, statement };
    if (isFunction(node.initializer))
      return { kind: "function", name, node: node.initializer, statement, tags: tagsOf(node) };
    return { kind: "constant", name, node, statement };
  });
}

function statementParts(statement) {
  if (ts.isVariableStatement(statement)) return declarationParts(statement);
  if (ts.isFunctionDeclaration(statement) && statement.name)
    return [{ kind: "function", name: statement.name.text, node: statement, statement, tags: tagsOf(statement) }];
  if (ts.isImportDeclaration(statement)) return [{ kind: "import", name: "Imports", statement }];
  const name = ts.isTypeAliasDeclaration(statement) || ts.isInterfaceDeclaration(statement) ? statement.name.text : "";
  return [{ kind: name ? "type" : "other", name: name || "Other code", statement }];
}

function importedNames(parts) {
  const names = new Set();
  for (const { statement } of parts.filter((part) => part.kind === "import")) {
    const clause = statement.importClause;
    if (clause?.name) names.add(clause.name.text);
    const bindings = clause?.namedBindings;
    if (bindings && ts.isNamespaceImport(bindings)) names.add(bindings.name.text);
    else bindings?.elements.forEach((element) => names.add(element.name.text));
  }
  return names;
}

function readModel(source) {
  const file = ts.createSourceFile("model.ts", source, ts.ScriptTarget.Latest, true);
  const parts = file.statements.flatMap(statementParts);
  const named = (kind) => new Map(parts.filter((part) => part.kind === kind).map((part) => [part.name, part]));
  return {
    parts,
    state: named("state"),
    functions: named("function"),
    constants: named("constant"),
    imported: importedNames(parts),
  };
}

function bindingNames(name, names) {
  if (ts.isIdentifier(name)) names.add(name.text);
  else name.elements?.forEach((element) => element.name && bindingNames(element.name, names));
}

/** Names a function declares itself, which hide state variables of the same name inside it. */
function declaredNames(node) {
  const names = new Set();
  const visit = (child) => {
    if (ts.isParameter(child) || ts.isVariableDeclaration(child)) bindingNames(child.name, names);
    if ((ts.isFunctionDeclaration(child) || ts.isFunctionExpression(child)) && child.name) names.add(child.name.text);
    ts.forEachChild(child, visit);
  };
  visit(node);
  return names;
}

const unwrapped = (node) =>
  ts.isPropertyAccessExpression(node) ||
  ts.isElementAccessExpression(node) ||
  ts.isNonNullExpression(node) ||
  ts.isParenthesizedExpression(node)
    ? unwrapped(node.expression)
    : node;

/** Lists the identifiers an assignment writes to, looking through `a.b[c]` and destructuring. */
function assignedRoots(target) {
  const root = unwrapped(target);
  if (ts.isIdentifier(root)) return [root];
  if (ts.isArrayLiteralExpression(root)) return root.elements.flatMap(assignedRoots);
  if (ts.isObjectLiteralExpression(root))
    return root.properties.flatMap((property) => assignedRoots(property.initializer ?? property.name));
  return [];
}

const isAssignment = (kind) => kind >= ts.SyntaxKind.FirstAssignment && kind <= ts.SyntaxKind.LastAssignment;

function writtenNodes(node) {
  if (ts.isBinaryExpression(node) && isAssignment(node.operatorToken.kind)) return assignedRoots(node.left);
  const updates = node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken;
  if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) && updates)
    return assignedRoots(node.operand);
  if (ts.isDeleteExpression(node)) return assignedRoots(node.expression);
  return [];
}

const isNamePosition = (id) => {
  const { parent } = id;
  if (ts.isPropertyAccessExpression(parent) || ts.isPropertyAssignment(parent)) return parent.name === id;
  return ts.isBindingElement(parent) && parent.propertyName === id;
};

const mentionsState = (node, isState) =>
  (ts.isIdentifier(node) && isState(node)) ||
  isFunction(node) ||
  Boolean(ts.forEachChild(node, (child) => mentionsState(child, isState)));

/** Whether a call runs code the model can't see into: imported code given state or a callback, or a method of a constant such as a factory's result. */
function isOpaque(model, call, root, method, isState) {
  if (model.imported.has(root.text)) return call.arguments.some((arg) => mentionsState(arg, isState));
  return Boolean(method) && model.constants.has(root.text);
}

function noteCall(model, call, effects, isState) {
  const callee = call.expression;
  const root = unwrapped(callee);
  if (!ts.isIdentifier(root) || effects.local.has(root.text)) return;
  const method = ts.isPropertyAccessExpression(callee) ? callee.name.text : "";
  if (isState(root) && method && !PURE_METHODS.has(method)) effects.writes.add(root.text);
  if (isOpaque(model, call, root, method, isState)) effects.unknown.add(`${callee.getText()}(…)`);
}

function noteIdentifier(model, id, effects, isState) {
  if (isNamePosition(id) || effects.local.has(id.text)) return;
  if (isState(id)) effects.reads.add(id.text);
  const helper = model.functions.get(id.text);
  if (helper || model.constants.has(id.text)) effects.uses.add(id.text);
  if (!helper || effects.seen.has(id.text)) return;
  effects.seen.add(id.text);
  const inner = effectsOf(model, helper.node, effects.seen);
  for (const key of ["reads", "writes", "unknown"]) inner[key].forEach((value) => effects[key].add(value));
}

/** Finds which state variables a function reads and writes, following the model's own functions. */
function effectsOf(model, node, seen = new Set()) {
  const effects = {
    reads: new Set(),
    writes: new Set(),
    unknown: new Set(),
    uses: new Set(),
    seen,
    local: declaredNames(node),
  };
  const isState = (id) => model.state.has(id.text) && !effects.local.has(id.text);
  const visit = (child) => {
    if (ts.isTypeNode(child)) return;
    if (ts.isIdentifier(child)) noteIdentifier(model, child, effects, isState);
    if (ts.isCallExpression(child)) noteCall(model, child, effects, isState);
    for (const id of writtenNodes(child)) if (isState(id)) effects.writes.add(id.text);
    ts.forEachChild(child, visit);
  };
  visit(node.body ?? node);
  return effects;
}

const stops = (node) =>
  (ts.isReturnStatement(node) && !node.expression) ||
  (ts.isBlock(node) && node.statements.length === 1 && stops(node.statements[0]));
const isGuard = (node) => ts.isIfStatement(node) && !node.elseStatement && stops(node.thenStatement);

function branchLines(node, depth) {
  return (ts.isBlock(node) ? [...node.statements] : [node]).map((child) => statementText(child, depth));
}

function ifText(node, depth, opener = "if") {
  const pad = "  ".repeat(depth);
  const lines = [`${pad}${opener} ${code(node.expression, pad)}`, ...branchLines(node.thenStatement, depth + 1)];
  const otherwise = node.elseStatement;
  if (otherwise && ts.isIfStatement(otherwise)) lines.push(ifText(otherwise, depth, "else if"));
  else if (otherwise) lines.push(`${pad}else`, ...branchLines(otherwise, depth + 1));
  return lines.join("\n");
}

/** Writes a statement as a step, keeping each condition above what it controls and any other statement as its code. */
function statementText(node, depth = 0) {
  const pad = "  ".repeat(depth);
  if (isGuard(node)) return `${pad}stop if ${code(node.expression, pad)}`;
  if (stops(node)) return `${pad}stop`;
  if (ts.isIfStatement(node)) return ifText(node, depth);
  return pad + code(node, pad);
}

const paramTexts = (node) => node.parameters.map((param) => param.getText());
const inStateOrder = (model, names) => [...model.state.keys()].filter((name) => names.has(name));

function actionBlock(model, target, { name, node, tags }, effects) {
  const body = ts.isBlock(node.body) ? [...node.body.statements] : [node.body];
  const leading = body.findIndex((statement) => !isGuard(statement));
  const cut = leading < 0 ? body.length : leading;
  const fairness = Object.entries(FAIRNESS).flatMap(([tag, text]) => (tags.has(tag) ? [text] : []));
  const rows = [
    row("Takes", "names", paramTexts(node)),
    row(
      "Stops if",
      "code",
      body.slice(0, cut).map((guard) => code(guard.expression)),
    ),
    row(
      "Does",
      "code",
      body.slice(cut).map((statement) => statementText(statement)),
    ),
    row("Changes", "names", inStateOrder(model, effects.writes)),
    row("Calls outside the model", "code", [...effects.unknown]),
    row("Uses", "names", [...effects.uses]),
    row("Fairness", "text", fairness),
  ];
  return {
    id: `${target}:action:${name}`,
    kind: "Action",
    title: nameSentence(name),
    rows: filledRows(rows),
  };
}

/** Splits a rule's condition on its top-level `&&`, or returns its whole body when it isn't one expression. */
function ruleParts(node) {
  const body = node.body;
  const only = ts.isBlock(body) && body.statements.length === 1 ? body.statements[0] : null;
  const expression = ts.isBlock(body) ? only && ts.isReturnStatement(only) && only.expression : body;
  if (!expression) return [code(body)];
  const split = (part) => {
    const inner = ts.isParenthesizedExpression(part) ? part.expression : part;
    const isAnd = ts.isBinaryExpression(inner) && inner.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken;
    return isAnd ? [...split(inner.left), ...split(inner.right)] : [code(part)];
  };
  return split(expression);
}

function changerRows(effects, actions) {
  if (effects.unknown.size) return [];
  const breaks = (action) => [...action.effects.writes].some((name) => effects.reads.has(name));
  const sure = actions.filter(breaks).map((action) => nameSentence(action.name));
  const unsure = actions
    .filter((action) => action.effects.unknown.size && !breaks(action))
    .map((action) => nameSentence(action.name));
  const none = row("Depends on", "text", ["No action changes what it reads"]);
  return [sure.length ? row("Depends on", "names", sure) : none, row("Might depend on", "names", unsure)];
}

const ruleStatus = (name, brokenRule) => {
  if (!brokenRule) return { status: "Holds", tone: "good" };
  return name === brokenRule ? { status: "Broken", tone: "bad" } : { status: "Not checked past this bug" };
};

function ruleBlock(model, target, name, brokenRule, actions) {
  const base = { id: `${target}:rule:${name}`, kind: "Rule", ...ruleStatus(name, brokenRule) };
  const rule = model.functions.get(name);
  if (!rule) return { ...base, title: nameSentence(name), rows: [row("Rule", "code", [name])] };
  const follows = rule.tags.get("leadsTo")?.split(/\s/)[0];
  const then = follows && model.functions.get(follows);
  const effects = effectsOf(model, rule.node, new Set([name]));
  if (then) effectsOf(model, then.node, effects.seen).reads.forEach((read) => effects.reads.add(read));
  const timing = TIMING.find(([tag]) => rule.tags.has(tag))?.[1] ?? "Always";
  const rows = [
    row(
      "Takes",
      "names",
      paramTexts(rule.node).map((param) => param.replace(/\s+/g, " ")),
    ),
    row(timing, "code", ruleParts(rule.node)),
    row("Then eventually", "code", then ? ruleParts(then.node) : []),
    row("Reads", "names", inStateOrder(model, effects.reads)),
    ...changerRows(effects, actions),
    row(
      "Uses",
      "names",
      [...effects.uses].filter((used) => used !== follows),
    ),
  ];
  const title = follows ? `${nameSentence(follows)}, once ${nameSentence(name).toLowerCase()}` : nameSentence(name);
  return { ...base, title, rows: filledRows(rows) };
}

function stateBlock(model, target) {
  const rows = [...model.state.values()].map(({ name, node }) => {
    const start = node.initializer ? code(node.initializer) : "undefined";
    const type = node.type?.getText().replace(/\s+/g, " ");
    if (!type) return row(name, "code", [start]);
    // A short type fits beside the value; a long one gets its own line so neither wraps mid-way.
    return row(name, "code", type.length > 24 ? [start, `// ${type}`] : [`${start}  // ${type}`]);
  });
  return { id: `${target}:state`, kind: "State", title: "State", rows };
}

/** Collects everything that is not state, an action or a rule, so no model code goes unseen. */
function definitionsBlock(model, target, shown) {
  const rows = new Map();
  for (const part of model.parts.filter((part) => part.kind !== "state" && !shown.has(part.name))) {
    const label = rows.get(part.name) ?? rows.set(part.name, row(part.name, "code", [])).get(part.name);
    const text = code(part.statement);
    if (!label.values.includes(text)) label.values.push(text);
  }
  return rows.size
    ? [{ id: `${target}:definitions`, kind: "Definitions", title: "Definitions", rows: [...rows.values()] }]
    : [];
}

/**
 * Turns a tla-ts model into review blocks: each rule, its state, each action and the definitions they use.
 * @param {string} source
 * @param {{ model: string, rules: string[], brokenRule?: string }} options
 * @returns {import("./review-blocks.mjs").ReviewBlock[]}
 */
export function modelBlocks(source, { model: name, rules, brokenRule }) {
  const model = readModel(source);
  const target = `tla:${name}`;
  const ruleNames = new Set(rules);
  const followed = rules.map((rule) => model.functions.get(rule)?.tags.get("leadsTo")?.split(/\s/)[0]).filter(Boolean);
  const actions = [...model.functions.values()]
    .filter((part) => exported(part.statement) && !ruleNames.has(part.name) && !followed.includes(part.name))
    .map((part) => ({ ...part, effects: effectsOf(model, part.node, new Set([part.name])) }));
  const shown = new Set([...rules, ...followed, ...actions.map((action) => action.name)]);
  return [
    ...rules.map((rule) => ruleBlock(model, target, rule, brokenRule, actions)),
    stateBlock(model, target),
    ...actions.map((action) => actionBlock(model, target, action, action.effects)),
    ...definitionsBlock(model, target, shown),
  ];
}
