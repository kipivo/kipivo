const languages = {
  js: /\b(?:async|await|break|case|catch|class|const|continue|default|delete|else|export|extends|false|finally|for|from|function|if|import|in|instanceof|interface|let|new|null|of|return|satisfies|static|super|switch|this|throw|true|try|type|typeof|undefined|var|void|while|yield)\b/g,
  rs: /\b(?:as|async|await|break|const|continue|crate|dyn|else|enum|extern|false|fn|for|if|impl|in|let|loop|match|mod|move|mut|pub|ref|return|self|static|struct|super|trait|true|type|unsafe|use|where|while)\b/g,
  py: /\b(?:and|as|assert|async|await|break|case|class|continue|def|del|elif|else|except|False|finally|for|from|global|if|import|in|is|lambda|match|None|nonlocal|not|or|pass|raise|return|True|try|while|with|yield)\b/g,
  json: /\b(?:false|null|true)\b/g,
  sh: /\b(?:case|do|done|elif|else|esac|export|fi|for|function|if|in|local|then|until|while)\b/g,
};
const extensions: Readonly<Record<string, keyof typeof languages>> = {
  cjs: "js",
  js: "js",
  jsx: "js",
  mjs: "js",
  ts: "js",
  tsx: "js",
  mts: "js",
  cts: "js",
  rs: "rs",
  py: "py",
  json: "json",
  jsonc: "json",
  sh: "sh",
  bash: "sh",
  zsh: "sh",
};

type Token = { text: string; kind?: "comment" | "string" | "number" | "keyword" };

/** A bounded, line-local lexer. Diff context can begin in the middle of a source file. */
export function createDiffHighlighter(path: string) {
  const extension = path.split(".").at(-1)?.toLowerCase() ?? "";
  const language = Object.hasOwn(extensions, extension) ? extensions[extension] : undefined;
  if (!language) return undefined;
  const comment = language === "py" || language === "sh" ? "#.*" : "//.*|/\\*.*?(?:\\*/|$)";
  const strings =
    "\"(?:[^\"\\\\]|\\\\.)*(?:\"|$)|'(?:[^'\\\\]|\\\\.)*'|`(?:[^`\\\\]|\\\\.)*(?:`|$)";
  const numbers = "\\b(?:0[xX][0-9a-fA-F_]+|\\d[\\d_]*(?:\\.\\d[\\d_]*)?)\\b";
  const tokens = new RegExp(
    `(${comment})|(${strings})|(${numbers})|${languages[language].source}`,
    "g",
  );
  return (line: string): Token[] => {
    if (line.length > 500) return [{ text: line }];
    const result: Token[] = [];
    let offset = 0;
    for (const match of line.matchAll(tokens)) {
      if (match.index > offset) result.push({ text: line.slice(offset, match.index) });
      result.push({
        text: match[0],
        kind: match[1] ? "comment" : match[2] ? "string" : match[3] ? "number" : "keyword",
      });
      offset = match.index + match[0].length;
    }
    if (offset < line.length) result.push({ text: line.slice(offset) });
    return result;
  };
}
