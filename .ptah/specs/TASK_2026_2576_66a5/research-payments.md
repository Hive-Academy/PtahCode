# Research: payment options for a paid community platform that pays creators

Check date for every fact below: 2026-12-21. "Verified 2026-12-21" means I opened the official page that day and read the stated value. "Unverified" means I did not, and the reason follows. Official pages are undated unless a date is given.

## Question and result up front

- Decision this supports: which payment provider(s) a solo founder can build on when members pay a subscription and creators receive a share.
- Bounds: I did not examine subscription-billing features (Stripe Billing, Adyen subscriptions, Mollie subscriptions), payout speed, or legal advice. I did not examine Adyen's, Mollie's or Stripe's contract documents. I did not examine Lemon Squeezy again.

**Swap decision, stated plainly.** The candidate set was Stripe Connect, Paddle, Polar and one more. Both Paddle and Polar publish an acceptable-use rule that bans products that let other sellers sell through them. I read both rules (Section 1). Neither product offers any split-and-pay-a-third-party feature in the pages I opened. So I swapped both out of the viable set. That leaves only three viable options: **Stripe Connect, Adyen for Platforms, Mollie Connect**. I could not honestly reach four viable options. Lemon Squeezy is not a candidate because it closes on 2027-03-31 (carried forward from `research-report.md`, verified 2026-12-21 there). I still fill the full field table for Paddle and Polar so you can see why they fail (Section 2.4 and 2.5).

Carried forward, not re-opened:

- Stripe Managed Payments does not support Stripe Connect. Verified 2026-12-21 in `research-report.md`.
- Lemon Squeezy closes on 2027-03-31. Verified 2026-12-21 in `research-report.md`.

## 1. The Paddle question, settled

| Claim | Source (official) | Result |
| --- | --- | --- |
| Paddle's prohibited categories include "Any product or service that enables non-Paddle Sellers to sell products and services to customers", with "digital marketplaces" as the example. Page last updated 13 April 2026. | https://www.paddle.com/help/start/intro-to-paddle/what-am-i-not-allowed-to-sell-on-paddle | Verified 2026-12-21. This is Paddle's own help-centre page titled for the Acceptable Use Policy. I did not open the legal-site AUP: `https://www.paddle.com/legal/acceptable-use` and `.../acceptable-use-policy` returned 404. |
| Polar's acceptable-use page lists item 4 "Marketplaces. Selling others' products or services using Polar against an upfront payment" and item 7 "Any product or service that enables non-Polar Sellers to sell products and services to customers". | https://polar.sh/docs/merchant-of-record/acceptable-use | Verified 2026-12-21. Undated. |

Reading for this product: a platform where creators run paid communities and the platform splits member payments with them is, on a plain reading, "a service that enables others to sell". That is my reading, not the vendors'. Both vendors keep discretion over whether a business is allowed, so only a written answer from them settles it. This is the case that rules both out.

## 2. Options, field by field

### 2.1 Stripe Connect

| Field | Answer | Source and date | Marker |
| --- | --- | --- | --- |
| Country support (platform) | 44 countries are listed as supported: Australia, Austria, Belgium, Brazil, Bulgaria, Canada, Croatia, Cyprus, Czech Republic, Denmark, Estonia, Finland, France, Germany, Gibraltar, Greece, Hong Kong, Hungary, Ireland, Italy, Japan, Latvia, Liechtenstein, Lithuania, Luxembourg, Malaysia, Malta, Mexico, Netherlands, New Zealand, Norway, Poland, Portugal, Romania, Singapore, Slovakia, Slovenia, Spain, Sweden, Switzerland, Thailand, United Arab Emirates, United Kingdom, United States. Extended network (via Paystack): Cote d'Ivoire, Ghana, Kenya, Nigeria, South Africa. Preview, contact sales: India, Indonesia. This is the list for Stripe accounts in general. The Connect-specific platform list is not on this page. | https://stripe.com/global, opened 2026-12-21 | Verified 2026-12-21 |
| Country support (payees) | Connected accounts (Express and Custom, legacy account types) can be in the countries the page lists by code (a long list that includes AE, AR, EG, ET, GH, KE, NG, PH, PK, TR, ZA, US, GB and the EU states). The payee list is wider than the platform list. But cross-border payouts through standard Connect only work when BOTH platform and connected account are in one of 35 listed countries (AT AU BE BG CA CH CY CZ DE DK EE ES FI FR GB GR HR HU IE IT LI LT LU LV MT NL NO PL PT RO SE SG SI SK US). Otherwise they must be in the same region, or the creator must be set up as the merchant of record with `on_behalf_of`. | https://docs.stripe.com/connect/accounts and https://docs.stripe.com/connect/cross-border-payouts, opened 2026-12-21 | Verified 2026-12-21 |
| Creator payouts | Native. Mechanism names: "destination charges" (one creator per payment, platform keeps the remainder) and "separate charges and transfers" (one payment split among several creators, or held until later). Payouts to the creator's bank are made by Stripe from the connected account. | https://docs.stripe.com/connect/charges, opened 2026-12-21 | Verified 2026-12-21 |
| Fee split control | Yes. On direct charges you set an application fee. On destination charges you decide how much transfers and whether to deduct an application fee; "the portion of the funds that remains in your platform balance represents the fee you charge". On separate charges and transfers you choose each transfer amount. | https://docs.stripe.com/connect/charges, opened 2026-12-21 | Verified 2026-12-21 |
| Tax responsibility | Stripe is not merchant of record here. The platform or the creator is, depending on the customer-facing arrangement: "Marketplace that facilitates sales by distinct sellers: Typical MoR: Marketplace (platform)". Stripe Tax helps calculate and collect, and says the liable entity "might be you or your connected account". Many countries and US states make marketplace operators collect VAT/sales tax ("marketplace facilitators" in the US, "deemed sellers" in Europe). | https://docs.stripe.com/connect/merchant-of-record, https://docs.stripe.com/tax/connect, https://docs.stripe.com/tax/tax-for-marketplaces, opened 2026-12-21 | Verified 2026-12-21 |
| Cost | Card processing "starting at 2.9% + 30c" per successful card charge. If the platform handles pricing: $2 per monthly active account (active = a payout was sent that month), plus 0.25% + 25c per payout sent, billed monthly; Instant Payouts 1% of payout volume; cross-border payouts "starting at 0.25%" of payout volume; account debits 1.5%; 1099 tax forms $2.99 e-filed to the IRS, $1.49 to states, $2.99 mailed. If Stripe handles pricing: the platform pays no account or payout fees and connected accounts pay processing fees. This is the United States page, in dollars; other countries have different tables, which I did not open. | https://stripe.com/connect/pricing, opened 2026-12-21 | Verified 2026-12-21 for the US page only |
| Effort | The platform builds: creator onboarding entry point (Stripe hosts the verification form for Express and Standard; the platform builds it for Custom), a refund and dispute process (platform is liable on destination charges and separate charges and transfers), a payout ledger, webhook handling for platform and connected-account events, and tax registration if it is the marketplace facilitator. Choosing a charge type is a design decision that must match who the member thinks they buy from. | https://docs.stripe.com/connect/accounts, https://docs.stripe.com/connect/charges, https://docs.stripe.com/webhooks, opened 2026-12-21 | Verified 2026-12-21 |
| Lock-in | Stripe will export card data to another PCI DSS Level 1 processor (needs the receiver's Attestation of Compliance and a PGP key of 4096 bits or more). It does not export payment history, subscriptions or other objects; use the API or Dashboard for those. Card credentials saved with Link cannot be moved. No exclusivity or minimum-term clause appears on that page: `unknown — not stated on https://docs.stripe.com/get-started/data-migrations/pan-export` for contract length and exclusivity. | https://docs.stripe.com/get-started/data-migrations/pan-export, opened 2026-12-21 | Verified 2026-12-21; contract terms unknown |

Correction note on the payee row: the list I opened does not include BR or IN as Express/Custom connected-account countries, although Brazil is a Stripe platform country and India is a preview country. Treat that as "not on the Connect list", not as a statement that those creators cannot be paid by other means.

### 2.2 Adyen for Platforms

Chosen as the fourth option over Mollie Connect only in the sense that I fill both. Reason in one line: it is the only other option whose official pages show a per-transaction `splits` array with a commission type, which is the closest equivalent to Stripe Connect.

| Field | Answer | Source and date | Marker |
| --- | --- | --- | --- |
| Country support (platform) | unknown — the page does not separate platform countries from user countries. See https://docs.adyen.com/platforms. Acquiring regions listed: Australia, Canada, Europe/EEA, Hong Kong, New Zealand, Singapore, UK, US. | https://docs.adyen.com/platforms, opened 2026-12-21 | Unverified for platform country; acquiring regions verified |
| Country support (payees) | "Europe (including the UK, with some restrictions for the Channel Islands and Isle of Man), North America (Canada and the US, including Puerto Rico), and Asia Pacific (Australia, Hong Kong, New Zealand, and Singapore)". Hosted onboarding is available in Australia, Austria, Belgium, Canada, France, Germany, Hong Kong, Ireland, Italy, Singapore, UK, US and many other European countries. API-only onboarding works anywhere Adyen for Platforms is supported. So the payee list is narrower than Stripe's: no Africa, Latin America or Middle East. | https://docs.adyen.com/platforms and https://docs.adyen.com/platforms/onboard-users, opened 2026-12-21 | Verified 2026-12-21 |
| Creator payouts | Native. A payment is split between one or more users, with the platform holding funds until payout. Mechanism: `splits` array on the payment, with split types `Commission`, `BalanceAccount` and others; "each set must cover the full transaction amount". | https://docs.adyen.com/platforms and https://docs.adyen.com/platforms/online-payments/split-transactions, opened 2026-12-21 | Verified 2026-12-21 |
| Fee split control | Yes, per transaction. Split instructions in the API request "override any automatic split configuration profiles applied to your user's store". Types: Commission (platform revenue), BalanceAccount (amount to a user), PaymentFee, AdyenFees, VAT, and others. | https://docs.adyen.com/platforms/online-payments/split-transactions, opened 2026-12-21 | Verified 2026-12-21 |
| Tax responsibility | unknown — not stated on https://docs.adyen.com/platforms or https://docs.adyen.com/platforms/online-payments/split-transactions. The split types include a `VAT` booking, so Adyen records tax separately, but the pages I opened do not say who owes it. Adyen is described as processing payments on your users' behalf; it is not described as merchant of record. | those two URLs, 2026-12-21 | Unverified (not stated) |
| Cost | Fixed processing fee $0.13 per transaction, plus a payment-method fee; Visa listed as "$0.13+Interchange+ + 0.60%" (Interchange++). "We do not have monthly fees, set-up fees, integration fees or closure fees", but "a minimum invoice depending on industry or business model". Page says fees are "indicative" and custom pricing is available. Adyen for Platforms fees: `unknown — not stated on https://www.adyen.com/pricing`. Payout fees: `unknown — not stated on https://www.adyen.com/pricing`. `https://www.adyen.com/platforms/pricing` returned 404. | https://www.adyen.com/pricing, opened 2026-12-21 | Verified for processing; platform and payout fees unknown |
| Effort | Platform onboards users through Adyen-hosted onboarding (recommended) or builds its own UI against the Legal Entity Management and Configuration APIs; Adyen runs verification. Platform must "book the funds and fees to the correct balance accounts" so pay-in, settlement and payout work, which is a ledger obligation. An omitted `account` in a split sends the amount to your liable balance account. Webhooks use HMAC verification. | https://docs.adyen.com/platforms/onboard-users and https://docs.adyen.com/platforms/online-payments/split-transactions, opened 2026-12-21 | Verified 2026-12-21 |
| Lock-in | unknown — not stated on any Adyen page I opened (https://docs.adyen.com/platforms, https://www.adyen.com/pricing). Card-data portability and contract terms were not found. | 2026-12-21 | Unverified (not stated) |

### 2.3 Mollie Connect

| Field | Answer | Source and date | Marker |
| --- | --- | --- | --- |
| Country support (platform) | "Online and in-person payments are available across Europe." Country list not stated: `unknown — not stated on https://docs.mollie.com/docs/connect-overview` or https://docs.mollie.com/docs/connect-marketplaces-getting-started. The overview says availability for business accounts is rolling out market by market and to contact the partner manager. | opened 2026-12-21 | Unverified for exact countries |
| Country support (payees) | `unknown — not stated on https://docs.mollie.com/docs/connect-route-and-split-payments`. Seller currencies for delayed routing: EUR, GBP, AUD, CAD, CZK, DKK, HUF, NOK, PLN, SEK, CHF, USD. Upfront routing: EUR and GBP only. Currencies are not countries. | opened 2026-12-21 | Unverified |
| Creator payouts | Native, called "routing": "Mollie holds the incoming funds in an escrow-like account" until it distributes them to connected sellers. Two modes: delayed routing (recommended, routes created after payment, up to 90 days, gross settlement required) and upfront routing (a `routing` array in the create-payment call). Split payments "are not enabled by default": a request form or the partner manager is needed. | https://docs.mollie.com/docs/connect-route-and-split-payments and https://docs.mollie.com/docs/connect-overview, opened 2026-12-21 | Verified 2026-12-21 |
| Fee split control | Yes. The commission is the part you keep and do not route to sellers; on delayed routing you can include a route to your own organization to hold it. | https://docs.mollie.com/docs/connect-overview, opened 2026-12-21 | Verified 2026-12-21 |
| Tax responsibility | unknown — not stated on https://docs.mollie.com/docs/connect-overview or https://docs.mollie.com/docs/connect-route-and-split-payments. Mollie is not described as merchant of record on any page I opened. Chargeback liability "remains on you rather than on your connected merchants", which points the same way as marketplace-operator status, but that is liability for chargebacks, not for tax. | opened 2026-12-21 | Unverified (not stated) |
| Cost | Cards: Mastercard and Visa EEA consumer 1.80% + EUR 0.25; EEA commercial 2.90% + EUR 0.25; non-EEA 3.25% + EUR 0.25; American Express 2.90% + EUR 0.25; SEPA Direct Debit EUR 0.35; no monthly or setup fee for online payments. Payouts: up to 5 per month free, EUR 0.25 per payout after that, 1% for a payout in another currency (under EUR 500,000 per year). Mollie Connect fees: `unknown — not stated on https://www.mollie.com/pricing`. With delayed routing, Mollie's fees are invoiced monthly and paid manually; with upfront routing they come off the balance per transaction. | https://www.mollie.com/pricing and https://docs.mollie.com/docs/connect-route-and-split-payments, opened 2026-12-21 | Verified for card and payout rates; Connect fees unknown |
| Effort | Merchants connect by OAuth; onboard sellers with the Client Links API (co-branded); Mollie runs KYB. Platform bears chargeback liability, handles refunds (partial refunds need a routing-reversals array), and runs its own ledger. Production server must be reachable over HTTPS. Mollie webhooks carry only an ID, so the platform must re-fetch the resource. | https://docs.mollie.com/docs/connect-overview, https://docs.mollie.com/docs/connect-marketplaces-getting-started, https://docs.mollie.com/docs/webhooks, opened 2026-12-21 | Verified 2026-12-21 |
| Lock-in | unknown — not stated on any Mollie page I opened. | 2026-12-21 | Unverified (not stated) |

### 2.4 Paddle (ruled out for this product)

| Field | Answer | Source and date | Marker |
| --- | --- | --- | --- |
| Country support (platform) | Sellers anywhere "with the exception of the unsupported countries": Afghanistan, Antarctica, Belarus, Burma (Myanmar), Central African Republic, Cuba, Democratic Republic of Congo, Haiti, Iran, Iraq, Libya, Mali, Netherlands Antilles, Nicaragua, North Korea, Russia, Somalia, South Sudan, Sudan, Syria, Venezuela, Yemen, Zimbabwe, and the Crimea, Donetsk, Kherson, Luhansk and Zaporizhzhia regions. | https://www.paddle.com/help/start/intro-to-paddle/which-countries-are-supported-by-paddle, opened 2026-12-21 | Verified 2026-12-21 |
| Country support (payees) | unknown — the page does not address payout destinations; it does not say third parties can be paid at all. | same URL | Unverified |
| Creator payouts | None found. The AUP page bans services "that enable non-Paddle Sellers to sell". | https://www.paddle.com/help/start/intro-to-paddle/what-am-i-not-allowed-to-sell-on-paddle, 2026-12-21 | Verified 2026-12-21 (as a prohibition, not an absence proof) |
| Fee split control | unknown — not stated on https://www.paddle.com/pricing; no per-transaction commission setting found. | 2026-12-21 | Unverified |
| Tax responsibility | I did not open a Paddle page about merchant-of-record status this pass. `unknown — not stated on https://www.paddle.com/pricing`. The earlier pass in `research-report.md` carries what is known; I do not restate it here. | 2026-12-21 | Unverified |
| Cost | "5% + 50c" per Checkout transaction; "No monthly fees, migration fees, or hidden extras"; products under $10 need bespoke pricing; payout fees not mentioned on the page. | https://www.paddle.com/pricing, opened 2026-12-21 | Verified 2026-12-21 |
| Effort | Not assessed: ruled out. | n/a | n/a |
| Lock-in | unknown — not stated on https://www.paddle.com/pricing. | 2026-12-21 | Unverified |

### 2.5 Polar (ruled out for this product)

| Field | Answer | Source and date | Marker |
| --- | --- | --- | --- |
| Country support (platform) | Customers can buy from anywhere except Cuba, Iran, North Korea, Russia and Syria. Payouts go to a long list of countries by region (see https://polar.sh/docs/merchant-of-record/supported-countries). The page lists payout countries only; whether a business can be registered in each is not separately stated. | https://polar.sh/docs/merchant-of-record/supported-countries, opened 2026-12-21 | Verified 2026-12-21 |
| Country support (payees) | Payouts go only to the account's own Stripe Connect Express account, "linked to your bank". The page "doesn't cover paying third parties". | https://polar.sh/docs/features/finance/payouts, opened 2026-12-21 | Verified 2026-12-21 |
| Creator payouts | None found. Payouts go to one payout account; marketplaces are prohibited (Section 1). | https://polar.sh/docs/concepts/money-flow and the acceptable-use page, 2026-12-21 | Verified 2026-12-21 |
| Fee split control | unknown — not stated on https://polar.sh/docs/merchant-of-record/fees. | 2026-12-21 | Unverified |
| Tax responsibility | Polar is the merchant of record: it "resells your product and handles sales tax and VAT collection and remittance worldwide"; the seller still owes income tax. | https://polar.sh/docs/merchant-of-record/introduction, opened 2026-12-21 | Verified 2026-12-21 |
| Cost | Starter 5% + 50c (free); Pro 3.8% + 40c ($20/mo); Growth 3.6% + 35c ($100/mo); Scale 3.4% + 30c ($400/mo); Early Member 4% + 40c (organizations created before May 27, 2026). International cards: +1.5%. Dispute fee $15. Payouts: 0.25% + $0.25 per payout; cross-border transfer fee 0% to 1.25%; $2 active payout account fee. Fees apply to the total including tax. | https://polar.sh/docs/merchant-of-record/fees and https://polar.sh/docs/features/finance/payouts, opened 2026-12-21 | Verified 2026-12-21 |
| Effort | Not assessed: ruled out. | n/a | n/a |
| Lock-in | unknown — not stated on https://polar.sh/docs/merchant-of-record/fees. | 2026-12-21 | Unverified |

## A. The pattern, not the tool

Whichever provider you choose, five things stay the same. First, the secret API key lives only on your server, never in the app or in source code. Second, you verify every webhook before you act on it, because without that anyone can send your server a fake "payment succeeded". Third, every call that moves money carries an idempotency key, so a retry after a network failure cannot pay a creator twice. Fourth, your own database holds the ledger: who paid, who is owed what, and what was actually paid out. The provider's dashboard is a second opinion, not your record. Fifth, you call the provider through a small interface of your own, so changing provider changes one adapter, not the whole product. That fifth one is my recommendation; no vendor documents it.

Evidence that the first four appear across providers:

- Secrets: Stripe says secret keys "must stay in your server environment" and never go "in source code" (https://docs.stripe.com/keys-best-practices, 2026-12-21). Adyen's HMAC key is used to verify messages (https://docs.adyen.com/development-resources/webhooks/secure-webhooks/verify-hmac-signatures, 2026-12-21). Mollie ties idempotency keys to the API credential (https://docs.mollie.com/reference/api-idempotency, 2026-12-21).
- Webhook verification: Stripe: verify the `Stripe-Signature` header against the raw body. Adyen: compute an HMAC-SHA256 over the raw body and compare. Mollie differs: it sends only an ID and "fake calls to your webhook will never result in orders being processed" because you re-fetch the status from the API (https://docs.mollie.com/docs/webhooks, 2026-12-21). The obligation holds, but the mechanism is different.
- Idempotency: Stripe `Idempotency-Key`, up to 255 characters, keys removed after 24 hours (https://docs.stripe.com/api/idempotent_requests). Adyen `idempotency-key`, up to 64 characters, valid 7 to 14 days. Mollie `Idempotency-Key`, valid for one hour. Retry windows differ, so your own record must outlast them.
- Ledger: Stripe says to log processed event IDs and not process them twice (https://docs.stripe.com/webhooks). Adyen says the platform must "book the funds and fees to the correct balance accounts". Mollie says to "check against your records" when the webhook is called.

## B. The facts that decide it

| Question | Row it moves |
| --- | --- |
| What country is the platform business registered in? | Country support (platform), every option. Stripe has 44 countries listed; Adyen and Mollie do not state a platform list. |
| What countries are the creators in, and are they individuals or businesses? | Country support (payees). Stripe cross-border only works when both sides are in the same 35-country set or same region. Adyen is Europe, North America, Asia Pacific. |
| Is the platform or the creator the seller the member thinks they are buying from? | Tax responsibility. Stripe says this decides the merchant of record; it also decides who must register for VAT/sales tax. |
| How much will members spend, and in which countries do members live? | Tax responsibility and Cost. In the EU, cross-border B2C digital services over EUR 10,000 a year trigger VAT in the customer's country, registered through the One Stop Shop (https://vat-one-stop-shop.ec.europa.eu/one-stop-shop_en, opened 2026-12-21). The page does not say who charges the VAT. |
| Who absorbs refunds and chargebacks? | Effort and Cost. Stripe destination charges and Mollie both leave chargeback liability on the platform. |
| Must payouts be held (a cooling-off or escrow period)? | Creator payouts. Mollie delayed routing allows up to 90 days; Stripe separate charges and transfers allows delayed transfers. |
| Expected volume and whether a sales conversation is acceptable? | Cost. Adyen prices are "indicative" and have a minimum invoice; Mollie split payments need a request form. |
| Does the product need subscriptions, not only one-off payments? | Not compared here: I did not examine it. It would move every row. |

## C. Conditional recommendations

1. If the platform business is in one of the 44 countries on Stripe's list and creators are in the 35-country cross-border set (or in the platform's own region), then use Stripe Connect, because its Country support rows show native payouts to creators and a published per-account and per-payout price in the Cost row.
2. If creators are in countries outside that 35-country set but on Stripe's Express list, and the platform is outside their region, then use Stripe Connect with the creator as merchant of record (`on_behalf_of`), because the Country support (payees) cell names that route. The cost is that tax responsibility then moves toward the creator and the checkout must show the creator as the seller.
3. If the platform business is in Europe, the creators are in Europe, and a sales-assisted onboarding is acceptable, then consider Mollie Connect, because its Creator payouts cell shows routing with a commission and 90-day holds. Confirm the platform and payee country lists with Mollie in writing first, because the Country support cells are unknown.
4. If the volume is large, the platform and creators are in Europe, North America or Asia Pacific, and a sales conversation is fine, then ask Adyen for a quote, because its Fee split control cell shows per-transaction split types and its Cost cell shows interchange-based pricing. The Cost, Tax and Lock-in cells are unknown, so no decision should rest on Adyen until those are answered in writing.
5. Do not choose Paddle or Polar for creator payouts unless the vendor confirms in writing that your model is allowed, because their Creator payouts cells show none and their acceptable-use pages ban marketplaces.

## D. Unknowns (every `unknown` field above, with the URL checked)

| Option and field | URL checked (2026-12-21) |
| --- | --- |
| Stripe: Connect-specific platform country list | https://stripe.com/global (lists Stripe accounts in general) |
| Stripe: contract length and exclusivity | https://docs.stripe.com/get-started/data-migrations/pan-export |
| Stripe: non-US Connect price tables | https://stripe.com/connect/pricing (US page only) |
| Adyen: platform country list | https://docs.adyen.com/platforms |
| Adyen: tax responsibility | https://docs.adyen.com/platforms, https://docs.adyen.com/platforms/online-payments/split-transactions |
| Adyen: Platforms fees and payout fees | https://www.adyen.com/pricing; https://www.adyen.com/platforms/pricing returned 404 |
| Adyen: lock-in | https://docs.adyen.com/platforms, https://www.adyen.com/pricing |
| Adyen: chargeback liability | https://docs.adyen.com/platforms/online-payments/split-transactions |
| Mollie: platform and payee country lists | https://docs.mollie.com/docs/connect-overview, https://docs.mollie.com/docs/connect-marketplaces-getting-started, https://docs.mollie.com/docs/connect-route-and-split-payments |
| Mollie: tax responsibility | same three URLs |
| Mollie: Connect fees | https://www.mollie.com/pricing |
| Mollie: lock-in | not found on any Mollie page opened |
| Paddle: payee countries, fee split, tax responsibility, lock-in | https://www.paddle.com/help/start/intro-to-paddle/which-countries-are-supported-by-paddle, https://www.paddle.com/pricing |
| Polar: fee split, lock-in | https://polar.sh/docs/merchant-of-record/fees |
| Whether Paddle or Polar would allow a revenue-share model if creators are not sellers | Not stated; only the vendors can answer |
| Subscription billing support in each option | Not examined |
| Tax rule for who charges VAT on a platform-facilitated sale (EU deemed supplier) | https://vat-one-stop-shop.ec.europa.eu/one-stop-shop_en does not say; the OSS threshold page is the only government source I opened |

Pages that returned 404 and were not used: `https://www.paddle.com/legal/acceptable-use`, `https://www.paddle.com/legal/acceptable-use-policy`, `https://docs.adyen.com/platforms/getting-started`, `https://docs.adyen.com/platforms/split-payments`, `https://docs.adyen.com/platforms/supported-countries-and-regions`, `https://www.adyen.com/platforms/pricing`, `https://docs.mollie.com/docs/connect-marketplaces`, `https://docs.mollie.com/docs/split-payments`, `https://docs.mollie.com/docs/connect-marketplaces-split-payments`, `https://docs.stripe.com/payments/payment-methods/data-portability`, `https://taxation-customs.ec.europa.eu/taxation/vat/vat-e-commerce/one-stop-shop_en`.

Method note: page contents were read through a fetch tool that summarises each page, so quotes are as the tool returned them, not read from raw HTML. Web searches were used only to locate official URLs (a Mollie routing search and a Stripe data-export search), and every cited number comes from a page I then opened, except the Mollie upfront/delayed routing details (EUR/GBP only; 90 days) which I confirmed on https://docs.mollie.com/docs/connect-route-and-split-payments and https://docs.mollie.com/docs/connect-overview.
