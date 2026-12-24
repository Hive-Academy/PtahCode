
## Scope
Harden the startup of the execute_code process.

- A dynamic import() in agent code is refused with an error made inside the context.
- The worker lock removes loaders, native bindings, report functions and network clients from the host objects of the worker.
- The byte limit of a result frame is checked in UTF-8 bytes before the frame is parsed.
- Tests run through the real child process.
