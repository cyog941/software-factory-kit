# Use T3 Code with Software Factory

Keep the local runner for structured factory runs on the computer running T3 Code. Add the official MCP server when an outside manager needs to direct, watch or stop threads, including from another computer.

## Local command line

Choose [`t3` mode](configuration.md#how-agents-are-started) when the factory can run the local `t3` command. No T3 sign-in is needed for this route. Your coding agents still need their usual access.

The runner starts each agent with `t3 thread start ... --wait --json`. It passes `--worktree` and `--branch` for each build so the builder has its own git worktree and branch. The capability slot determines the provider, model and effort where supported.

The runner can request a machine-readable review verdict with `--output-schema`. The factory applies its pacing and review limits. The command line has no thread stop command.

## Official MCP server for outside agents

Use this route with an OAuth-capable client such as ChatGPT, Claude or a coding agent in another terminal. For Grok Bot, use it if the app supports remote MCP with OAuth.

### Connect

1. In T3 Code, press Cmd/Ctrl+K and choose **Use T3 Code in another app (MCP)**. Or open **Settings → Sharing & access → MCP URL**. For a saved remote environment, use **Settings → Environments → menu → Copy MCP URL**. On v0.1.16, copy the link from those settings.
2. Add `https://<environment-address>/mcp` using the copied address. Choose OAuth. You need neither a client ID nor a client secret. Enable T3 Connect on the environment for cloud assistants. Link environments to reach other computers through the same connection.
3. Approve the first sign-in on the page that opens. Use a T3 Connect account, a browser you already authorised or a one-time pairing code.

| Access | What the client can do |
|---|---|
| Read only | Inspect projects, threads, providers and models |
| Supervised through Full access | Also launch, message and stop threads within the granted permission mode |
| Full access | Manage workflow runs |

Sign-ins last 30 days. Revoke them in **Settings → Sharing & access**.

### Follow a run

- Save a `clientRequestId` before calling `t3_thread_launch`. Follow the thread with `t3_thread_wait` or `t3_thread_read`.
- If the launch reply is lost, call `t3_thread_list` in the same session with the original `clientRequestId`, project and environment. An empty result can mean the launch is still in progress. Do not retry blindly.
- Use `t3_thread_configure` to inspect or change settings. A model change applies on the next turn. Stop a thread through MCP when needed and permitted.
- Poll, stream or subscribe through HTTPS webhooks for turn, approval, pull request watch and workflow events.

Only agents running inside T3 Code can use `delegate_task`, `create_threads`, `request_secret`, `html_render`, `preview_*`, `device_*` and `t3_worktree_handoff`.

MCP does not enforce factory policy. The manager or factory must still separate worktrees, choose models by slot, require cross-family review, apply pacing and review limits and check the verdict format.

Versions change. Recheck [T3 Code’s Outside agents guide](https://t3.codes/docs/outside-agents) for current tools and access rules.
