---
title: GitHub in Ptah
description: Install GitHub CLI from the app, sign in to GitHub, and let Git use your sign-in.
---

The **Project** step of Setup uses GitHub CLI (`gh`) to sign you in, to list your repositories, and to clone or create a repository.

## Install GitHub CLI

If Ptah does not find GitHub CLI, the step shows **Install GitHub CLI**. Ptah installs its own copy in your user folder. Ptah uses a GitHub CLI that you installed yourself, if its version is recent enough. If it is too old, the step shows **Update GitHub CLI**. Ptah then adds a newer copy and keeps yours.

If Ptah cannot install it on your computer, install GitHub CLI yourself.

## Sign in and sign out

1. Click **Sign in to GitHub**.
2. Copy the code that Ptah shows.
3. Enter the code on GitHub.

The panel also shows where GitHub CLI saved your sign-in. To sign out:

- If the panel shows **Sign out**, click it.
- If your sign-in is in your system credential store, the panel does not show **Sign out**. Run `gh auth logout --hostname github.com` in a terminal.

If Ptah uses its own copy of GitHub CLI, run that copy by its full path. On Linux, the usual path is `~/.local/share/ptah/tools/gh/bin/gh`. The [repair section](#repair-a-damaged-installation) lists the folder for each system.

## Let Git use your GitHub sign-in

After a clone, Ptah checks whether Git can access the repository. If Git cannot, Ptah asks **Let Git use your GitHub sign-in?**

- **Allow** changes your global Git settings. Git then asks GitHub CLI for your sign-in when it connects to GitHub.
- **Not now** changes nothing.

> [!WARNING]
> **Allow** writes Git credential entries for `github.com` and `gist.github.com` into your global Git settings. Each entry runs the GitHub CLI that Ptah uses. Ptah does not undo this change.

### Undo the change

To see the entries for these two hosts, run this command:

```bash
git config --global --get-regexp '^credential\.https://(gist\.)?github\.com\.helper$'
```

An entry from **Allow** has a value that ends with `auth git-credential` and contains the path of the GitHub CLI that Ptah uses. For the Ptah copy, the path contains `tools/gh`. An empty value for the same key comes before it.

For each host whose entry points to that GitHub CLI, remove its key:

```bash
git config --global --unset-all credential.https://github.com.helper
git config --global --unset-all credential.https://gist.github.com.helper
```

Leave all other `credential` entries. They belong to other Git hosts or tools.

## Repair a damaged installation

A crash or a power loss during the installation can damage the copy of GitHub CLI that Ptah installed. Ptah then refuses a new installation, because it does not delete files when their state is not clear. A GitHub CLI that you installed yourself is not affected.

1. Quit Ptah.
2. Delete the folder of the Ptah copy. Your GitHub sign-in is not in this folder.
   - Windows: `%LOCALAPPDATA%\Ptah\tools\gh`
   - macOS: `~/Library/Application Support/Ptah/tools/gh`
   - Linux: `~/.local/share/ptah/tools/gh`, or `$XDG_DATA_HOME/ptah/tools/gh` if that variable holds an absolute path
3. Start Ptah and install GitHub CLI again.

If you selected **Allow** while Ptah used this copy, your Git settings point to it. After step 2, Git cannot use your GitHub sign-in. It works again after step 3.
