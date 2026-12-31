# Show allowed settings controls on a paired device

Follow-up to the paired-device settings work. The remote policy already allows these methods for a
paired device, but the UI still hid or blocked them.

- Accounts: each action follows its own method. Sign out, cancel sign-in, rename, remove and email
  reveal work on a paired device. Sign-in, and Add (which ends in a sign-in), stay on the computer.
- Embedding provider: shown when the host allows `embedder:configure`.
- Pi model list: the first list of a local connection asks for consent in a dialog on the computer.
  A paired device gets a message that says this. The consent rule itself does not change.
