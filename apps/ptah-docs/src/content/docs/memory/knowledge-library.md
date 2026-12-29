---
title: Knowledge library
description: Add folders of documents or a local repository, review them, and let agents search them.
---

The knowledge library lets agents search documents that you choose. It is the **Library** view of **Knowledge** in **Thoth**, in the desktop app. **Knowledge** has its own entry in the **Thoth** sidebar, next to **Memory**.

## Add a source

1. Open **Thoth → Knowledge**, then select the **Library** view.
2. Under **New base**, type a name and click **Create base**, or select a base that you already made.
3. Under **Sources**, set **Kind** to **Markdown folder**, **HTML folder** or **Local repository**.
4. Enter a **Name** and the **Full path to the folder**, then click **Add source**.
5. Click **Prepare**. Ptah reads the folder and extracts the text.
6. Click **Review**. Exclude the documents that you do not want.
7. Click **Store** to keep the documents that you did not exclude. The button shows how many documents you keep.

If extraction did not finish, for example after **Stop**, Ptah does not store the documents. Prepare the source again, review all documents, and then store them.

## Turn on the base for a project

Agents do not search a base until you turn it on for the project.

1. Open the folder of the project.
2. Click **Setup** in the tab bar.
3. Under **Your own knowledge**, select the knowledge base.
4. Select **I understand that matching passages are sent to my chat model.**
5. Click **Turn on for this project**.

Version 1 reads English Markdown, HTML and local code. Ptah reads the folder and does not change it.

## Delete a source

Click **Delete** on the source. Ptah removes the source and everything that it derived from it. The folder on your disk is not changed. You cannot undo this.

## Sources that show `null`

Documents imported with an earlier build can show `null` as their source. Ptah does not update a document whose file did not change. To correct it, delete the source and add it again. Then prepare and review it again.
