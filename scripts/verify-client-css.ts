import { join } from "node:path";

export async function verifyClientCss(directory: string) {
  const css = [...new Bun.Glob("assets/*.css").scanSync(directory)];
  if (!css.length) throw new Error(`Missing client CSS in ${directory}`);
  for (const asset of css) {
    const content = await Bun.file(join(directory, asset)).text();
    if (
      /ladle|storybook|(?:container(?:-name)?:|@container)\s*(?:workbench|ui-primitives)\b/i.test(
        content,
      )
    ) {
      throw new Error(`Story CSS leaked into ${asset}`);
    }
  }
}
