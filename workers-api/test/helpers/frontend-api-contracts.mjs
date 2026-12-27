import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

// Inspect actual frontend call sites/builders, never execute app code or read
// environment files. Dynamic IDs are fixtures; finite action unions/calls expand.
export function collectFrontendApiContracts(root) {
  const contracts = [];
  function scan(file) {
    const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    const nodes = [];
    function walk(node) { nodes.push(node); ts.forEachChild(node, walk); }
    walk(source);
    function choices(expression, prefix) {
      if (ts.isStringLiteralLike(expression)) return [expression.text];
      if (ts.isConditionalExpression(expression)) return [...choices(expression.whenTrue, prefix), ...choices(expression.whenFalse, prefix)];
      const name = expression.getText(source);
      if (!prefix.endsWith('/')) return ['']; // query/suffix builder, not a segment
      for (let scope = expression.parent; scope; scope = scope.parent) {
        if (!ts.isFunctionLike(scope)) continue;
        const index = scope.parameters.findIndex(p => p.name.getText(source) === name);
        if (index < 0) continue;
        const type = scope.parameters[index].type;
        if (type && ts.isUnionTypeNode(type) && type.types.every(t => ts.isLiteralTypeNode(t) && ts.isStringLiteral(t.literal))) {
          return type.types.map(t => t.literal.text);
        }
        const functionName = scope.name?.getText(source) ?? (ts.isVariableDeclaration(scope.parent) ? scope.parent.name.getText(source) : undefined);
        const literals = nodes.filter(n => ts.isCallExpression(n) && n.expression.getText(source) === functionName)
          .map(n => n.arguments[index]).filter(n => n && ts.isStringLiteralLike(n)).map(n => n.text);
        if (literals.length) return [...new Set(literals)];
      }
      if (prefix === '/api/v1/events/' || prefix === '/api/v1/public/shares/') return ['ExampleEventToken1234567'];
      if (prefix === '/api/v1/public/templates/' || prefix === '/api/v1/project-templates/') return ['a'.repeat(24)];
      return [prefix.startsWith('/api/v1/bot/') ? '11111111-1111-4111-8111-111111111111' : '42'];
    }
    function render(node, prefix = '') {
      if (ts.isStringLiteralLike(node)) return [node.text];
      if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
        return render(node.left).flatMap(left => render(node.right, left).map(right => left + right));
      }
      if (ts.isConditionalExpression(node)) return [...render(node.whenTrue), ...render(node.whenFalse)];
      if (ts.isTemplateExpression(node)) {
        let paths = [node.head.text];
        for (const span of node.templateSpans) paths = paths.flatMap(p => p.includes('?') ? [p] : choices(span.expression, p).map(v => p + v + span.literal.text));
        return paths;
      }
      return choices(node, prefix);
    }
    const apiCall = node => ts.isCallExpression(node) && /^(?:apiFetch|serverApiFetch|resolveConfiguredApiBaseUrl)/.test(node.expression.getText(source));
    function methodFrom(options) {
      if (!options) return 'GET';
      if (!ts.isObjectLiteralExpression(options)) throw new Error(`${file}: API options must have an explicit method contract`);
      if (options.properties.some(p => ts.isSpreadAssignment(p) || (p.name?.text === 'method' && !ts.isPropertyAssignment(p)) || (p.name && ts.isComputedPropertyName(p.name)))) {
        throw new Error(`${file}: dynamic API options need an explicit method contract`);
      }
      const property = options.properties.find(p => ts.isPropertyAssignment(p) && p.name.text === 'method');
      if (!property) return 'GET';
      if (!ts.isStringLiteralLike(property.initializer)) throw new Error(`${file}: dynamic API method needs an explicit contract`);
      return property.initializer.text;
    }
    function containingFunction(node) {
      for (let scope = node.parent; scope; scope = scope.parent) if (ts.isFunctionLike(scope)) return scope;
    }
    function methodsFor(expression, seen = new Set()) {
      if (seen.has(expression)) return [];
      seen.add(expression);
      const parent = expression.parent;
      if (apiCall(parent) && parent.arguments[0] === expression) return [methodFrom(parent.arguments[({ apiFetchForOwner: 2, apiFetchForReauthenticatedBotOwner: 3 })[parent.expression.getText(source)] ?? 1])];
      if (ts.isConditionalExpression(parent) || ts.isTemplateSpan(parent) || ts.isTemplateExpression(parent)) return methodsFor(parent, seen);
      if (ts.isPropertyAssignment(parent) && parent.name.getText(source) === 'path') {
        const init = parent.parent.properties.find(p => ts.isPropertyAssignment(p) && p.name.getText(source) === 'init');
        return [methodFrom(init?.initializer ?? parent.parent)];
      }
      if (ts.isReturnStatement(parent)) {
        const scope = containingFunction(parent);
        const name = scope?.name?.getText(source);
        if (name) return nodes.filter(n => ts.isCallExpression(n) && n.expression.getText(source) === name).flatMap(n => methodsFor(n, seen));
      }
      if (ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)) {
        const name = parent.name.text;
        const scope = containingFunction(parent);
        return nodes.filter(n => ts.isIdentifier(n) && n.text === name && n !== parent.name && (!scope || containingFunction(n) === scope))
          .flatMap(n => methodsFor(n, seen));
      }
      return [];
    }
    for (const node of nodes) {
      if (!(ts.isStringLiteralLike(node) || ts.isTemplateExpression(node))) continue;
      if (!(ts.isTemplateExpression(node) ? node.head.text : node.text).startsWith('/api/v1/')) continue;
      let expression = node;
      while (ts.isBinaryExpression(expression.parent) && expression.parent.operatorToken.kind === ts.SyntaxKind.PlusToken) expression = expression.parent;
      const methods = [...new Set(methodsFor(expression))];
      // Prefix checks and observability labels are not requests. Every API
      // call/builder discovered here must resolve its method from the caller,
      // never from the frontend route allowlist being tested.
      if (!methods.length) {
        const parent = expression.parent;
        if (apiCall(parent) || ts.isVariableDeclaration(parent) || ts.isReturnStatement(parent) || ts.isConditionalExpression(parent) || (ts.isPropertyAssignment(parent) && parent.name.getText(source) === 'path')) {
          throw new Error(`${file}: unresolved API method at line ${source.getLineAndCharacterOfPosition(expression.getStart(source)).line + 1}`);
        }
        continue;
      }
      const line = source.getLineAndCharacterOfPosition(expression.getStart(source)).line + 1;
      for (const sample of render(expression)) for (const method of methods) contracts.push({ path: sample.split('?', 1)[0], method, file: path.relative(root, file), line });
    }
  }
  function directory(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) directory(file);
      else if (/\.tsx?$/.test(entry.name) && !/\.test\./.test(entry.name) && entry.name !== 'api-routing.ts') scan(file);
    }
  }
  directory(root);
  return contracts;
}
