//! Generate TypeScript from the registered commands and check the shared wire examples.
use serde::Serialize;
use serde_json::Value;
use specta_typescript::Typescript;
use std::{collections::BTreeSet, fs, io, path::Path};
use tauri::test::MockRuntime;
use tauri_specta::BuilderConfiguration;

pub fn contract() -> Value {
    serde_json::from_str(include_str!("../../contracts/ipc.json")).unwrap()
}

// Generate both the examples and an irrefutable pattern from the same list.
// Adding a Rust variant without an example must fail to compile, even if no
// existing test exercises the code path that emits it.
macro_rules! samples {
    ($kind:ident { $($variant:ident $({ $($fields:tt)* })?),+ $(,)? }) => {{
        let examples = [$($kind::$variant $({ $($fields)* })?),+];
        let ($($kind::$variant { .. })|+) = &examples[0];
        examples
    }};
}
pub(crate) use samples;

pub fn tagged(tag: &str, samples: impl IntoIterator<Item = impl Serialize>) -> Value {
    let mut entries = serde_json::Map::new();
    for sample in samples {
        let value = serde_json::to_value(sample).unwrap();
        let name = value[tag].as_str().unwrap().to_owned();
        assert!(entries.insert(name, value).is_none(), "duplicate IPC tag");
    }
    Value::Object(entries)
}

// Compare the actual wire names, including Tauri's argument renames and injected parameters.
struct CheckExamples;

impl tauri_specta::LanguageExt for CheckExamples {
    type Error = io::Error;

    fn export(self, config: &BuilderConfiguration, _: &Path) -> io::Result<()> {
        let fixture = contract();
        let examples = fixture["commands"].as_object().unwrap();
        assert_eq!(config.commands.len(), examples.len());
        for command in &config.commands {
            let name = command.name.as_ref();
            let args = examples
                .get(name)
                .and_then(|example| example["args"].as_object())
                .unwrap_or_else(|| panic!("missing IPC example for {name}"));
            let expected: BTreeSet<_> = args.keys().map(String::as_str).collect();
            let actual: BTreeSet<_> = command.args.iter().map(|arg| arg.name.as_ref()).collect();
            assert_eq!(actual, expected, "argument names for {name}");
        }
        Ok(())
    }
}

#[test]
fn every_registered_command_has_a_wire_example() {
    crate::commands::<MockRuntime>()
        .export(CheckExamples, ".")
        .unwrap();
}

fn bindings() -> Vec<(String, String)> {
    let exporter =
        Typescript::default().header("// Regenerate with `pnpm --filter desktop generate`.");
    let dir = tempfile::tempdir().unwrap();
    let mut generated = vec![];
    for (name, commands) in crate::binding_groups::<MockRuntime>() {
        let file = dir.path().join(format!("{name}.bindings.gen.ts"));
        commands.export(exporter.clone(), &file).unwrap();
        generated.push((
            format!("apps/desktop/src/lib/{name}.bindings.gen.ts"),
            fs::read_to_string(file).unwrap(),
        ));
    }

    // The shared reducer needs the channel payload without importing the desktop app or Tauri.
    let types = specta::Types::default().register::<kipivo_agent::Event>();
    let event = exporter.export(&types, specta_serde::Format).unwrap();
    generated.push(("packages/client/src/agent-event.gen.ts".into(), event));
    generated
}

const ROOT: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../..");

#[test]
fn typescript_bindings_are_current() {
    for (path, generated) in bindings() {
        assert!(
            fs::read_to_string(Path::new(ROOT).join(&path))
                .is_ok_and(|file| file.replace("\r\n", "\n") == generated),
            "{path} is missing or stale. Run `pnpm --filter desktop generate`."
        );
    }
}

#[test]
#[ignore = "writes the checked-in TypeScript bindings"]
fn generate_typescript_bindings() {
    for (path, generated) in bindings() {
        fs::write(Path::new(ROOT).join(path), generated).unwrap();
    }
}
