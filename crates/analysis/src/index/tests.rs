use super::Index;
use crate::search::execute;
use serde_json::{Value, json};
use std::{collections::HashSet, fs, path::PathBuf};

struct Project {
    path: PathBuf,
    index: Index,
    changed: HashSet<String>,
}

impl Project {
    fn new(label: &str) -> Self {
        let path =
            std::env::temp_dir().join(format!("kipivo-index-{}-{label}", std::process::id()));
        fs::create_dir(&path).unwrap();
        Self {
            path: path.canonicalize().unwrap(),
            index: Index::default(),
            changed: HashSet::new(),
        }
    }
    fn write(&self, name: &str, text: impl AsRef<[u8]>) {
        let file = self.path.join(name);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, text).unwrap();
    }
    fn query(&mut self, op: &str, q: Value) -> Value {
        let result = execute(&mut self.index, &self.path, op, &q.to_string(), || {
            assert_eq!(op, "project_context");
            self.changed.clone()
        })
        .unwrap();
        serde_json::from_slice(&result).unwrap()
    }
    fn hits(&mut self, op: &str, q: Value) -> Vec<Value> {
        let page = self.query(op, q);
        assert_eq!(page["limited"], false);
        page["hits"].as_array().unwrap().clone()
    }
}

impl Drop for Project {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

#[test]
fn browsing_is_shallow_and_recent_is_recursive_but_neither_reads_bodies() {
    use crate::catalog::READS;
    let mut p = Project::new("browse");
    p.write(".gitignore", "notes/\n");
    p.write("notes/z.txt", "ignored but visible");
    p.write("notes/.secret", "hidden");
    p.write("target/private", "excluded");
    p.write("notes/key.pem", "sensitive");
    p.write("binary.bin", b"\0binary");
    p.write("linked", "two names");
    fs::hard_link(p.path.join("linked"), p.path.join("alias")).unwrap();
    fs::create_dir(p.path.join("empty")).unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(p.path.join("notes"), p.path.join("symlink")).unwrap();
    let before = READS.get();
    let root = p.query("list_directory", json!({}));
    let names: Vec<_> = root["entries"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["path"].as_str().unwrap())
        .collect();
    assert_eq!(names, ["empty", "notes", "binary.bin"]);
    assert_eq!(root["entries"][0]["directory"], true);
    assert_eq!(
        p.query("list_directory", json!({"path":"empty"}))["entries"],
        json!([])
    );
    assert_eq!(
        p.query("list_directory", json!({"path":"notes"}))["entries"][0]["path"],
        "notes/z.txt"
    );
    let recent = p.query("recent_files", json!({}));
    assert_eq!(recent["entries"].as_array().unwrap().len(), 2);
    assert!(!recent.to_string().contains("ignored but visible"));
    assert_eq!(READS.get(), before);
    for (op, bad) in [
        ("list_directory", json!({"path":"symlink"})),
        ("list_directory", json!({"path":"notes/.."})),
        ("list_directory", json!({"path":"target"})),
        ("list_directory", json!({"offset":25000})),
        ("list_directory", json!({"offset":100})),
        (
            "list_directory",
            json!({"offset":100,"cursor":"not-a-cursor"}),
        ),
        ("list_directory", json!({"cursor":"0".repeat(64)})),
        ("recent_files", json!({"path":"notes"})),
        ("recent_files", json!({"scope":"agent"})),
    ] {
        assert!(
            execute(
                &mut p.index,
                &p.path,
                op,
                &bad.to_string(),
                || unreachable!()
            )
            .is_err()
        );
    }
}

#[test]
fn listing_cursor_checks_the_ordered_prefix_before_advancing() {
    let mut p = Project::new("browse-cursor");
    for n in 0..202 {
        p.write(&format!("f-{n:03}"), "text");
    }
    let op = "list_directory";
    let first = p.query(op, json!({}));
    assert_eq!(first["cursor"].as_str().unwrap().len(), 64);
    let query = json!({"offset":100, "cursor":first["cursor"]});
    // Changes after the consumed prefix need no restart.
    p.write("z-last", "later");
    let second = p.query(op, query.clone());
    assert_eq!(second["entries"][0]["path"], "f-100");
    let last = json!({"offset":200, "cursor":second["cursor"]});
    assert_eq!(p.query(op, last.clone())["entries"][2]["path"], "z-last");
    p.write("a-first", "earlier");
    for q in [query.clone(), last] {
        let updated = p.query(op, q);
        assert_eq!(updated["reset"], true);
        assert_eq!(updated["entries"][0]["path"], "a-first");
        assert_ne!(updated["cursor"], first["cursor"]);
    }
    fs::remove_file(p.path.join("a-first")).unwrap();
    fs::remove_file(p.path.join("f-001")).unwrap();
    let updated = p.query(op, query);
    assert_eq!(updated["reset"], true);
    assert_eq!(updated["entries"][99]["path"], "f-100");
}

#[test]
fn blocked_unicode_variants_never_hide_ordinary_neighbors() {
    let mut p = Project::new("unicode-browse");
    let paths: Value = serde_json::from_str(include_str!(
        "../../../../tests/fixtures/sensitive-paths.json"
    ))
    .unwrap();
    for path in paths["blockedUnicodeExamples"].as_array().unwrap() {
        p.write(path.as_str().unwrap(), "needle");
    }
    p.write("İstanbul.txt", "needle");
    for op in ["list_directory", "recent_files"] {
        let page = p.query(op, json!({}));
        let entries = page["entries"].as_array().unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0]["path"], "İstanbul.txt");
    }
    assert_eq!(
        p.hits(
            "search",
            json!({"query":"needle","mode":"literal","scope":"visible"})
        )
        .len(),
        1
    );
}

#[test]
fn line_anchors_share_logical_lines_but_keep_original_digests_and_byte_columns() {
    let mut p = Project::new("mixed-lines");
    let text = "violet\r\norange\nviolet\n紫violet\r\nviolet\r\nviolet";
    p.write("colors.txt", text);
    let pages = p.query(
        "search_many",
        json!({"queries":[
            {"pattern":"^violet$","regex":true},
            {"pattern":"violet$","regex":true}
        ]}),
    );
    for scope in ["agent", "project", "visible"] {
        let hits = p.hits(
            "search",
            json!({"query":"^violet$","mode":"regex","scope":scope}),
        );
        assert_eq!(
            hits.iter()
                .map(|hit| hit["line"].as_u64().unwrap())
                .collect::<Vec<_>>(),
            [1, 3, 5, 6]
        );
        assert_eq!(pages[0]["page"]["hits"], json!(hits));
        assert!(
            hits.iter()
                .all(|hit| hit["digest"] == crate::catalog::digest(text))
        );
    }
    assert_eq!(pages[1]["page"]["hits"][2]["column"], 3);
    p.write("lone-cr.txt", "violet\r");
    let hits = p.hits(
        "search",
        json!({"query":"^violet$","mode":"regex","scope":"agent"}),
    );
    assert_eq!(hits.len(), 4);
    assert!(hits.iter().all(|hit| hit["path"] == "colors.txt"));
}

#[test]
fn batch_search_scans_once_and_limits_patterns_independently() {
    use crate::catalog::{READS, SCANS};
    let mut p = Project::new("batch-search");
    p.write("a.txt", "alpha\n".repeat(26));
    p.write("z.txt", "中Beta\n");
    p.write(".gitignore", "ignored.txt\n");
    p.write("ignored.txt", "alpha\n");
    p.write(".env", "alpha");
    let request = json!({"queries":[{"pattern":"alpha"},{"pattern":"beta","ignoreCase":true},{"pattern":"^中B.ta","regex":true},{"pattern":"nothing"},{"pattern":"alpha"}]});
    let before = (SCANS.get(), READS.get());
    let pages = p.query("search_many", request);
    assert_eq!((SCANS.get() - before.0, READS.get() - before.1), (1, 2));
    assert_eq!(pages[0]["page"]["hits"].as_array().unwrap().len(), 25);
    assert_eq!(pages[0]["page"]["more"], true);
    assert_eq!(pages[0]["page"], pages[4]["page"]);
    assert_eq!(pages[4]["position"], 5);
    assert_eq!(pages[1]["page"]["hits"][0]["column"], 3);
    assert_eq!(pages[1]["page"]["hits"][0]["path"], "z.txt");
    assert_eq!(pages[2]["page"]["hits"][0]["line"], 1);
    assert_eq!(pages[3]["page"]["hits"], json!([]));
    assert!(!pages.to_string().contains("中Beta"));
    let before = SCANS.get();
    for bad in [
        json!({"queries":[]}),
        json!({"queries":vec![json!({"pattern":"x"});6]}),
        json!({"queries":[{"pattern":"x"},{"pattern":"[","regex":true}]}),
        json!({"queries":[{"pattern":"x","scope":"visible"}]}),
        json!({"queries":[{"pattern":"x","ignoreCase":null}]}),
        json!({"queries":[{"pattern":"x\ny"}]}),
    ] {
        assert!(
            execute(
                &mut p.index,
                &p.path,
                "search_many",
                &bad.to_string(),
                || unreachable!()
            )
            .is_err()
        );
    }
    assert_eq!(SCANS.get(), before);
}

#[test]
fn a_batch_refreshes_once_and_returns_ordered_independent_pages() {
    let mut p = Project::new("batch");
    p.write("invoice.ts", "import {rate} from './rates'\nexport function total(){return rate()}\nfunction receipt(){total()}\n");
    p.write("rates.ts", "export function rate() {return 42}\n");
    p.write("secret.env", "secret");
    p.write("ignored.ts", "function total() {}\n");
    p.write(".gitignore", "ignored.ts\n");
    let items = json!([
        {"op":"find_definition","query":"total"},
        {"op":"find_callers","query":"total"},
        {"op":"find_symbol","query":"TOT"},
        {"op":"find_references","query":"total"},
        {"op":"find_imports","query":"./rates"},
        {"op":"find_definition","query":"missing"},
        {"op":"find_definition","query":"total"}
    ]);
    let request = json!({"queries": items});
    let pages = p.query("batch_lookup", request.clone());
    assert_eq!((p.index.refreshes, p.index.parses), (1, 2));
    assert_eq!(pages.as_array().unwrap().len(), 7);
    assert_eq!(pages, p.query("batch_lookup", request.clone()));
    assert_eq!((p.index.refreshes, p.index.parses), (2, 2));
    for (i, item) in items.as_array().unwrap().iter().enumerate() {
        let single = p.query(item["op"].as_str().unwrap(), json!({"query":item["query"]}));
        assert_eq!(pages[i], json!({"position":i+1, "page":single}));
    }
    assert_eq!(pages[1]["page"]["hits"][0]["caller"], "receipt");
    assert_eq!(pages[5]["page"]["hits"], json!([]));
    p.write("rates.ts", "function tax() {}\n");
    p.query("batch_lookup", request.clone());
    assert_eq!(p.index.parses, 3);
    p.write(".gitignore", "invoice.ts\nignored.ts\n");
    let hidden = p.query("batch_lookup", request);
    assert!(
        hidden
            .as_array()
            .unwrap()
            .iter()
            .all(|p| p["page"]["hits"] == json!([]))
    );
}

#[test]
fn a_bad_item_rejects_the_entire_batch_before_scanning() {
    let mut p = Project::new("batch-invalid");
    p.write("item.ts", "export function valid() {}\n");
    let ok = json!({"op":"find_definition","query":"valid"});
    let rejected = |p: &mut Project, request: Value| {
        assert!(
            execute(
                &mut p.index,
                &p.path,
                "batch_lookup",
                &request.to_string(),
                || panic!("no Git access")
            )
            .is_err()
        );
        assert_eq!((p.index.refreshes, p.index.parses), (0, 0));
    };
    rejected(&mut p, json!({"queries":[]}));
    rejected(&mut p, json!({"queries":vec![&ok;17]}));
    rejected(&mut p, json!({"queries":[ok],"path":"file.ts"}));
    for bad in [
        json!({"op":"exec","query":"valid"}),
        json!({"op":"batch_lookup","query":"valid"}),
        json!({"op":"project_context","query":"valid","budget":512}),
        json!({"op":"files","query":"valid","scope":"visible"}),
        json!({"op":"search","query":"valid"}),
        json!({"op":"find_symbol","query":"valid","path":"item.ts"}),
        json!({"op":"find_callers","query":"valid","scope":"visible"}),
        json!({"op":"find_imports","query":"   "}),
        json!({"op":"find_imports","query":"a\nb"}),
        json!({"op":"find_references","query":"a".repeat(513)}),
        json!({"op":"find_symbol","query":"valid","offset":25000}),
        json!({"op":"find_definition","query":"valid","offset":-1}),
    ] {
        rejected(&mut p, json!({"queries":[ok,bad]}));
    }
}

#[test]
fn batches_bound_total_results_and_continue_per_item() {
    let mut p = Project::new("batch-page");
    p.write("symbols.ts", "export function total() {}\n".repeat(102));
    let mut items = vec![json!({"op":"find_definition","query":"total"}); 16];
    items[1]["offset"] = json!(6);
    items[2]["offset"] = json!(96);
    items[3]["offset"] = json!(102);
    let answer = p.query("batch_lookup", json!({"queries":items}));
    assert_eq!(answer.as_array().unwrap().len(), 16);
    assert_eq!(p.index.refreshes, 1);
    for (i, item) in answer.as_array().unwrap().iter().enumerate() {
        let hits = item["page"]["hits"].as_array().unwrap();
        assert_eq!(hits.len(), if i == 3 { 0 } else { 6 });
        assert_eq!(item["page"]["more"], i != 2 && i != 3);
        assert_eq!(item["page"]["limited"], false);
    }
    assert_eq!(answer[0]["page"]["hits"][5]["line"], 6);
    assert_eq!(answer[1]["page"]["hits"][0]["line"], 7);
    assert_eq!(answer[2]["page"]["hits"][5]["line"], 102);
}

#[test]
fn focused_queries_can_reclaim_capacity_from_the_project_cache() {
    let mut p = Project::new("pressure");
    p.write("a.ts", "function first() {}");
    p.write("b.ts", "function second() {}");
    p.index.refresh(&p.path, "");
    let needed = super::MAX_FACTS - p.index.files["a.ts"].cost();
    assert!(!p.index.make_room(needed, false));
    assert_eq!(p.index.files.len(), 2);
    assert!(p.index.make_room(needed, true));
    assert_eq!(p.index.count, p.index.files["a.ts"].cost());
    assert_eq!(p.index.files.len(), 1);
    let hits = p.hits("find_definition", json!({"query":"second","path":"b.ts"}));
    assert_eq!(hits[0]["path"], "b.ts");
    assert_eq!(p.index.parses, 3);
}

#[test]
fn refresh_updates_only_changed_files_and_rechecks_ignore_rules() {
    let mut p = Project::new("lifecycle");
    for n in 0..81 {
        p.write(
            &format!("a/{n}.ts"),
            format!("export function demo{n}() {{}}"),
        );
    }
    p.write("z.ts", "export function total() {}");
    let result = p.hits("find_symbol", json!({"query":"TOTAL"}));
    assert_eq!(result[0]["path"], "z.ts");
    assert_eq!(p.index.parses, 82);
    assert_eq!(p.hits("find_definition", json!({"query":"total"})), result);
    assert_eq!(p.index.parses, 82);
    let old = fs::metadata(p.path.join("z.ts"))
        .unwrap()
        .modified()
        .unwrap();
    p.write("z.ts", "export function newer() {}");
    fs::File::options()
        .write(true)
        .open(p.path.join("z.ts"))
        .unwrap()
        .set_modified(old)
        .unwrap();
    assert!(
        p.hits("find_definition", json!({"query":"total"}))
            .is_empty()
    );
    assert_eq!(
        p.hits("find_definition", json!({"query":"newer"}))[0]["path"],
        "z.ts"
    );
    assert_eq!(p.index.parses, 83);
    fs::rename(p.path.join("z.ts"), p.path.join("other.ts")).unwrap();
    assert_eq!(
        p.hits("find_symbol", json!({"query":"newer"}))[0]["path"],
        "other.ts"
    );
    p.write(".gitignore", "other.ts\n");
    assert!(p.hits("find_symbol", json!({"query":"newer"})).is_empty());
    assert!(!p.index.files.contains_key("other.ts"));
    p.write(".gitignore", "");
    assert_eq!(p.hits("find_symbol", json!({"query":"newer"})).len(), 1);
    fs::remove_file(p.path.join("other.ts")).unwrap();
    assert!(p.hits("find_symbol", json!({"query":"newer"})).is_empty());
    assert_eq!(p.index.files.len(), 81);
}

#[test]
fn code_queries_distinguish_definitions_calls_imports_and_text() {
    let mut p = Project::new("languages");
    let examples = [
        (
            "caller.ts",
            "import {save} from './lib.js';\nexport function launch() { return store.save(item); }\n// save()\nconst text = 'save()';",
            "launch",
            "./lib.js",
        ),
        (
            "app.py",
            "from util import save\ndef start():\n    store.save(2)\n# save()",
            "start",
            "util",
        ),
        (
            "src/lib.rs",
            "use crate::tools::save;\nfn execute() { ctx.save(123); }",
            "execute",
            "crate::tools::save",
        ),
        (
            "main.go",
            "package main\nimport \"util\"\nfunc Run() { svc.save(1) }",
            "Run",
            "util",
        ),
        (
            "page.jsx",
            "const svc = require('./lib');\nconst run = () => svc.save();",
            "run",
            "./lib",
        ),
        (
            "page.tsx",
            "import {save} from './lib';\nfunction Button(){ save(); return <div/>; }",
            "Button",
            "./lib",
        ),
    ];
    for (name, text, ..) in examples {
        p.write(name, text);
    }
    p.write(
        "lib.ts",
        "export function save(value: number) {return value;}\nexport const ref = save;",
    );
    let defs = p.hits("find_definition", json!({"query":"save"}));
    assert_eq!(defs.len(), 1);
    assert_eq!(defs[0]["path"], "lib.ts");
    let calls = p.hits("find_callers", json!({"query":"save"}));
    assert_eq!(calls.len(), examples.len());
    for (name, _, caller, module) in examples {
        assert!(
            calls
                .iter()
                .any(|c| c["path"] == name && c["caller"] == caller)
        );
        assert_eq!(
            p.hits("find_imports", json!({"path":name}))[0]["name"],
            module
        );
    }
    assert!(p.hits("find_callers", json!({"query":"item"})).is_empty());
    let refs = p.hits("find_references", json!({"query":"save","path":"lib.ts"}));
    assert_eq!(refs.len(), 1);
    assert_eq!(refs[0]["line"], 2);
    assert_eq!(
        p.hits(
            "find_references",
            json!({"query":"save","path":"caller.ts"})
        )
        .len(),
        2
    );
    assert!(
        p.hits("find_definition", json!({"query":"SAVE"}))
            .is_empty()
    );
}

#[test]
fn search_scope_and_limits_are_independent_of_private_paths() {
    let mut p = Project::new("search");
    p.write(".gitignore", "ignored.ts\n");
    p.write("ignored.ts", "function Sample(){}\n");
    p.write(
        "sub/sample.ts",
        "export function Sample(){}\r\nSAMPLE [a+b] ΤΕΛΟΣ\r\n",
    );
    p.write("sub/long.txt", "label,".repeat(18000));
    for name in [
        ".env",
        "private.pem",
        "node_modules/dist.ts",
        "vendor/x.ts",
        ".dot/x.ts",
        ".git/info/secret.ts",
        "nested/.ssh/key.ts",
    ] {
        p.write(name, "function Sample(){}");
    }
    p.write("binary.ts", b"Sample\0binary");
    p.write("bad.ts", b"Sample\xff");
    p.write("too-big.ts", "Sample".repeat(180_000));
    p.write("original.ts", "function Sample() {}");
    fs::hard_link(p.path.join("original.ts"), p.path.join("alias.ts")).unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(p.path.join("sub/sample.ts"), p.path.join("link.ts")).unwrap();
    let mut query = json!({"query":"Sample","mode":"literal","scope":"project"});
    assert_eq!(p.hits("search", query.clone()).len(), 1);
    query["scope"] = json!("visible");
    assert_eq!(p.hits("search", query).len(), 2);
    assert_eq!(
        p.hits(
            "search",
            json!({"query":"[a+b] τελος","mode":"literal-i","scope":"visible"})
        )
        .len(),
        1
    );
    assert_eq!(
        p.hits(
            "search",
            json!({"query":"^sample\\s","mode":"regex-i","scope":"agent"})
        )[0]["line"],
        2
    );
    assert_eq!(
        p.hits(
            "search",
            json!({"query":"label","mode":"literal","scope":"visible"})
        )
        .len(),
        1
    );
    assert_eq!(p.hits("find_symbol", json!({"query":"sample"})).len(), 1);
    assert_eq!(
        p.hits("files", json!({"query":"SAMPLE","scope":"visible"}))[0]["path"],
        "sub/sample.ts"
    );
    p.write("lines.txt", "hit\n".repeat(104));
    let mut q = json!({"query":"hit","mode":"literal","scope":"project"});
    let first = p.query("search", q.clone());
    assert_eq!(first["hits"].as_array().unwrap().len(), 100);
    assert_eq!(first["more"], true);
    q["offset"] = json!(100);
    let second = p.query("search", q);
    assert_eq!(second["hits"][0]["line"], 101);
    assert_eq!(second["more"], false);
    for (op, bad) in [
        ("files", json!({"scope":"private"})),
        (
            "search",
            json!({"query":"[","mode":"regex","scope":"agent"}),
        ),
        (
            "search",
            json!({"query":"a\nb","mode":"literal","scope":"agent"}),
        ),
        ("find_symbol", json!({"query":"a","path":"../x"})),
        ("find_callers", json!({"query":"a","root":"other"})),
        ("project_context", json!({"query":"a","budget":999999})),
        ("exec", json!({"query":"a"})),
    ] {
        assert!(
            execute(&mut p.index, &p.path, op, &bad.to_string(), || {
                panic!("invalid input must not request changed paths")
            })
            .is_err()
        );
    }
}

#[test]
fn grouped_imports_and_names_keep_their_own_locations() {
    let mut p = Project::new("groups");
    p.write(
        "mod.rs",
        "use crate::io::{self, read as load, sub::{Reader,Writer}};\nuse std::fmt::*;",
    );
    p.write(
        "cli.py",
        "import asyncio, os.path as path\nfrom app.config import settings\n",
    );
    p.write(
        "svc.go",
        "package app\nvar first,second int\ntype Row struct { Cost,Fee int }\n",
    );
    p.write("calls.ts", "function a(){work()} function b(){work()}\n");
    for (name, expected) in [
        (
            "mod.rs",
            vec![
                "crate::io",
                "crate::io::read",
                "crate::io::sub::Reader",
                "crate::io::sub::Writer",
                "std::fmt",
            ],
        ),
        ("cli.py", vec!["asyncio", "os.path", "app.config"]),
    ] {
        let hits = p.hits("find_imports", json!({"path":name}));
        assert_eq!(
            hits.iter()
                .map(|h| h["name"].as_str().unwrap())
                .collect::<Vec<_>>(),
            expected
        );
    }
    assert_eq!(
        p.index.parses, 2,
        "a path filter should not parse unrelated files"
    );
    for name in ["first", "second", "Cost", "Fee"] {
        assert_eq!(p.hits("find_definition", json!({"query":name})).len(), 1);
    }
    let calls = p.hits("find_callers", json!({"query":"work"}));
    assert_eq!(calls.len(), 2);
    assert_eq!(calls[0]["caller"], "a");
    assert_eq!(calls[1]["caller"], "b");
}

#[test]
fn parallel_reads_preserve_order_and_finish_on_a_short_page() {
    let mut p = Project::new("ordered");
    for n in 0..130 {
        p.write(&format!("file{n:03}.ts"), "function marker(){}\n");
    }
    p.write("ΤΕΛΟΣ.ts", "export const end=true;");
    let args = json!({"query":"marker","mode":"literal","scope":"agent"});
    let page = p.query("search", args.clone());
    assert_eq!(page["hits"][99]["path"], "file099.ts");
    assert_eq!(page["more"], true);
    assert_eq!(p.query("search", args), page);
    assert_eq!(
        p.hits("files", json!({"query":"τελος","scope":"project"}))[0]["path"],
        "ΤΕΛΟΣ.ts"
    );
    p.write("all.txt", "hit\n".repeat(25003));
    let page = p.query(
        "search",
        json!({"query":"hit","mode":"literal","scope":"agent","offset":24999}),
    );
    assert_eq!(page["hits"].as_array().unwrap().len(), 1);
    assert_eq!(page["more"], false);
    assert_eq!(page["limited"], true);
}

#[test]
fn context_prioritizes_the_question_and_includes_neighbors_within_budget() {
    let mut p = Project::new("context");
    p.write(
        "call.ts",
        "import {save} from './store.js';\nexport function submit() {save(1);}",
    );
    p.write("store.ts", "export function save(v:number) {return v;}");
    p.write("changed.ts", "export const modified = true;");
    p.write(".gitignore", "private.ts");
    p.write("private.ts", "export function submit() {}");
    let q = json!({"query":"submit","path":"call.ts","budget":1024});
    p.changed
        .extend(["changed.ts".to_owned(), "private.ts".to_owned()]);
    let plan = p.hits("project_context", q.clone());
    assert_eq!(plan.len(), 3);
    assert_eq!(plan[0]["path"], "call.ts");
    assert_eq!(plan[1]["path"], "store.ts");
    assert_eq!(plan[1]["kind"], "dependency");
    assert_eq!(plan[2]["kind"], "changed");
    assert_eq!(plan[2]["path"], "changed.ts");
    p.changed.clear();
    assert_eq!(p.hits("project_context", q).len(), 2);
    p.write(
        "unbounded.ts",
        format!("function submit() {{ {} }}", "x".repeat(500)),
    );
    let limited = p.query("project_context", json!({"terms":["submit"],"budget":512}));
    assert_eq!(limited["limited"], true);
    assert!(
        limited["hits"]
            .as_array()
            .unwrap()
            .iter()
            .all(|h| h["path"] != "unbounded.ts")
    );
}
