---
title: New project
description: Describe a new project, check what Ptah understood, and work on a living project page.
---

**New project** is the Setup path for an empty folder. You describe your project in your own words. Ptah shows what it understood, and then builds a project page that you can work on.

## Start a new project

![The New project start screen with a text box and the link to the blueprints](/screenshots/new-project-start.webp)

1. Open an empty folder as a workspace.
2. Click **Setup** in the tab bar.
3. On the **New project** card, click **Start a project**.
4. In the text box, describe your project. You can also select an example and change it.
5. Click **Continue with my text**.
6. Examine the facts that Ptah understood. Correct the facts that are wrong. Then confirm them.

A fact that Ptah does not know stays marked **Unknown**. Ptah does not fill it for you.

You can add files with **Add files**. Ptah does not read attached files to find facts. It looks at them after you start. Attachments are not saved if you leave the page.

The provider and model are under **Advanced**. The same section has the classic form, which asks short questions instead.

If the folder is not empty, Ptah shows **Folder is not empty**. Click **Continue in this folder** only if you accept that existing files can be used. For an existing codebase, use [Analyze current project](/workspace/project-analysis/) instead.

## Start from a blueprint

A blueprint is a ready plan for a common kind of product. Ptah includes three blueprints:

- Paid community or membership platform
- B2B SaaS workspace
- Online store

The content of each blueprint is a draft. Weeks and costs are estimates, not promises.

1. On the start screen, click **start from a blueprint**.
2. Click **Look at this blueprint**.
3. Examine the plan. It shows the parts, the decisions, the optional features and the roadmap.
4. Click **Use this blueprint**.
5. On **Fill in the gaps**, enter the project name. The other answers are optional.
6. Click **Create project**.

An answer that you leave empty stays **Unknown**. Optional features are off until you turn them on.

Files that you attached on the start screen are lost when you go to the blueprints.

## The project page

The project page shows a summary, a system map, the plan, risks, user journeys, data, features and the progress of each stage. Ptah keeps the page data in `.ptah/project-state.json`.

Each open decision has a short explanation and the cost now and later. Most decisions also have a suggestion. Select an option, or select **Decide later**. A decision that is expensive to change asks you to confirm it in two steps.

The decision **How do you want to build it?** offers Supabase, Convex or a custom application. Ptah does not mark an option as suggested. You select one.

The page labels content that comes from a blueprint with **From blueprint**.

- **Simple** view uses plain words and explains technical terms.
- **Technical** view shows the exact names and text.

The chat stays at the side. The page does not send a chat message for you. An answer that you save on the page waits in the chat box until you send it.

## The classic form

To use the classic form, open **Advanced** and select **Use the classic form instead**. After you answer the questions, the agent does this:

1. **Discovery and roadmap** — the agent asks about your stack and scope. Then it writes a phased plan to `.ptah/roadmap.md`.
2. **Foundation** — the agent scaffolds only the foundation, then stops. Each other roadmap item runs later as its own task.
3. **AI team** — the agent proposes the agents, skills, and MCP servers for the project. You review the proposal and click **Apply**. The agent does not apply it for you.

The proposal and review steps are the same as in the [AI team builder](/setup/ai-team-builder/).

## After the foundation

Build each roadmap item as its own task. See [Agent orchestration](/agents/agent-orchestration/). Mark items as done in `.ptah/roadmap.md`.

```
<workspace-root>/
  .ptah/
    project-state.json  # data of the project page
    roadmap.md          # phased plan (classic form)
  .claude/
    agents/             # the AI team of the project
  CLAUDE.md             # project conventions
```

## Next steps

- [Agent orchestration](/agents/agent-orchestration/) — build each roadmap item
- [AI team builder](/setup/ai-team-builder/) — change the team later
- [Marketplace](/marketplace/) — add MCP servers and skills
