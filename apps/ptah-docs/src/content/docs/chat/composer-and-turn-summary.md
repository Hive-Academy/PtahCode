---
title: Composer and Turn Summary
description: Queue follow-up messages while a turn runs, message another session, read the context usage, and review the summary of each turn.
sidebar:
  order: 11
---

# Composer and Turn Summary

This page tells you how to send more messages while the agent works, how to send a message to a different session, and how to read the summary at the end of each turn.

## Queue follow-up messages

You can send a message while a turn runs. The **Send message** button stays available. PtahCode puts the message in a queue and sends it when the current turn finishes.

The queued messages show above the composer in the **Queued messages** list. Each item shows a short preview of the text and its status:

| Status                           | Meaning                                                |
| -------------------------------- | ------------------------------------------------------ |
| **Waiting to queue**             | The message waits to go into the queue.                |
| **Queuing…**                     | PtahCode adds the message to the queue.                |
| **Queued for the next turn**     | The message goes to the agent when this turn finishes. |
| **Runs when this turn finishes** | A slash command waits for the current turn to finish.  |

### Edit a queued message

1. Click **Withdraw** on the queued item.
2. The text goes back into the composer. Edit it.
3. Send the message again.

### Send a queued message now

You do not have to wait for the turn to finish:

- In a Codex session, click **Send now**. The message goes into the running turn.
- In other sessions, click **Interrupt & send**. PtahCode interrupts the turn and sends the message.

If PtahCode cannot do the action, the message stays in the queue with a short note.

### Queued messages to an agent lane

The composer of an agent lane also queues messages. It shows the number of queued messages, for example **2 queued**, and the last one. To change a queued message, click **Edit**. The text goes back into the lane composer.

## Live voice

Live voice lets you speak to a session and hear its replies. It is in the desktop app only. One session at a time can use live voice.

1. Set the engines first. Refer to [Voice engines](/settings/search-and-voice/#voice-engines).
2. Click the microphone at the top right of the composer. The microphone opens and the voice controls show above the text field.
3. Speak. Your words show in the text field, where you can edit them.
4. Click the large round control, or press **Enter**, to send the message.
5. Click the round control again to speak the next message.

Three small buttons in the voice controls set how the microphone works:

- **Tap to narrate**: click the round control, speak, and click it again to send.
- **Push to talk**: hold the round control while you speak. Release it to send.
- **Hands-free**: Ptah listens all the time, and a pause sends your words. While Ptah listens, click **Cancel** before the pause ends to remove them, also when the text field does not show them yet. To change the wait, use **Hands-free speed** in the Voice settings.

Ptah remembers the choice for chats. The Command Center has its own choice. The microphone never opens by itself: you turn on live voice each time. The microphone closes when you go to a different session or page. Words that you are still speaking at that moment are not kept. In hands-free, click the round control to listen again. In the other modes, turn on live voice again.

To turn live voice off, click the icon at the top right of the composer again. Your text stays in the composer.

- **Pause** and **Skip** control the reply that Ptah speaks.
- **Mute** stops spoken replies. You can still dictate. The setting stays on for all chat sessions until you close the app.
- **Esc** removes the words you spoke since the microphone opened. It also closes the microphone, but in hands-free Ptah listens on and keeps the text you typed. Click **Undo** to get the words back.
- If a part of your speech has no transcript, click **Retry** or **Remove**.

A voice icon marks the session in the Sessions rail. When a different session or page is open, the control in the title bar shows the session. Use it to open the session, to mute it, or to stop live voice. The dictate button of agent lanes does not work while live voice is on.

### Your preferences for the voice agent

Open **Settings > Search & Voice** on the desktop. Under **Voice**, write how you want the agent to speak or work. You can use up to 2,000 characters. Select **Save**.

These preferences apply in Command Center with **Hands-on** off and in chats with **Delegate first** on. They apply across workspaces on this computer. Child sessions and lanes do not use them. The built-in rules still apply.

Changes apply when you send a message while the chat is idle. Queued messages may still use the old preferences. Ptah CLI reads your preferences when a session starts or resumes.

Messages from paired devices use the same preferences, and you can view and edit them there too. To remove them, clear the field and save again.

### What leaves your computer

Local engines process speech on your computer. With a cloud speech-to-text engine, your voice goes to that provider. PtahCode asks you one time in each run of the app, before the microphone opens. With a cloud text-to-speech engine, the text that Ptah speaks goes to that provider.

## Message another session

You can send a message from the current session to a different session.

1. Send a prompt first. The current session must exist before you can use this.
2. Click **Peer** in the status line below the composer. The **Message Peer Session** dialog opens.
3. Select the **Target Peer Session**.
4. Type the **Message**.
5. Read the **Notice before sending**.
6. Click **Send**.

The notice tells you two things:

- **Consumes a turn**: the send uses a turn in the current session.
- **Model-mediated**: the model does the send. It can change the words of the message, or it can decline to send it.

The result is **Accepted** or **Refused**. Click **Send another** to send one more message, or **Done** to close the dialog.

### Messages from other sessions

A message that a different session sends to this session shows as a row in the transcript. The row has the caption **· self-reported**. This tells you that the message came from a different session, and that PtahCode cannot verify the sender name.

## Context usage

Each session card in the Sessions rail shows **Context** and the part of the context window that the session uses, for example **Context 42%**. When the value is not known, the card shows **—**.

The [Session details](/canvas/session-inspector/#session-stats) inspector also shows the **Context** metric.

## Turn summary

At the end of a turn that changed files or ran tests, the transcript shows a **Turn summary** chip. The chip shows short metrics, for example **3 files**, **+42**, **−7**, and **2 tests passed**. When the turn stopped or failed before it finished, the chip shows **incomplete**.

Click the chip to expand it. The expanded chip shows cards for **Files**, **Lines**, **Tokens**, **Cost**, **Time**, and **Tests**. The **Files**, **Lines**, and **Tests** cards show only when the turn has that data. Press **Esc** to collapse the chip.

### Changed files

The **Changed files** list has one row for each file that the turn changed. Each row shows the status, the path, and the added and removed lines.

- Click **Review** to show the file in review.
- For a file with a merge conflict, the row shows **Conflicted**. Click **Resolve** to resolve the conflict.
- Click **Review all** to review all the changes of the turn.

The list can include changes that were made before the turn. Refer to [Diffs](/git/diffs/).

### Test results

The **Test results** list shows the share of tests that passed and one row for each test run. Each row shows the outcome and the project. If a run failed, the row shows the first failure lines. Expand **Full command** to see the command that ran the tests.

## Next steps

- [Sending messages](/chat/sending-messages/)
- [Display panel](/chat/display-panel/)
- [Agent sessions](/agents/agent-sessions/)
