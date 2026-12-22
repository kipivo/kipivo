export const desktopBindings = new Map([
  ["src/lib/account.bindings.gen.ts", "src/lib/account/storage.ts"],
  ["src/lib/chat.bindings.gen.ts", "src/lib/agent/transport.ts"],
  ["src/lib/webview.bindings.gen.ts", "src/lib/agent/settings.ts"],
  ["src/lib/terminal.bindings.gen.ts", "src/lib/terminal.ts"],
]);

function desktopFeature(file) {
  // Only the runtime detector is shared. A new adapter belongs to its feature by default.
  if (file === "src/lib/runtime.ts") return;
  const adapter = file.match(/^src\/lib\/([^/.]+)/)?.[1];
  if (adapter) return adapter === "agent" ? "chat" : adapter;
  return file.match(/^src\/features\/([^/]+)(?:\/|$)/)?.[1];
}

export function desktopImportError(file, target) {
  if (target === "src/main.tsx") return "desktop modules cannot import the application entry";
  const owner = desktopBindings.get(target);
  if (owner) {
    if (owner === file) return;
    return `only ${owner} can import generated bindings for this feature`;
  }
  if (
    target.startsWith("src/lib/agent/") &&
    file !== "src/lib/agent.ts" &&
    !file.startsWith("src/lib/agent/")
  ) {
    return "keep process channels and protocol traffic inside the desktop agent adapter";
  }
  if (
    target.startsWith("src/lib/account/") &&
    file !== "src/lib/account.ts" &&
    !file.startsWith("src/lib/account/")
  ) {
    return "keep credentials and the device client inside the desktop account adapter";
  }
  if (file.startsWith("src/lib/") && target.startsWith("src/features/")) {
    return "desktop adapters cannot depend on features";
  }
  const from = desktopFeature(file);
  const to = desktopFeature(target);
  if (to && from !== to && file !== "src/main.tsx") {
    return "compose separate desktop features in src/main.tsx";
  }
}

const invokeMembers = new Map([
  ["@tauri-apps/api", "core"],
  ["@tauri-apps/api/index", "core"],
  ["@tauri-apps/api/core", "invoke"],
]);

// A namespace import (including a dynamic import) would also expose untyped invoke.
export function importsInvoke(node, source) {
  const member = invokeMembers.get(source.split(/[?#]/, 1)[0]);
  if (!member || node.type === "TSImportType" || node.importKind === "type") return false;
  if (node.type !== "ImportDeclaration") return true;
  return node.specifiers.some(
    (item) =>
      item.importKind !== "type" &&
      (item.type !== "ImportSpecifier" || (item.imported.name ?? item.imported.value) === member),
  );
}

// A local export has no module specifier. Collect top-level bindings first so
// aliases and exports preceding their imports are checked in the same way.
export function nativeReexports({ program, imports }) {
  const bindings = new Map();
  const exposed = [];
  function bind(pattern, value) {
    if (!pattern) return;
    if (pattern.type === "Identifier") bindings.set(pattern.name, value);
    if (pattern.type === "ObjectPattern") {
      for (const entry of pattern.properties) bind(entry.value ?? entry.argument, value);
    }
    if (pattern.type === "ArrayPattern") {
      for (const entry of pattern.elements) bind(entry, value);
    }
    if (pattern.type === "AssignmentPattern") bind(pattern.left, value);
    if (pattern.type === "RestElement") bind(pattern.argument, value);
  }

  for (const statement of program.body) {
    const declaration = statement.declaration ?? statement;
    if (declaration.type === "ImportDeclaration") {
      for (const { local } of declaration.specifiers) bindings.set(local.name, declaration);
    } else if (declaration.type === "TSImportEqualsDeclaration") {
      bindings.set(declaration.id.name, declaration.moduleReference);
    } else if (declaration.type === "TSTypeAliasDeclaration") {
      bindings.set(declaration.id.name, declaration.typeAnnotation);
      if (statement.type === "ExportNamedDeclaration") exposed.push(declaration.typeAnnotation);
    } else if (declaration.type === "VariableDeclaration") {
      for (const { id, init } of declaration.declarations) {
        bind(id, init);
        if (statement.type === "ExportNamedDeclaration") exposed.push(init);
      }
    }
    if (
      statement.type === "ExportAllDeclaration" ||
      (statement.type === "ExportNamedDeclaration" && statement.source)
    ) {
      exposed.push(statement);
    } else if (statement.type === "ExportNamedDeclaration") {
      for (const { local } of statement.specifiers) exposed.push(local);
    } else if (
      statement.type === "ExportDefaultDeclaration" ||
      statement.type === "TSExportAssignment"
    ) {
      exposed.push(statement.declaration ?? statement.expression);
    }
  }

  const sources = new Set();
  const seen = new Set();
  function trace(node) {
    if (!node || seen.has(node)) return;
    seen.add(node);
    if (imports.has(node)) {
      const source = imports.get(node);
      if (desktopBindings.has(source) || source.startsWith("@tauri-apps/")) sources.add(source);
      return;
    }
    switch (node.type) {
      case "Identifier":
        return trace(bindings.get(node.name));
      case "MemberExpression":
        return trace(node.object);
      case "TSTypeReference":
        return trace(node.typeName);
      case "TSQualifiedName":
        return trace(node.left);
      case "TSTypeQuery":
        return trace(node.exprName);
      case "ParenthesizedExpression":
      case "ChainExpression":
      case "TSInstantiationExpression":
      case "TSAsExpression":
      case "TSSatisfiesExpression":
      case "TSNonNullExpression":
      case "AwaitExpression":
      case "SpreadElement":
        return trace(node.expression ?? node.argument);
      case "ConditionalExpression":
        trace(node.consequent);
        return trace(node.alternate);
      case "LogicalExpression":
        trace(node.left);
        return trace(node.right);
      case "ObjectExpression":
        for (const property of node.properties) trace(property.value ?? property.argument);
        return;
      case "ArrayExpression":
        for (const element of node.elements) trace(element);
        return;
    }
  }
  for (const node of exposed) trace(node);
  return sources;
}
