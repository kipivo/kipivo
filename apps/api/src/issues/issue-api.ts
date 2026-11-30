import { integrationFetch, type IntegrationTransport } from "../integrations/network";
import { trackerEndpoint, type IssueProvider, type IssueSettings } from "./events";

type ExternalIssue = { provider: IssueProvider; externalId: string; externalStatus: string };
const adf = (text: string) => ({
  type: "doc",
  version: 1,
  content: text.split("\n").map((line) => ({
    type: "paragraph",
    content: line ? [{ type: "text", text: line }] : [],
  })),
});

export async function writeIssue(
  issue: ExternalIssue,
  settings: IssueSettings,
  apiKey: string,
  operation: { comment: string } | { transition: string },
  transport?: IntegrationTransport,
) {
  const endpoint = trackerEndpoint(issue.provider, settings);
  if (!endpoint) throw new Error("Issue endpoint not configured");
  const github = issue.provider === "github";
  const jira = issue.provider === "jira";
  const path = github
    ? `/repos/${settings.target}/issues/${issue.externalId}`
    : jira
      ? `/rest/api/3/issue/${issue.externalId}`
      : "/graphql";
  const request = integrationFetch(endpoint, AbortSignal.timeout(12_000), false, {
    ...transport,
    methods: github ? ["GET", "POST", "PATCH"] : ["GET", "POST"],
  });
  async function call(suffix: string, method: string, data?: object) {
    const response = await request(new URL(path + suffix, endpoint!), {
      method,
      headers: {
        accept: "application/json",
        authorization: jira ? `Basic ${apiKey}` : github ? `Bearer ${apiKey}` : apiKey,
        "content-type": "application/json",
      },
      ...(data && { body: JSON.stringify(data) }),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error("Issue request failed");
    }
    return response;
  }

  async function graphql(query: string, variables: object) {
    const result = await (await call("", "POST", { query, variables })).json();
    if (result.errors?.length || !result.data) throw new Error("Issue GraphQL request failed");
    return result.data;
  }
  if ("comment" in operation) {
    if (github || jira)
      await (
        await call(github ? "/comments" : "/comment", "POST", {
          body: jira ? adf(operation.comment) : operation.comment,
        })
      ).body?.cancel();
    else if (
      !(
        await graphql(
          "mutation($id:String!,$body:String!){commentCreate(input:{issueId:$id,body:$body}){success}}",
          { id: issue.externalId, body: operation.comment },
        )
      ).commentCreate?.success
    )
      throw new Error("Issue comment failed");
    return "sent";
  }

  const current = github
    ? (await (await call("", "GET")).json()).state
    : jira
      ? (await (await call("?fields=status", "GET")).json()).fields?.status?.id
      : (await graphql("query($id:String!){issue(id:$id){state{id}}}", { id: issue.externalId }))
          .issue?.state?.id;
  if (current !== issue.externalStatus) return "conflict";
  if (github) await (await call("", "PATCH", { state: operation.transition })).body?.cancel();
  else if (jira)
    await (
      await call("/transitions", "POST", { transition: { id: operation.transition } })
    ).body?.cancel();
  else if (
    !(
      await graphql(
        "mutation($id:String!,$state:String!){issueUpdate(id:$id,input:{stateId:$state}){success}}",
        { id: issue.externalId, state: operation.transition },
      )
    ).issueUpdate?.success
  )
    throw new Error("Issue transition failed");
  return "sent";
}
