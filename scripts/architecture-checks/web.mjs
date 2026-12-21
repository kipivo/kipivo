import { Visitor } from "oxc-parser";

function property(object, name) {
  if (object?.type !== "ObjectExpression") return;
  return object.properties.find((item) => !item.computed && item.key?.name === name)?.value;
}

// Only the callbacks stripped by TanStack Start can refer to these server imports.
// Checking the binding's uses also catches a later local export or a call from a component.
export function isRouteHandlerImport(file, target, declaration, program) {
  if (declaration.type !== "ImportDeclaration" || declaration.specifiers.length !== 1) return false;
  const [binding] = declaration.specifiers;
  if (binding.type !== "ImportSpecifier" || /[?#]/.test(declaration.source.value)) return false;
  const locale =
    file === "src/routes/__root.tsx" &&
    target === "src/server/locale.server.ts" &&
    binding.imported.name === "readRequestLocale";
  const api =
    file === "src/routes/api.$.ts" &&
    target === "src/server/api-proxy.server.ts" &&
    binding.imported.name === "proxyToApi";
  if (!locale && !api) return false;

  const uses = [];
  const handlers = [];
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
        callee.object?.callee?.name === "createServerFn" &&
        callee.property?.name === "handler"
      ) {
        handlers.push(args[0]);
      }
      if (
        api &&
        callee.callee?.name === "createFileRoute" &&
        callee.arguments[0]?.value === "/api/$"
      ) {
        const server = property(args[0], "server");
        const methods = property(server, "handlers");
        if (methods?.type === "ObjectExpression") {
          for (const method of methods.properties) handlers.push(method.value);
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
