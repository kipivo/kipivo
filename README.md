# kipivo

kipivo is a Node.js project in its initial setup. It supports Bun and pnpm for dependency management.

## Install dependencies

Once `package.json` is in place, choose one package manager to install dependencies.

**Bun**

```sh
bun install
```

**pnpm**

```sh
pnpm install
```

Commit the lockfile for the package manager you choose (`bun.lock` for Bun or `pnpm-lock.yaml` for pnpm) to make installs reproducible.

## Agent Skills

The bundled `find-skills` skill is available after cloning this repository. [Find Skills on skills.sh](https://www.skills.sh/vercel-labs/skills/find-skills)

Codex and Antigravity CLI (`agy`) load it from `.agents/skills/find-skills/`. Claude Code follows the relative symlink at `.claude/skills/find-skills` to the same directory. [Claude Code skills](https://code.claude.com/docs/en/skills#where-skills-live), [Antigravity skills](https://antigravity.google/docs/skills)

To restore the skills pinned in `skills-lock.json`, run the following from the repository root. [skills.sh CLI reference](https://www.skills.sh/docs/cli)

```sh
npx skills install --agent codex claude-code antigravity-cli --frozen-lockfile
```

To add a skill, use the repository and skill name listed on [skills.sh](https://skills.sh/).

```sh
npx skills add OWNER/REPO --skill SKILL_NAME --agent codex claude-code antigravity-cli
```

Commit `skills-lock.json` when the skill selection changes. When updating `find-skills`, commit its changes under `.agents/skills/find-skills/` along with the lockfile.

## License

See [LICENSE](LICENSE) for this project.

<details>
<summary>MIT license for the bundled find-skills skill</summary>

```text
MIT License

Copyright (c) 2026 Vercel, Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

</details>
