# Memory Health · #2245

These Electron captures compare the end of Diagnostics on main (`818890a68be8cb4d725c2be7df47e5a6c30aebb9`) with the new Quarantined memories panel in #2245 (`a7813e25c91b3e1509c7bac4742211017b246b6b`).

| State                                                             | 1920 × 1080                                                                       | 390 × 844                                                                     |
| ----------------------------------------------------------------- | --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Before · Diagnostics leads directly to Danger zone                | [Dark](before-1920x1080-dark.jpg) · [Light](before-1920x1080-light.jpg)           | [Dark](before-390x844-dark.jpg) · [Light](before-390x844-light.jpg)           |
| After · 50 of 60 rows loaded                                      | [Dark](after-1920x1080-dark.jpg) · [Light](after-1920x1080-light.jpg)             | [Dark](after-390x844-dark.jpg) · [Light](after-390x844-light.jpg)             |
| After page retry · 60 rows loaded, one selected, warning retained | [Dark](after-retry-1920x1080-dark.jpg) · [Light](after-retry-1920x1080-light.jpg) | [Dark](after-retry-390x844-dark.jpg) · [Light](after-retry-390x844-light.jpg) |

The two builds ran separately with the same invented Memory data and simulated host RPC responses. Playwright scrolled to Danger zone on main and to the inserted panel on #2245. The desktop baseline shows an existing overlap in the purge form. At 390 px the Health tab label scrolls out of view.

For the retry captures, restoring the first row failed and refreshing the list failed. **Load more** also failed once. Retrying it added the last ten rows without refreshing the first 50. The combined restore and refresh warning remains visible in both themes.
