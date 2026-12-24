import { Extension } from "@codemirror/state";
import { SyntaxId } from "../types/editor";

export interface SyntaxOption {
  id: SyntaxId;
  label: string;
  extensions: string[];
}

export const SYNTAX_OPTIONS: SyntaxOption[] = [
  { id: "plain", label: "纯文本", extensions: ["txt", "text", "log", "out", "csv"] },
  { id: "markdown", label: "Markdown", extensions: ["md", "markdown", "mdx"] },
  { id: "json", label: "JSON", extensions: ["json", "jsonc", "jsonl"] },
  { id: "yaml", label: "YAML", extensions: ["yml", "yaml"] },
  { id: "ini", label: "INI / 配置", extensions: ["ini", "conf", "cfg", "properties", "env"] },
  { id: "toml", label: "TOML", extensions: ["toml"] },
  { id: "shell", label: "Shell", extensions: ["sh", "bash", "zsh", "fish", "ps1"] },
  { id: "batch", label: "Batch", extensions: ["bat", "cmd"] },
  { id: "xml", label: "XML", extensions: ["xml", "svg", "plist", "xaml", "csproj"] },
  { id: "html", label: "HTML", extensions: ["html", "htm"] },
  { id: "javascript", label: "JavaScript", extensions: ["js", "jsx", "mjs", "cjs"] },
  { id: "typescript", label: "TypeScript", extensions: ["ts", "tsx", "mts"] },
  { id: "css", label: "CSS", extensions: ["css", "scss", "less"] },
  { id: "python", label: "Python", extensions: ["py", "pyw"] },
  { id: "rust", label: "Rust", extensions: ["rs"] },
  { id: "cpp", label: "C / C++", extensions: ["c", "h", "cpp", "cc", "cxx", "hpp", "cs"] },
  { id: "java", label: "Java / Kotlin", extensions: ["java", "kt", "scala"] },
  { id: "go", label: "Go", extensions: ["go"] },
  { id: "ruby", label: "Ruby", extensions: ["rb"] },
  { id: "lua", label: "Lua", extensions: ["lua"] },
  { id: "dockerfile", label: "Dockerfile", extensions: ["dockerfile"] },
  { id: "diff", label: "Diff / Patch", extensions: ["diff", "patch"] },
  { id: "sql", label: "SQL", extensions: ["sql"] },
];

export function detectSyntaxFromFilename(fileName: string): SyntaxId {
  const lower = fileName.toLowerCase();
  if (lower === "dockerfile" || lower.startsWith("dockerfile.")) {
    return "dockerfile";
  }
  if (lower === "makefile" || lower.startsWith(".env")) {
    return "ini";
  }
  const dotIdx = lower.lastIndexOf(".");
  if (dotIdx === -1) return "plain";
  const ext = lower.slice(dotIdx + 1);
  for (const option of SYNTAX_OPTIONS) {
    if (option.extensions.includes(ext)) {
      return option.id;
    }
  }
  return "plain";
}

export function getSyntaxLabel(id: SyntaxId): string {
  return SYNTAX_OPTIONS.find((s) => s.id === id)?.label ?? "纯文本";
}

const extensionCache = new Map<SyntaxId, Extension>();
const inFlightLoads = new Map<SyntaxId, Promise<Extension>>();

export function getCachedLanguageExtension(syntax: SyntaxId): Extension {
  if (syntax === "plain") return [];
  return extensionCache.get(syntax) ?? [];
}

/**
 * Dynamically loads CodeMirror 6 language grammars on demand for fast cold startup.
 * Deduplicates concurrent requests per syntax while allowing retry if loading fails.
 */
export async function loadLanguageExtension(syntax: SyntaxId): Promise<Extension> {
  if (syntax === "plain") return [];
  const cached = extensionCache.get(syntax);
  if (cached) return cached;

  const existing = inFlightLoads.get(syntax);
  if (existing) return existing;

  const loader = (async (): Promise<Extension> => {
    let ext: Extension = [];
    switch (syntax) {
      case "markdown": {
        const mod = await import("@codemirror/lang-markdown");
        ext = mod.markdown();
        break;
      }
      case "json": {
        const mod = await import("@codemirror/lang-json");
        ext = mod.json();
        break;
      }
      case "yaml": {
        const mod = await import("@codemirror/lang-yaml");
        ext = mod.yaml();
        break;
      }
      case "ini": {
        const [{ StreamLanguage }, { properties }] = await Promise.all([
          import("@codemirror/language"),
          import("@codemirror/legacy-modes/mode/properties"),
        ]);
        ext = StreamLanguage.define(properties);
        break;
      }
      case "toml": {
        const [{ StreamLanguage }, { toml }] = await Promise.all([
          import("@codemirror/language"),
          import("@codemirror/legacy-modes/mode/toml"),
        ]);
        ext = StreamLanguage.define(toml);
        break;
      }
      case "shell":
      case "batch": {
        const [{ StreamLanguage }, { shell }] = await Promise.all([
          import("@codemirror/language"),
          import("@codemirror/legacy-modes/mode/shell"),
        ]);
        ext = StreamLanguage.define(shell);
        break;
      }
      case "xml": {
        const mod = await import("@codemirror/lang-xml");
        ext = mod.xml();
        break;
      }
      case "html": {
        const mod = await import("@codemirror/lang-html");
        ext = mod.html();
        break;
      }
      case "javascript": {
        const mod = await import("@codemirror/lang-javascript");
        ext = mod.javascript({ jsx: true });
        break;
      }
      case "typescript": {
        const mod = await import("@codemirror/lang-javascript");
        ext = mod.javascript({ jsx: true, typescript: true });
        break;
      }
      case "css": {
        const mod = await import("@codemirror/lang-css");
        ext = mod.css();
        break;
      }
      case "python": {
        const mod = await import("@codemirror/lang-python");
        ext = mod.python();
        break;
      }
      case "rust": {
        const mod = await import("@codemirror/lang-rust");
        ext = mod.rust();
        break;
      }
      case "cpp": {
        const [{ StreamLanguage }, { cpp }] = await Promise.all([
          import("@codemirror/language"),
          import("@codemirror/legacy-modes/mode/clike"),
        ]);
        ext = StreamLanguage.define(cpp);
        break;
      }
      case "java": {
        const [{ StreamLanguage }, { java }] = await Promise.all([
          import("@codemirror/language"),
          import("@codemirror/legacy-modes/mode/clike"),
        ]);
        ext = StreamLanguage.define(java);
        break;
      }
      case "go": {
        const [{ StreamLanguage }, { go }] = await Promise.all([
          import("@codemirror/language"),
          import("@codemirror/legacy-modes/mode/go"),
        ]);
        ext = StreamLanguage.define(go);
        break;
      }
      case "ruby": {
        const [{ StreamLanguage }, { ruby }] = await Promise.all([
          import("@codemirror/language"),
          import("@codemirror/legacy-modes/mode/ruby"),
        ]);
        ext = StreamLanguage.define(ruby);
        break;
      }
      case "lua": {
        const [{ StreamLanguage }, { lua }] = await Promise.all([
          import("@codemirror/language"),
          import("@codemirror/legacy-modes/mode/lua"),
        ]);
        ext = StreamLanguage.define(lua);
        break;
      }
      case "dockerfile": {
        const [{ StreamLanguage }, { dockerFile }] = await Promise.all([
          import("@codemirror/language"),
          import("@codemirror/legacy-modes/mode/dockerfile"),
        ]);
        ext = StreamLanguage.define(dockerFile);
        break;
      }
      case "diff": {
        const [{ StreamLanguage }, { diff }] = await Promise.all([
          import("@codemirror/language"),
          import("@codemirror/legacy-modes/mode/diff"),
        ]);
        ext = StreamLanguage.define(diff);
        break;
      }
      case "sql": {
        const [{ StreamLanguage }, { standardSQL }] = await Promise.all([
          import("@codemirror/language"),
          import("@codemirror/legacy-modes/mode/sql"),
        ]);
        ext = StreamLanguage.define(standardSQL);
        break;
      }
      default:
        ext = [];
    }

    extensionCache.set(syntax, ext);
    return ext;
  })().finally(() => {
    inFlightLoads.delete(syntax);
  });

  inFlightLoads.set(syntax, loader);
  return loader;
}
