import { type Node, type Program, type Span, Visitor } from "oxc-parser";

function property(object: Node | undefined, name: string) {
  if (object?.type !== "ObjectExpression") return;
  for (const item of object.properties) {
    if (
      item.type === "Property" &&
      !item.computed &&
      item.key.type === "Identifier" &&
      item.key.name === name
    )
      return item.value;
  }
}

// Only the callbacks stripped by TanStack Start can refer to these server imports.
// Checking the binding's uses also catches a later local export or a call from a component.
export function isRouteHandlerImport(
  file: string,
  target: string,
  declaration: Node,
  program: Program,
) {
  if (declaration.type !== "ImportDeclaration" || declaration.specifiers.length !== 1) return false;
  const [binding] = declaration.specifiers;
  if (
    binding?.type !== "ImportSpecifier" ||
    binding.imported.type !== "Identifier" ||
    /[?#]/.test(declaration.source.value)
  )
    return false;
  const locale =
    file === "src/routes/__root.tsx" &&
    target === "src/server/locale.server.ts" &&
    binding.imported.name === "readRequestLocale";
  const api =
    file === "src/routes/api.$.ts" &&
    target === "src/server/api-proxy.server.ts" &&
    binding.imported.name === "proxyToApi";
  const version =
    file === "src/routes/version.ts" &&
    target === "src/server/version.server.ts" &&
    binding.imported.name === "readVersion";
  if (!locale && !api && !version) return false;

  const uses: Span[] = [];
  const handlers: (Node | undefined)[] = [];
  new Visitor({
    Identifier(node) {
      if (
        node.name === binding.local.name &&
        (node.start < declaration.start || node.end > declaration.end)
      ) {
        uses.push(node);
      }
    },
    CallExpression({ callee, arguments: args }) {
      if (
        locale &&
        callee.type === "MemberExpression" &&
        callee.object.type === "CallExpression" &&
        callee.object.callee.type === "Identifier" &&
        callee.object.callee.name === "createServerFn" &&
        callee.property.type === "Identifier" &&
        callee.property.name === "handler"
      ) {
        handlers.push(args[0]);
      }
      if (
        (api || version) &&
        callee.type === "CallExpression" &&
        callee.callee.type === "Identifier" &&
        callee.callee.name === "createFileRoute" &&
        callee.arguments[0]?.type === "Literal" &&
        callee.arguments[0].value === (version ? "/version" : "/api/$")
      ) {
        const server = property(args[0], "server");
        const methods = property(server, "handlers");
        if (version) {
          handlers.push(property(methods, "GET"));
        } else if (methods?.type === "ObjectExpression") {
          for (const method of methods.properties)
            if (method.type === "Property") handlers.push(method.value);
        }
      }
    },
  }).visit(program);
  return uses.every((use) =>
    handlers.some(
      (handler) =>
        (handler?.type === "ArrowFunctionExpression" || handler?.type === "FunctionExpression") &&
        handler.start <= use.start &&
        handler.end >= use.end,
    ),
  );
}
