# Research Report - TASK_2026_2576_66a5

All "seen" dates below are 2026-12-21 (the day the page was fetched) unless a different date is shown. "Source date" is the publication date where the page showed one. Anything older than ~12 months (before 2025-12-21) is flagged **[STALE-RISK]**. Pricing pages are read through a summarising fetcher, not a browser: figures are as the fetcher reported them. Items the fetcher reported as conflicting or missing are marked **unverified**. Re-check every figure on the vendor page before the tool shows it to a user.

## Question

- Decision this supports: the "build vs. adopt" step of a SaaS bootstrapping tool, which names commodity products to users, plus the "monolith vs. microservices" pushback the tool gives non-technical founders.
- Question: For auth, payments/billing/payouts, and other commodity blocks, which managed and self-host options exist today, at what verified price and with what lock-in. What does building each yourself cost in scope. What is the authoritative case against microservices-from-day-one for a 1-3 person MVP team.
- Bounds: Weighted for a Skool-like paid community (NestJS + Angular + Postgres, 3-month MVP). Not investigated: compliance regimes (SOC2/HIPAA), mobile in-app purchase rules, non-US/EU tax law detail, and vendors not named in the brief (Kinde, Descope, Whop, Dodo, etc.). Cognito, Stytch, WorkOS, Firebase and Adyen export/portability was not verified.

## Answer

Default for a pre-launch 1-3 person team: do not hand-build login or billing. Use a managed or in-your-database auth library, Stripe (Billing + Connect) for money, a modular monolith for architecture, and Postgres for search, jobs and realtime until a named trigger fires. The single most important local finding is that **Stripe Managed Payments (Stripe's merchant-of-record product) does not support Connect**, so a creator-payout marketplace cannot get "MoR handles tax for me" from Stripe today. Paddle's acceptable-use policy also excludes marketplaces. So for the motivating scenario the team stays the merchant, owns sales-tax/VAT (Stripe Tax calculates; registration and filing are the team's), and pays Connect fees. This must be said to the founder explicitly.

## Evidence

### 1. Authentication (current pricing, seen 2026-12-21)

| Claim | Source | Date | Verified how |
| --- | --- | --- | --- |
| Clerk Hobby: free, 50,000 Monthly Retained Users (MRU) per app; billed on retained users (user counted only after returning >=24h after sign-up). Pro $25/mo ($20 annual) incl. 50k MRU; then $0.02/MRU (50k-100k), $0.018 (100k-1M), $0.015, $0.012. Business $300/mo ($250 annual). | https://clerk.com/pricing | seen 2026-12-21 | read page |
| Clerk: MFA included in Pro and Business, not Hobby; SMS $0.01 US/CA. One SSO (SAML/OIDC) connection included per app on Pro/Business; extra connections $75/mo each (2-15), $60 (16-100). Directory Sync (SCIM) 1 included, extras $75/mo each from 2027-01-01. | https://clerk.com/pricing | 2026-12-21 | read page |
| Clerk raised free tier from 10,000 to 50,000 MRU and made unlimited apps free on 2026-02-05. | https://clerk.com/changelog/2026-02-05-new-plans-more-value | 2026-02-05 | search result summary (changelog title and snippet; page not opened) |
| Auth0 Free: up to 25,000 MAU; B2C Essentials from $35/mo (500 MAU), Professional from $240/mo (500 MAU); Essentials tiers end at 50,000 MAU, Professional at 30,000 then "contact us". B2B Essentials includes 3 enterprise SSO connections, Professional 5; extra connections $100/mo each (max 30). Enterprise MFA $100/mo add-on on B2B Essentials. Page itself is internally inconsistent on B2C enterprise connections and Enterprise MFA: **unverified**. | https://auth0.com/pricing | 2026-12-21 | read page |
| Auth0 free plan rose to 25,000 MAU in Sept 2024. | https://www.okta.com/en-ca/newsroom/press-releases/auth0-takes-free-for-developers-to-a-new-level-with-more-users-more/ | 2024 **[STALE-RISK]** | search result snippet |
| Auth0 late-2023 pricing change: community and critics report B2C Essentials overage rising from $0.023 to $0.07/MAU ("300%"). Source is community/critic posts, not an official Auth0 statement. | https://www.indiehackers.com/post/7fd5d5b12e ; https://securityboulevard.com/2025/09/auth0-pricing-explained-and-why-startups-call-it-a-growth-penalty/ ; official post https://auth0.com/blog/upcoming-pricing-changes-for-the-customer-identity-cloud/ | late 2023 **[STALE-RISK]** | search snippets only; figure **unverified** against Auth0 |
| WorkOS AuthKit: first 1,000,000 MAU free; $2,500/mo per additional 1M MAU. SSO connection $125/mo each (1-15), $100 (16-30). Directory Sync priced the same as SSO. Log streaming $125/mo per SIEM connection. The page states no billing period for the $125 (assumed monthly: **unverified**). | https://workos.com/pricing | 2026-12-21 | read page |
| Supabase: Free 50,000 Auth MAU; Pro from $25/mo incl. 100,000 MAU, then $0.00325/MAU. SAML SSO on Pro only: 50 included then $0.015/MAU. Basic MFA (TOTP) free; phone MFA add-on $75/mo. Free DB 500 MB, Pro 8 GB; Pro egress 250 GB; Realtime 200 connections free, 500 on Pro. | https://supabase.com/pricing | 2026-12-21 | read page |
| Supabase Auth stores user data in a special schema of the project's own Postgres database; supports TOTP/phone MFA, Enterprise SSO (SAML 2.0), Auth Hooks. | https://supabase.com/docs/guides/auth | 2026-12-21 | read page |
| Firebase Auth / Identity Platform: 50k MAU free, 50 MAU free for SAML/OIDC; paid rates not on the page (links to Google Cloud pricing): **unverified**. | https://firebase.google.com/pricing | 2026-12-21 | read page |
| Cognito: 10,000 free MAU (Lite and Essentials, per account/org; no free tier on Plus); Essentials $0.015/MAU, Plus $0.020/MAU; SAML/OIDC federated users: 50 free then $0.015/MAU; MFA (TOTP, SMS) on all tiers, email MFA and passwordless/passkeys on Essentials/Plus; SMS/email billed separately. Pools created before 2024-11-22 on Lite keep 50,000 free MAU. | https://aws.amazon.com/cognito/pricing/ | 2026-12-21 | read page |
| Stytch: 10,000 MAU free; 5 SSO/SCIM connections included, extras $125 each; per-MAU rate after free tier not on page: **unverified**. | https://stytch.com/pricing | 2026-12-21 | read page |
| Twilio announced the Stytch acquisition on 2025-10-30 and says it closed 2025-11-14; Stytch said no immediate change to contracts, pricing or APIs. | https://stytch.com/blog/stytch-joins-twilio/ ; https://twilio.com/en-us/blog/company/news/twilio-to-acquire-stytch | 2025-10/11 **[STALE-RISK, ~13 months]** | search snippets; closing-date sources conflict slightly |
| Auth.js (NextAuth) is now maintained by the Better Auth team; Better Auth recommended for new projects; Auth.js gets security patches only. | https://www.better-auth.com/blog/authjs-joins-better-auth | 2025-09-22 **[STALE-RISK, ~15 months]** | read page |
| Better Auth: MIT licence; stores users/sessions/accounts/verification in your own DB (Postgres via Kysely built-in, Drizzle, Prisma; TypeORM not mentioned); 2FA and SSO are plugins; "framework-agnostic" but NestJS/Angular not named in docs I read. | https://raw.githubusercontent.com/better-auth/better-auth/main/LICENSE.md ; https://www.better-auth.com/docs/concepts/database ; https://www.better-auth.com/docs/introduction | 2026-12-21 | read pages |
| SuperTokens: self-host free, no MAU limit; managed $0.02/MAU, free under 5,000 MAU; MFA add-on $0.01/MAU with $100/mo minimum (applies to self-hosted too); account linking $0.005/MAU; multi-tenancy price not listed. | https://supertokens.com/pricing | 2026-12-21 | read page |
| Keycloak: CNCF incubating since 2023-04-10; Apache 2.0 (per search results; I did not read the LICENSE file); supports OIDC, OAuth2, SAML, MFA (TOTP, passkeys, recovery codes), LDAP federation, brokering. Supported DBs not confirmed from the page I read. | https://www.cncf.io/projects/keycloak ; https://www.keycloak.org/docs/latest/server_admin/ | 2023 / 2026-12-21 | search + read |
| Zitadel: AGPL-3.0 (LICENSE file). Cloud: Free 100 daily active users; Pro $100/mo for 25,000 DAU (note: daily, not monthly, actives). | https://raw.githubusercontent.com/zitadel/zitadel/main/LICENSE ; https://zitadel.com/pricing | 2026-12-21 | read |
| Ory Network: Developer free; Production $770/yr; Growth $9,350/yr; billed per aDAU ($0.14 / $0.12); no SAML below Enterprise; self-host licences custom-quoted. | https://www.ory.com/pricing | 2026-12-21 | read page |
| authentik: Open Source free (OIDC, SAML, LDAP, SCIM, RADIUS); Enterprise $0.02/user/mo (customer) or $5/user/mo (workforce), annual; licence not named on the page: **unverified**. | https://goauthentik.io/pricing/ | 2026-12-21 | read page |

### 1b. Data ownership and export

| Claim | Source | Date | Verified how |
| --- | --- | --- | --- |
| Clerk: Dashboard "Export users" CSV includes password digests and TOTP secrets (not backup codes); the CLI/API export cannot include digests. | https://clerk.com/docs/guides/development/migrating/export-from-clerk | 2026-12-21 | search result summary, page not opened |
| Auth0: standard bulk export does not include password hashes; hashes and MFA secrets come via a PGP-encrypted export requested through a support case, separate from metadata. | https://auth0.com/docs/manage-users/user-migration/export-password-hashes-and-mfa-secrets.md | 2026-12-21 | search result summary |
| Clerk's own migration docs say Better Auth, Firebase and Supabase platforms keep hashes extractable; Auth0 and WorkOS release hashes only via support request. | https://clerk.com/docs/guides/development/migrating/overview | 2026-12-21 | read page |
| Cognito, Stytch, WorkOS, Firebase export of password hashes. | n/a | n/a | **unverified** (not checked) |

### 2. Payments

| Claim | Source | Date | Verified how |
| --- | --- | --- | --- |
| Stripe: 2.9% + $0.30 domestic cards; Billing subscriptions 0.7% of volume (pay-as-you-go); Invoicing 0.4%; Stripe Tax Basic 0.5% per transaction; Tax Complete from $90/mo; Managed Payments (MoR) 3.5% per transaction. | https://stripe.com/pricing | 2026-12-21 | read page |
| Stripe Connect, "you handle pricing": $2 per monthly active account (account active in a month payouts are sent); payouts 0.25% + 25c per payout; Instant Payouts 1%; cross-border payouts from 0.25%; account debits 1.5%; 1099 e-file $2.99/form. "Stripe handles pricing" option: no platform fee for onboarding/payouts; Instant Payouts 1%; cross-border from 0.25%. | https://stripe.com/connect/pricing | 2026-12-21 | read page |
| **Managed Payments does not support Stripe Connect** (platform/marketplace) nor Elements/Payment Intents integrations; subscriptions only via Checkout/Payment Links; handles tax in 80+ countries. | https://docs.stripe.com/payments/managed-payments | 2026-12-21 | read page |
| Connect charge types: destination charges and separate charges+transfers put the charge on the platform balance (platform bears refunds, chargebacks, fees); direct charges put it on the connected account. Express/Standard/Custom are now "legacy" account types; Stripe points new platforms to Accounts v2. | https://docs.stripe.com/connect/charges ; https://docs.stripe.com/connect/express-accounts | 2026-12-21 | read pages |
| Platform may owe 1099 filings for connected accounts where it controls pricing (1099-NEC/MISC at $2,000; 1099-K >$20,000 and >200 transactions). | https://docs.stripe.com/connect/tax-reporting | 2026-12-21 | read page |
| Stripe Tax supports calculation in the listed countries; registration and filing are described as separate per-country steps (the page links "how to register" and "how to file"). Whether Stripe files returns for the user: **unverified**. | https://docs.stripe.com/tax/supported-countries | 2026-12-21 | read page |
| Paddle: 5% + 50c per checkout transaction, MoR, no monthly fees; products under $10 need bespoke pricing. | https://www.paddle.com/pricing | 2026-12-21 | read page |
| Paddle Acceptable Use Policy bars products that enable non-Paddle sellers to sell to customers (digital marketplaces) and payment-service roles. Current AUP not opened directly. | https://paddle.com/support/aup/ | 2026-12-21 | search snippet; verify on page |
| Polar: MoR; Starter 5% + 50c free; Pro 3.8% + 40c ($20/mo); Growth 3.6% + 35c ($100/mo); Scale 3.4% + 30c ($400/mo); +1.5% international cards; $15 per dispute; payouts via Stripe ($2/mo active payouts + 0.25% + $0.25 per payout). | https://polar.sh/resources/pricing | 2026-12-21 | read page |
| **Lemon Squeezy is shutting down 2027-03-31**; no new sign-ups; successor is Stripe Managed Payments. Post by CEO dated 2026-01-28. Search reports signup closure 2026-11-16 and a promo 1.5% fee for migrators: third-party, **unverified**. | https://www.lemonsqueezy.com/blog/2026-update ; https://www.lemonsqueezy.com/pricing | 2026-01-28 / 2026-12-21 | read both pages |
| Adyen: $0.13 fixed per transaction; cards Interchange++ + 0.60%; minimum invoice by industry, amount not published. | https://www.adyen.com/pricing | 2026-12-21 | read page |
| Mollie: EEA consumer Visa/MC 1.80% + EUR 0.25; non-EEA 3.25% + 0.25; iDEAL/Wero 0.32; no monthly fee on pay-as-you-go; Mollie Connect fees not on page: **unverified**. | https://www.mollie.com/pricing | 2026-12-21 | read page |

### 3. Other blocks

| Claim | Source | Date | Verified how |
| --- | --- | --- | --- |
| Resend: free 3,000/mo (100/day); Pro $20/mo for 50,000, overage $0.90/1,000. | https://resend.com/pricing | 2026-12-21 | read |
| Postmark: free 100/mo; Basic $15/mo for 10,000 ($1.80/1k over). | https://postmarkapp.com/pricing | 2026-12-21 | read |
| SendGrid: page shows free trial; paid prices and any permanent free plan **unverified**. | https://www.twilio.com/en-us/sendgrid | 2026-12-21 | read |
| Amazon SES: $0.10 per 1,000 (a la carte); dedicated IP $24.95/mo; attachments $0.12/GB; new-account credits $200 for 6 months. | https://aws.amazon.com/ses/pricing/ | 2026-12-21 | read |
| Cloudflare R2 Standard $0.0185/GB-month (accounts started before 2027-01-01 stay at $0.015 until 2027-03-15); Class A $4.50/M, Class B $0.36/M; egress free; free tier 10 GB. | https://developers.cloudflare.com/r2/pricing/ | 2026-12-21 | read |
| S3: first 100 GB/month internet egress free, aggregated; $0.09/GB shown only as a Europe (Ireland) example; US storage and request rates **unverified** (table did not load). | https://aws.amazon.com/s3/pricing/ | 2026-12-21 | read |
| UploadThing: 2 GB free; $10/mo for 100 GB; usage-based from $25/mo with 250 GB then $0.08/GB. | https://uploadthing.com/pricing | 2026-12-21 | read |
| Algolia: free 10k searches + 50k records/mo; Grow $0.50 per extra 1k searches, $0.40 per extra 1k records. | https://www.algolia.com/pricing | 2026-12-21 | read |
| Meilisearch Cloud from $20/mo (XS 1 GB), outbound $0.15/GB; MIT-licensed OSS. | https://www.meilisearch.com/pricing | 2026-12-21 | read |
| Typesense Cloud: dedicated cluster pricing, no minimum shown; licence **unverified** on page. | https://cloud.typesense.org/pricing | 2026-12-21 | read |
| Postgres FTS: tsvector/tsquery, stemming, stop words, relevance ranking, indexable; docs say nothing on typo tolerance. | https://www.postgresql.org/docs/current/textsearch-intro.html | 2026-12-21 | read |
| Inngest: free 50k executions/mo, 5 concurrent steps; Pro from $99/mo (1M executions). | https://www.inngest.com/pricing | 2026-12-21 | read (overage figures conflict on page) |
| Trigger.dev: free $5 credit/mo; Hobby $10; Pro $50; $0.000025 per run + per-second compute; Apache-2.0, self-hostable. | https://trigger.dev/pricing | 2026-12-21 | read |
| BullMQ/Redis, Temporal | n/a | n/a | **not investigated** (no pricing or doc fetched) |
| PostHog: monthly free allowance 1M analytics events, 5,000 replays, 1M feature-flag requests; MIT self-host. | https://posthog.com/pricing | 2026-12-21 | read |
| LaunchDarkly Developer free (5 service connections, 1,000 client MAU); Foundation $10 per connection, $8.33 per 1,000 MAU (annual). | https://launchdarkly.com/pricing/ | 2026-12-21 | read |
| Unleash OSS free (1 project, 2 environments); Pay-As-You-Go $75/seat/mo. Flagsmith free 50,000 requests/mo; Start-Up $40/mo annual. Licences not named on pages. | https://www.getunleash.io/pricing ; https://www.flagsmith.com/pricing | 2026-12-21 | read |
| Pusher Sandbox free: 200k messages/day, 100 connections; Startup $49/mo (1M/day, 500 connections). | https://pusher.com/channels/pricing/ | 2026-12-21 | read |
| Ably: free 500 MAU; Pro $29/mo and Business $349/mo (1K MAU, annual); per-message rate not on page. | https://ably.com/pricing | 2026-12-21 | read, plan structure unclear |
| Supabase Realtime: 200 concurrent / 2M messages free; Pro 500 / 5M, then $10 per 1,000 connections and $2.50/M messages. | https://supabase.com/pricing | 2026-12-21 | read |
| Mux Video: storage $0.003/min/mo, delivery $0.001/min after 100,000 free min/mo, 1080p basic input free, $20 monthly credit. | https://www.mux.com/pricing | 2026-12-21 | read |
| Cloudflare Stream: $5/mo per 1,000 minutes stored, $1 per 1,000 minutes delivered, no egress fee, free encoding. | https://developers.cloudflare.com/stream/pricing/ | 2026-12-21 | read |
| Bunny Stream: storage from $0.01/GB, delivery from $0.005/GB, no encoding fee, $1/mo minimum. | https://bunny.net/pricing/stream/ | 2026-12-21 | read |

### 4. Building login yourself: what the standards require

| Claim | Source | Date | Verified how |
| --- | --- | --- | --- |
| NIST SP 800-63B-4: single-factor passwords min 15 chars (8 if only within MFA); accept >=64; no composition rules; no periodic rotation; check new passwords against a compromised/common blocklist; salted, hashed storage with high cost factor; online guessing limit (default max 100 consecutive failures per authenticator); AAL2 needs two factors with a phishing-resistant option offered; recovery and authenticator-loss procedures required. Page header dated 2025-08-26. | https://pages.nist.gov/800-63-4/sp800-63b.html | 2025-08-26 **[STALE-RISK, ~16 months]** | read first 100k of ~289k chars |
| OWASP password storage: Argon2id (min m=19 MiB, t=2, p=1), scrypt, bcrypt (legacy, 72-byte limit), PBKDF2 (600,000 iterations SHA-256, for FIPS). | https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html | undated | read |
| OWASP authentication: generic error messages and consistent timing (anti-enumeration), account-level lockout with DoS caveat, breached-password blocking, throttling, logging of auth failures, secure reset, MFA. | https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html | undated | read |
| OWASP session management: regenerate session ID on login and privilege change; idle and absolute timeouts server-side; Secure/HttpOnly/SameSite, `__Host-` prefix; no tokens in localStorage. | https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html | undated | read |

### 5. Architecture

| Claim | Source | Date | Verified how |
| --- | --- | --- | --- |
| Fowler, MonolithFirst: "you shouldn't start a new project with microservices"; reasons: product uncertainty and unstable service boundaries; refactoring across services "is much harder than it is in a monolith"; keep monolith modular so it can be split; he calls the evidence sparse and the advice tentative. | https://martinfowler.com/bliki/MonolithFirst.html | 2015-06-03 **[STALE-RISK]** | read |
| Fowler, MicroservicePremium: "The majority of software systems should be built as a single monolithic application"; premium covers deployment, monitoring, eventual consistency. | https://martinfowler.com/bliki/MicroservicePremium.html | 2015-05-13 **[STALE-RISK]** | read |
| Newman/Fowler (GOTO 2020): default should be not to use microservices without a very good reason; microservices are a tool for an outcome (independent deployability), not a goal. Secondary summaries; verify wording before quoting. | https://www.buzzsprout.com/1714721/8202663-goto-2020-when-to-use-microservices-and-when-not-to-sam-newman-martin-fowler | 2020 **[STALE-RISK]** | search snippets only |
| Segment: grew to 140+ services (one per destination); 3 engineers spent most time keeping it alive; shared library drift, flaky tests, uneven scaling; consolidated to one service, tests ran in milliseconds; stated trade-offs: weaker fault isolation, less caching efficiency. Note Segment's problem was many near-identical services, not a small team starting at MVP. | https://www.twilio.com/en-us/blog/developers/best-practices/goodbye-microservices/ | 2018-07-10 **[STALE-RISK]** | read |
| Shopify: kept a Rails monolith and componentized it (37 components, Packwerk) rather than splitting into microservices; 2.8M lines of Ruby. | https://shopify.engineering/shopify-monolith | 2020-09-16 **[STALE-RISK]** | read |
| Prime Video (2023): one video-quality monitoring service moved from distributed serverless to a single process; reported >90% infra cost reduction; the saving is workload-specific (passing video frames via S3). I could not open the primary post; details come from press. | https://www.primevideotech.com/video-streaming/scaling-up-the-prime-video-audio-video-monitoring-service-and-reducing-costs-by-90 (redirected; unopened) ; https://thenewstack.io/return-of-the-monolith-amazon-dumps-microservices-for-video-monitoring/ | 2023-03 **[STALE-RISK]** | secondary reports |
| Thoughtworks Radar: Spring Modulith at Assess (Sept 2023) mentions "microservice envy"; start with a well-factored monolith. Microservices never moved to Adopt (blog claim). The Modulith page is flagged "not on the current edition". | https://www.thoughtworks.com/radar/languages-and-frameworks/spring-modulith | 2023-09 **[STALE-RISK]** | search snippets |
| DORA: microservices are a means to loosely coupled teams, "as should any true service-oriented architecture"; no team-size threshold; 2025 report: gains for loosely coupled architectures with fast feedback loops. 2024 specifics not confirmed. | https://dora.dev/capabilities/loosely-coupled-teams/ | undated | search snippets |
| NestJS positions modules as the unit of app structure and also supports microservices. | https://nestjs.com/ | 2026-12-21 | read homepage |

## Options

### 1. Authentication

| Option | Fit here | Cost to adopt | Known failure mode |
| --- | --- | --- | --- |
| Clerk | Fast Angular/Node SDKs likely (**unverified** for Angular/NestJS); 50k free MRU is generous for an MVP | Per-MRU after 50k ($0.02); SSO extra connections $75/mo | Users live in vendor system; export exists (CSV with digests); pricing was restructured in Feb 2026, so it moves |
| Auth0 | Mature; Free 25k MAU | Jumps to $35-$240/mo at 500 MAU on paid; SSO connection caps | 2023 overage increase complaint; free plan lacks pro MFA; page contradictions |
| WorkOS AuthKit | 1M MAU free is the largest free tier seen; SSO/SCIM $125/connection | Near zero until enterprise customers appear | Aimed at B2B; consumer community use is fine on free tier but export details unverified |
| Supabase Auth | Users in your own Postgres; free 50k MAU; but implies adopting or running Supabase's auth server next to NestJS | Free to $25/mo; SAML only on Pro | Coupling to Supabase platform; self-host story not verified here |
| Firebase Auth | Cheap at scale; Google Cloud lock-in | Free 50k; paid rates unverified | SAML/OIDC free tier only 50 MAU |
| Cognito | Cheap per MAU ($0.015) inside AWS | 10k free MAU; separate SMS/SES bills | Free tier cut from 50k to 10k for new pools from 2024-11-22; Plus tier has no free tier |
| Stytch | Developer-focused | 10k free; per-MAU unverified | Acquired by Twilio (Nov 2025); roadmap risk, no stated price change |
| better-auth (MIT) | Fits "own your data": tables in your Postgres via Drizzle/Prisma/Kysely; 2FA and SSO plugins | Developer time to integrate with NestJS (no official NestJS guide seen: **unverified**); you operate it | You own security patching and abuse defence; Auth.js lineage now merged into it |
| Auth.js / NextAuth | Next.js-centric | n/a | Maintainers recommend Better Auth for new projects; security-patch mode only |
| SuperTokens | Self-host free; own core DB | MFA add-on $0.01/MAU, $100/mo minimum even self-hosted | Extra service to run; pricing pages from third parties conflict (use vendor page) |
| Keycloak | Strongest for later SSO/SAML/LDAP; Apache 2.0, CNCF | Java service to operate, theming effort, realm model | Heavy for 1-3 people at MVP; DB support not verified here |
| Zitadel | Cloud or self-host | Free 100 DAU only; AGPL-3.0 self-host | AGPL obligations if modified and offered as a service: legal read needed |
| Ory (Kratos/Hydra) | API-first, headless | Network from $770/yr; self-host licences custom | No SAML below Enterprise on Network |
| authentik | Good IdP for internal/B2B | Free OSS; enterprise per-user | Licence not verified; more workforce than consumer-app oriented |

Not examined: Kinde, Descope, Hanko, Logto, PropelAuth, Passport.js-style libraries.

### 2. Payments

| Option | Fit here | Cost to adopt | Known failure mode |
| --- | --- | --- | --- |
| Stripe Billing + Connect (destination or separate charges, v2 accounts) | Only verified path supporting creator payouts with Stripe-managed KYC/onboarding | 2.9% + 30c; Billing 0.7%; Connect $2/active account + 0.25% + 25c per payout (if "you handle pricing"); Stripe Tax 0.5% | You are merchant: you own tax registration/filing, refunds/chargebacks hit platform balance, possible 1099 duty; Express/Custom now legacy naming |
| Stripe Managed Payments (MoR) | Handles sales tax/VAT in 80+ countries for 3.5% | Checkout/Payment Links only | **Does not support Connect**, so unusable for the creator-payout model |
| Paddle (MoR) | Good for plain SaaS subscriptions | 5% + 50c | AUP excludes marketplaces; weak for payouts |
| Polar (MoR) | Cheap for digital products/SaaS | 3.4-5% + 30-50c, +1.5% international | Payout to third-party creators not shown as a feature (**unverified**); built for sellers selling their own products |
| Lemon Squeezy | None | n/a | Closing 2027-03-31; do not recommend |
| Adyen | Enterprise scale | $0.13 + Interchange++ + 0.60%; minimum invoice unpublished | Poor fit for 3-month MVP |
| Mollie | EU-heavy audiences (iDEAL, SEPA) | EEA cards 1.80% + EUR 0.25 | Connect/marketplace fees unverified |
| Build billing yourself | None for MVP | See scope below | See scope below |

Scope of building billing (inference, not a cited source): subscription state machine (trial, active, past_due, cancelled, paused), proration, plan changes, dunning/retry and card-expiry handling, invoices/credit notes, refunds and chargebacks, webhook idempotency and ordering, SCA/3DS, tax registration in each jurisdiction, and payout KYC/AML. The Stripe docs above show Connect alone covering onboarding, charge types, refund/dispute liability and 1099 reporting: a team would be rebuilding that from scratch while taking on regulatory exposure.

### 3. Other blocks (short)

| Block | Default for 1-3 people | Source | Trigger to change |
| --- | --- | --- | --- |
| Email | Resend (free 3k/mo, 100/day) or Postmark if deliverability matters; SES when volume is high ($0.10/1k) | pages above | Daily 100 cap hit; need dedicated IP |
| Storage | R2 (egress free) or S3; avoid egress-heavy S3 for video | R2 page; S3 egress 100 GB free | Compliance or ecosystem forces AWS |
| Search | Postgres FTS first | Postgres docs | Need typo tolerance/facets/instant search: Meilisearch ($20/mo cloud or MIT self-host) or Typesense |
| Jobs | Postgres-backed or BullMQ/Redis for simple queues (not investigated); Inngest/Trigger.dev for durable workflows | pricing pages | Long-running multi-step workflows; Temporal not investigated |
| Analytics/flags | PostHog (free allowances, MIT self-host) covers both | PostHog page | Enterprise flag governance: LaunchDarkly |
| Realtime | SSE/WebSockets in the monolith; Supabase Realtime only if on Supabase | Supabase pricing | Thousands of concurrent connections or multi-region fan-out: Pusher/Ably |
| Video (course hosting) | Cloudflare Stream or Mux; Bunny cheapest | pricing pages | Mux for per-minute analytics/DRM-style features (feature claims not verified); Bunny for cost |

## Disagreements

- Auth0 "300%" price rise: community/critic sources say B2C Essentials overage went $0.023 to $0.07/MAU; Auth0's own blog title only says "upcoming pricing changes." Treat as reported, not confirmed.
- Auth0's own pricing page contradicts itself on B2C enterprise connections and Enterprise MFA. Resolve with Auth0 before quoting those two items.
- Lemon Squeezy: the vendor's own post gives only the 2027-03-31 shutdown; the 2026-11-16 closure date and the 1.5% migrator fee come from third-party blogs.
- Segment/Prime Video as "microservices failed": both are partly workload-specific. Segment had 140+ near-duplicate services; Prime Video moved one data-heavy service. They show the cost side of distribution, not that microservices are always wrong. Fowler himself calls the evidence sparse. Use them for "costs you pay", not as proof.
- PropelAuth's guide says Clerk password export needs support; Clerk's docs and Descope's say the Dashboard export works without support. Clerk's own docs win.
- Stytch closing date: Twilio blog says Nov 14; Stytch changelog entry labelled January 2026 (probably posting date).

## Local consequences

For the bootstrap tool's decision step:

- Say plainly: "Merchant-of-record products do not currently support marketplace-style creator payouts (Stripe Managed Payments excludes Connect; Paddle's AUP excludes marketplaces). If you pay creators, you are the seller and you carry tax." That changes the "handles tax for you" pitch.
- Do not recommend Lemon Squeezy; flag it as closing 2027-03-31.
- Auth question "we want to own our user data": ask whether the concern is (a) records in your own Postgres, (b) password-hash portability, or (c) no vendor bill. Answers map to better-auth/Supabase Auth/self-host, Clerk/Firebase/Supabase (hash export documented), or free-tier managed.
- Treat pricing as a dated snapshot: store the "seen" date next to each number the tool prints, and show vendor URL not a hard-coded price. Candidates for volatility: Clerk (restructured 2026-02), Cognito (2024-11), R2 (price change scheduled around 2027-01), Clerk SCIM pricing change 2027-01-01, Lemon Squeezy shutdown.
- For NestJS + Angular + Postgres: modular monolith with one NestJS module per bounded context (auth, billing, feed, courses, events, directory, payouts); background jobs and realtime inside the monolith until a trigger fires.

## Unknowns

- Cognito, Stytch, WorkOS, Firebase, Supabase user export (hashes) were not checked. Smallest experiment: read each vendor's migration/export doc page.
- Whether Stripe Tax files returns on the user's behalf (Tax Complete) or only calculates. Read https://docs.stripe.com/tax/ filing pages.
- Whether Polar or any MoR supports paying out to third-party creators. Read their marketplace docs/AUP.
- S3 current Standard storage/request rates (table did not load); BullMQ and Temporal not investigated; Ably per-message pricing unclear.
- Better Auth + NestJS integration quality; Clerk/Auth0 Angular SDK quality (not checked).
- Primary Prime Video post could not be opened; Newman quotes are from secondary summaries; DORA 2024 text not confirmed; Thoughtworks Radar entries may be superseded.
- Keycloak/authentik licence and DB support not read from primary files.
- "Cost of building login" sources are standards (NIST, OWASP), not engineering-effort estimates; no citable person-month figure was found, so none is given. Rate of SSO/SCIM later is covered only by vendor per-connection pricing above.
- Prompt-injection notes: two fetched pages (Supabase docs, Stripe Express docs) contained text addressed to AI agents (asking to file feedback, or to ignore the page). I did not act on it; it did not affect findings.

## Rule-of-thumb table (pre-launch team of 1-3)

| Capability | Default | Trigger that changes it | Backing source |
| --- | --- | --- | --- |
| Auth | Managed free tier (Clerk 50k MRU, Supabase 50k, WorkOS 1M) or better-auth if records must stay in your Postgres. Never hand-roll hashing/sessions/MFA. | Need SAML/SCIM for enterprise buyers (per-connection fees $75-$125/mo) or hard data-residency need: move to Keycloak/Zitadel/WorkOS | pricing pages; NIST 800-63B; OWASP |
| Subscriptions billing | Stripe Billing | Selling globally without tax capacity and no payout model: consider a MoR (Paddle/Polar/Stripe Managed Payments) | Stripe, Paddle, Polar pages |
| Creator payouts | Stripe Connect (destination charges, hosted onboarding) | Volume large enough to negotiate pricing; cross-border payout needs | Connect pricing and charges docs |
| Sales tax/VAT | Stripe Tax calculation, plus accountant for registration/filing | Tax exposure grows across jurisdictions | Stripe Tax docs |
| Email | Resend/Postmark | >100/day free cap or deliverability issues; very high volume: SES | pricing pages |
| Storage | R2 or S3 | Compliance/ecosystem lock | R2, S3 pages |
| Search | Postgres FTS | Typo tolerance/facets: Meilisearch | Postgres docs; Meilisearch |
| Jobs | In-process/BullMQ-style queue (not investigated) | Durable multi-step workflows: Inngest/Trigger.dev | pricing pages |
| Analytics/flags | PostHog | Governance/compliance demands | PostHog page |
| Realtime | SSE/WebSocket in monolith | Concurrency or fan-out beyond one node | Supabase/Pusher limits |
| Video | Cloudflare Stream or Bunny | Need Mux-level analytics, or cost at scale | pricing pages |
| Architecture | Modular monolith, module per context | Independent deployability need, team >> 1 squad, or a hot component with different scaling profile | Fowler 2015; Newman; Shopify; Segment |

## Decisions

- Decision: report Stripe Managed Payments as incompatible with Connect creator payouts. Options: omit, or state. Evidence: https://docs.stripe.com/payments/managed-payments (read 2026-12-21). Reversible: yes, re-check when Stripe changes it.
- Decision: no per-effort estimate for building auth; cite the standards that define scope instead. Evidence: no citable source found. Reversible: yes.
