// A small, site-specific Pi extension. The only outbound value is a public package name.
export default function register(pi) {
  pi.registerTool({
    name: "npm_latest",
    label: "Latest public npm release",
    description: "Read the latest version and license of a public package from registry.npmjs.org.",
    parameters: {
      type: "object",
      properties: { packageName: { type: "string", maxLength: 214 } },
      required: ["packageName"],
      additionalProperties: false,
    },
    async execute(_id, { packageName }, signal) {
      if (!/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(packageName))
        throw Error("Invalid npm package name");
      const url = "https://registry.npmjs.org/" + packageName.replace("/", "%2F") + "/latest";
      const response = await fetch(url, { signal, redirect: "error", credentials: "omit" });
      if (!response.ok) throw Error("Registry lookup failed");
      const { name, version, license } = await response.json();
      if (name !== packageName || typeof version !== "string")
        throw Error("Unexpected registry response");
      const text = JSON.stringify({
        name,
        version,
        license: typeof license === "string" ? license : undefined,
        source: url,
      });
      return { content: [{ type: "text", text }], details: {} };
    },
  });
}
