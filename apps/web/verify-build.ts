export {};

const css = [...new Bun.Glob("assets/*.css").scanSync("dist/client")];
if (!css.length) throw new Error("Missing workbench CSS");
for (const asset of css) {
  const content = await Bun.file(`dist/client/${asset}`).text();
  if (
    /ladle|storybook|(?:container(?:-name)?:|@container)\s*(?:workbench|ui-primitives)\b/i.test(
      content,
    )
  ) {
    throw new Error(`Story CSS leaked into ${asset}`);
  }
}
