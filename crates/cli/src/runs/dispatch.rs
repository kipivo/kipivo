use anyhow::{Context, Result, ensure};
use clap::{Args, ValueEnum};
use kipivo_runner::{
    Home,
    wire::{valid_id, valid_runner_labels},
};
use serde_json::{Value, json};

use super::{present, watch};
use crate::{
    bots,
    output::field,
    workspaces::{Control, linked_project},
};

#[derive(Args)]
pub struct RunArgs {
    prompt: String,
    #[arg(long)]
    project: Option<String>,
    #[arg(long)]
    bot: Option<String>,
    #[arg(long)]
    executor: Option<String>,
    #[arg(long)]
    model: Option<String>,
    #[arg(long)]
    flow: Option<Flow>,
    #[arg(long = "label")]
    labels: Vec<String>,
    #[arg(long)]
    watch: bool,
}

#[derive(Clone, Copy, ValueEnum)]
#[value(rename_all = "snake_case")]
enum Flow {
    Run,
    AnalyzeThenDo,
    WaitForGo,
}

impl RunArgs {
    pub async fn run(self, control: &Control, home: &Home) -> Result<()> {
        let prompt = self.prompt.trim();
        ensure!(
            !prompt.is_empty() && prompt.encode_utf16().count() <= 32_000 && !prompt.contains('\0'),
            "prompt must contain 1 to 32000 UTF-16 code units"
        );
        ensure!(valid_runner_labels(&self.labels), "invalid runner labels");
        let automatic_project = self.project.is_none();
        let mut project = match self.project {
            Some(id) => {
                ensure!(valid_id(&id), "invalid project ID");
                Some(id)
            }
            None => linked_project(home).await?,
        };
        if automatic_project
            && self.bot.is_some()
            && let (Some(workspace), Some(project_id)) = (&control.workspace, &project)
            && control
                .project_workspace(home, project_id)
                .await
                .as_ref()
                .ok()
                != Some(workspace)
        {
            project = None;
        }
        let workspace = control.workspace(home, project.as_deref()).await?;
        let mut options = json!({});
        if let Some(model) = self.model {
            options["model"] = json!(model);
        }
        if let Some(flow) = self.flow {
            options["flowMode"] =
                json!(flow.to_possible_value().context("invalid flow")?.get_name());
        }
        if !self.labels.is_empty() {
            options["requiredLabels"] = json!(self.labels);
        }
        if let Some(bot) = self.bot {
            if let Some(project) = project {
                options["projectId"] = json!(project);
            }
            if let Some(executor) = self.executor {
                options["executor"] = json!(executor);
            }
            options["dispatch"] = json!(true);
            return bots::send(control, &workspace, &bot, prompt, self.watch, options).await;
        }
        let project = project.context("pass --project or run from a linked Git repository")?;
        let executor = match self.executor {
            Some(executor) => executor,
            None => {
                let flow = options["flowMode"].as_str().unwrap_or("run");
                choose_executor(control, home, &workspace, &project, &self.labels, flow).await?
            }
        };
        options["workspaceId"] = json!(workspace);
        options["projectId"] = json!(project);
        options["executor"] = json!(executor);
        options["prompt"] = json!(prompt);
        let title: String = prompt
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .chars()
            .scan(200, |remaining, ch| {
                *remaining = usize::checked_sub(*remaining, ch.len_utf16())?;
                Some(ch)
            })
            .collect();
        options["title"] = json!(title.trim());
        let run = control.rpc.call("runs/dispatch", options).await?;
        if self.watch {
            watch(&control.rpc, field(&run, "id"), control.output).await
        } else {
            present(control.output, &run)
        }
    }
}

async fn choose_executor(
    control: &Control,
    home: &Home,
    workspace: &str,
    project: &str,
    labels: &[String],
    flow: &str,
) -> Result<String> {
    let rpc = &control.rpc;
    let (bindings, runners, project) = tokio::try_join!(
        rpc.list("binding/list", json!({"projectId": project})),
        rpc.list("runners/list", json!({"workspaceId": workspace})),
        rpc.call("projects/get", json!({"projectId": project})),
    )?;
    let local_id = home
        .credentials_and_runner()
        .ok()
        .flatten()
        .filter(|(credentials, _)| {
            kipivo_runner::api_url(&credentials.api_url).ok().as_ref() == Some(&rpc.origin)
        })
        .and_then(|(_, id)| id);
    let mut candidates = runners
        .iter()
        .filter(|runner| {
            runner["kind"] == "local"
                && bindings
                    .iter()
                    .any(|binding| binding["runnerId"] == runner["id"])
                && labels
                    .iter()
                    .all(|label| has_label(&runner["labels"], label))
                && project["requiredLabels"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .all(|label| {
                        label
                            .as_str()
                            .is_some_and(|label| has_label(&runner["labels"], label))
                    })
        })
        .collect::<Vec<_>>();
    candidates.sort_by_key(|runner| {
        (
            runner["online"] != true,
            runner["id"].as_str() != local_id.as_deref(),
        )
    });
    candidates.into_iter().find_map(|runner| {
        let caps = &runner["capabilities"];
        if flow != "run" && (runner["online"] != true || caps["interactive_prompts"] != true) {
            return None;
        }
        caps["executors"].as_array()?.iter().filter_map(Value::as_str).find(|executor| {
            flow == "run" || has_label(&caps["executor_features"][executor]["flow_modes"], flow)
        })
    }).map(str::to_owned)
      .context("no known executor for this project, labels and flow; pass --executor or start a matching runner")
}

fn has_label(labels: &Value, name: &str) -> bool {
    labels
        .as_array()
        .is_some_and(|labels| labels.iter().any(|label| label == name))
}
