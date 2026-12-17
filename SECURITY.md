# Security

## Report a vulnerability

Please report it privately: [open a private report](https://github.com/cyog941/software-factory-kit/security/advisories/new) on GitHub. Do not open a public issue, and do not include real credentials or customer data.

Helpful details are the version (`sfactory --version`), your operating system, the steps, and what an attacker would gain. We will answer in the report, agree on a date for the publication with you, and credit you if you like.

Security fixes go into the latest release. Older versions are not supported.

## What the factory protects

The factory starts agents that read text from other people and write code on your machine. The main risks, and what stands against them:

| Risk | What the factory does | What remains |
|---|---|---|
| **Prompt injection** in an issue, a spec or a file | Task text is fenced and labeled as untrusted. Policy is in separate files. Commands are never read from a task | A model can still be fooled. Read what you mark as ready and what you approve |
| **An agent approves itself** | The reviewer must come from another model family. The verdict is bound to one commit. Approval needs a person at a terminal | The family is what `models.yaml` says it is. In skill-only mode it is what the answer says |
| **A change after the review** | The commit is compared right before the merge. GitHub gets the expected commit too | People with push access can merge around the factory |
| **An unclear answer** | An invalid, missing or contradicting verdict is never a pass | |
| **Command injection** | Commands run as argument lists, without a shell | Your own check scripts run with your rights, on code that an agent wrote |
| **Leaked credentials** | Tokens come from environment variables. Known token formats, the values of your secret variables and the values of options such as `--password` are removed from command output and agent answers before they are saved or passed on. Trackers get a summary instead of raw errors | Agents inherit your environment and can read what you can read. A secret in an unknown format is not recognized |
| **Endless loops and cost** | Hard limits for reviews, agent calls, time and plan usage | Plan usage is only as current as the number you recorded |

**A worktree is not a sandbox.** It separates files. It does not separate processes, the network, databases or accounts. For tasks from people you do not trust, run the factory in a container or a virtual machine without production credentials.

## Recommended setup

1. Protect your base branch on the server: pull requests only, required checks, no force push. Local rules cannot replace this.
2. Stay at autonomy level 1 or 2 until you trust your checks. Do not use levels 3 and 4 with issues that strangers can write or edit.
3. On a public repository, remember that the author of an issue can still edit it after you added the label.
4. Give the factory a token that can do only what it needs. Keep production secrets out of the environment in which it runs.
5. Keep the permission checks of your agents switched on.
6. Review changes to `factory.yaml`, `models.yaml` and your CI workflows yourself. The factory treats them as red, so they always wait for a person.
