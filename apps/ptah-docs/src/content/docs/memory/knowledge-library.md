---
title: Knowledge library
description: Add folders of documents or a local repository, review them, and let agents search them.
---

The knowledge library lets agents search documents that you choose. It is on the **Memory** tab of **Thoth**, in the desktop app.

## Add a source

1. Create or select a knowledge base.
2. Under **Sources**, set **Kind** to **Markdown folder**, **HTML folder** or **Local repository**.
3. Enter a **Name** and the **Full path to the folder**, then click **Add source**.
4. Click **Prepare**. Ptah reads the folder and extracts the text.
5. Click **Review**. Exclude the documents that you do not want.
6. Store the documents that you keep.

Version 1 reads English Markdown, HTML and local code. Ptah reads the folder and does not change it.

## Delete a source

Click **Delete** on the source. Ptah removes the source and everything that it derived from it. The folder on your disk is not changed. You cannot undo this.

## Sources that show `null`

Documents imported with an earlier build can show `null` as their source. Ptah does not update a document whose file did not change. To correct it, delete the source and add it again. Then prepare and review it again.
