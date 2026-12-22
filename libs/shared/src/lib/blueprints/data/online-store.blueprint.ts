/* eslint-disable max-lines -- authored content, one data file per blueprint */
import type { Blueprint } from '../blueprint.types';
import { buildPathDecisionFor } from './build-path.decision';

/**
 * Blueprint: Online store. DRAFT content: days, weeks and cost words are estimates.
 * Part colours are state palette slots and entity owners are part ids; the
 * schema (`BlueprintSchema`) and its spec enforce both.
 */
export const ONLINE_STORE_BLUEPRINT: Blueprint = {
  schemaVersion: 1,
  id: 'online-store',
  version: '0.1.0',
  provenance: {
    status: 'draft',
    maintainer: 'Ptah',
    reviewedOn: '2026-12-22',
    sourceLabel: 'From blueprint: Online store, v0.1.0',
    note: 'Draft for the user\'s review. Not yet checked against a real project. Costs in days and weeks are estimates. Build-path notes come from research dated 2026-12-22; plans, prices and limits change, and items marked "not confirmed" were not found in the sources.',
    estimateNote:
      'Days, weeks and the cost words Low, Medium and High are draft estimates, not quotes. Check them against your own team and prices.',
  },
  title: 'Online store',
  shortName: 'Online store',
  summary:
    'One shop that sells products to shoppers: catalog, basket and checkout, payment, orders and shipping, tax and invoices, returns and refunds, with a back office for your team. Sized for a medium shop: up to about 5,000 products and 3,000 orders a month.',
  matchHints: [
    'store',
    'shop',
    'ecommerce',
    'e-commerce',
    'products',
    'cart',
    'checkout',
    'orders',
    'shipping',
    'inventory',
    'sell',
  ],
  forWhom: [
    'A brand or a retailer that sells its own products online to shoppers.',
    'A shop that needs its own stock, shipping, tax and refund rules.',
  ],
  notFor: [
    {
      when: 'You sell a handful of items and need nothing special.',
      instead: 'A hosted store builder. It is faster and cheaper to start.',
    },
    {
      when: 'A marketplace with many sellers (planned as a later blueprint).',
      instead:
        'Start without a blueprint, or wait for the marketplace blueprint.',
    },
    {
      when: 'You sell only digital downloads, courses or memberships.',
      instead: 'A course platform or the paid community blueprint.',
    },
    {
      when: 'Your goods are regulated (medicine, alcohol, weapons, age-limited items).',
      instead:
        'Start without a blueprint. Rules differ by country and need a specialist.',
    },
    {
      when: 'You expect more than about 10,000 orders a day at launch.',
      instead: 'A scale-first design. This blueprint is sized for medium.',
    },
  ],
  groups: [
    {
      id: 'shoppers',
      label: 'Shoppers',
      description: 'People who buy.',
      journeys: [
        {
          id: 'buy',
          title: 'Browse and buy',
          steps: [
            'Browse or search the catalog',
            'Add to the basket',
            'Enter address and choose shipping',
            'See the tax and the total, and pay',
            'Get a confirmation and a receipt or invoice',
          ],
        },
        {
          id: 'track',
          title: 'Track and return',
          steps: [
            'Follow the order and the tracking link',
            'Receive the parcel',
            'Ask for a return inside the window (optional: Reviews to rate it)',
            'Get a refund',
          ],
        },
        {
          id: 'account',
          title: 'Keep an account',
          steps: [
            'Create an account after a guest order, or before',
            'See past orders',
            'Save an address',
            'Delete the account',
          ],
        },
      ],
    },
    {
      id: 'staff',
      label: 'Store staff',
      description: 'Your own team.',
      journeys: [
        {
          id: 'catalog',
          title: 'Keep the shop up to date',
          steps: [
            'Add or edit a product and its variants',
            'Set price and stock',
            'Create a promo code (optional: Discounts)',
          ],
        },
        {
          id: 'fulfil',
          title: 'Fulfil an order',
          steps: [
            'See new paid orders',
            'Pack and print the label',
            'Mark shipped and send tracking',
          ],
        },
        {
          id: 'problem',
          title: 'Handle a return or a dispute',
          steps: [
            'Find the order',
            'Approve a return and restock',
            'Refund through the provider',
            'Answer a chargeback with evidence before the deadline',
            'Record the reason',
          ],
        },
      ],
    },
  ],
  parts: [
    {
      id: 'identity',
      name: 'Customer accounts and sign-in',
      class: 'adopt',
      vendorClass: 'managed sign-in service',
      role: 'Accounts for shoppers and sign-in for staff. A shopper can buy as a guest or create an account to see past orders and saved addresses. Staff roles are kept in Back office.',
      talksTo: ['cart', 'orders', 'backoffice'],
      removable: false,
      color: 'c1',
      glyph: 'I',
      grid: {
        col: 1,
        row: 1,
      },
      simple: {
        what: 'Lets shoppers and staff sign in.',
        meaning:
          'Shoppers who can follow an order and reorder come back more often. A weak staff sign-in puts every order at risk.',
      },
      pathMap: {
        supabase: {
          how: 'covered',
          note: 'Built in: email and password, email link, about 20 social providers, multi-factor for staff (app code or phone code). Guest checkout is your own flow. Not confirmed: passkeys.',
        },
        convex: {
          how: 'partly',
          note: 'Convex Auth v2 covers password, email link, passkey and four social providers; its docs do not mention multi-factor. Third-party sign-in providers (for example Clerk, WorkOS, Auth0) are the documented route for more. Guest checkout is your own flow.',
        },
        custom: {
          how: 'custom',
          note: 'You build sign-in, password reset, lockout and guest checkout yourself.',
        },
      },
    },
    {
      id: 'catalog',
      name: 'Catalog',
      class: 'build',
      role: 'Products, variants (for example size and colour), prices, pictures, categories and descriptions. Shoppers browse, filter and search. A variant is one version of a product with its own stock and sometimes its own price.',
      talksTo: [
        'cart',
        'inventory',
        'backoffice',
        'storage',
        'discounts',
        'reviews',
        'currency',
      ],
      removable: false,
      color: 'c2',
      glyph: 'C',
      grid: {
        col: 2,
        row: 1,
      },
      simple: {
        what: 'The list of what you sell, with prices and pictures.',
        meaning:
          'It is the shop window. Slow or confusing browsing costs sales.',
      },
      pathMap: {
        supabase: {
          how: 'covered',
          note: 'Tables, pictures in Storage and row rules that let anyone read products but only staff change them. Search quality beyond simple filters: not confirmed.',
        },
        convex: {
          how: 'covered',
          note: 'Document tables for products; live updates through the Convex client libraries. Search features: not confirmed.',
        },
        custom: {
          how: 'custom',
          note: 'You build the data model, the screens and the search.',
        },
      },
    },
    {
      id: 'cart',
      name: 'Cart and checkout',
      class: 'build',
      role: 'The basket, the address, the shipping choice, the tax shown (from Tax and invoices; Ptah gives no tax or legal advice), the payment and the confirmation page. The server checks every price, stock level and discount again at the last step. A price in the browser is never trusted.',
      talksTo: [
        'identity',
        'catalog',
        'inventory',
        'orders',
        'payments',
        'shipping',
        'tax',
        'discounts',
        'currency',
      ],
      removable: false,
      color: 'c3',
      glyph: 'K',
      grid: {
        col: 3,
        row: 1,
      },
      simple: {
        what: 'The steps from "add to basket" to "paid".',
        meaning:
          'Every extra step or error here loses buyers. A wrong price or a double charge costs money and trust.',
      },
      pathMap: {
        supabase: {
          how: 'partly',
          note: 'The database holds baskets and the server functions check prices. The checkout steps, address forms and error handling are yours.',
        },
        convex: {
          how: 'partly',
          note: 'Live updates keep a basket in step across devices when you use the Convex client libraries. Queries and mutations cannot call outside services; actions do. The checkout steps are yours.',
        },
        custom: {
          how: 'custom',
          note: 'You build the whole flow.',
        },
      },
    },
    {
      id: 'inventory',
      name: 'Inventory',
      class: 'build',
      role: 'Stock counts for each variant, a hold on stock while a shopper pays, a release of the hold when payment fails or time runs out, and a low-stock alert. The count and the hold must change together or two buyers can get the last item.',
      talksTo: ['catalog', 'cart', 'orders', 'returns', 'notify', 'backoffice'],
      removable: false,
      color: 'c4',
      glyph: 'V',
      grid: {
        col: 1,
        row: 2,
      },
      simple: {
        what: 'Counts what you have and stops you selling what you do not.',
        meaning:
          'Overselling means refunds and unhappy buyers. Not tracking means guessing.',
      },
      pathMap: {
        supabase: {
          how: 'partly',
          note: 'A relational database can change the stock count and the hold in one all-or-nothing step. The rules, the timeout of a hold and the alerts are yours. Cron is Beta.',
        },
        convex: {
          how: 'partly',
          note: 'Scheduled functions can release expired holds (a scheduled mutation runs exactly once). Whether a mutation is all-or-nothing is not confirmed in the research sources. The rules are yours.',
        },
        custom: {
          how: 'custom',
          note: 'You build the counts, the holds and the release job.',
        },
      },
    },
    {
      id: 'orders',
      name: 'Orders and fulfilment',
      class: 'build',
      role: 'An order has lines, an address, a payment state and a fulfilment state: new, paid, packed, shipped, delivered, cancelled. Staff pack, print labels and add tracking. Each change sends a notice and enters the audit log.',
      talksTo: [
        'identity',
        'cart',
        'inventory',
        'payments',
        'shipping',
        'tax',
        'returns',
        'notify',
        'backoffice',
        'carrier',
        'reviews',
        'subscriptions',
      ],
      removable: false,
      color: 'c5',
      glyph: 'O',
      grid: {
        col: 2,
        row: 2,
      },
      simple: {
        what: 'Follows each order from payment to the doorstep.',
        meaning: 'Late or lost orders become support work and bad reviews.',
      },
      pathMap: {
        supabase: {
          how: 'partly',
          note: 'Tables and background jobs are covered (Cron is Beta, Queues is Public Alpha). The order states, the picking screens and the carrier link are yours.',
        },
        convex: {
          how: 'partly',
          note: 'Tables and scheduled functions are covered. Scheduled actions run at most once with no automatic retry, so carrier calls need your own retry. The order states and screens are yours.',
        },
        custom: {
          how: 'custom',
          note: 'You build the states, the screens and the carrier link.',
        },
      },
    },
    {
      id: 'payments',
      name: 'Payments and refunds',
      class: 'adopt',
      vendorClass: 'payment provider with hosted checkout',
      role: "The shopper pays on a page the provider hosts, or in a form the provider supplies. This part keeps only the provider's ids and the state of each payment, refund and dispute. It never sees a card number.",
      talksTo: [
        'cart',
        'orders',
        'tax',
        'returns',
        'notify',
        'backoffice',
        'payment',
        'subscriptions',
        'currency',
      ],
      removable: false,
      color: 'c6',
      glyph: 'P',
      grid: {
        col: 3,
        row: 2,
      },
      simple: {
        what: 'Takes the money and gives it back when you refund.',
        meaning:
          'This is your income. It also holds the risk of fraud and chargebacks.',
      },
      pathMap: {
        supabase: {
          how: 'partly',
          note: "A payment webhook can be an Edge Function that reads the raw body and checks the provider's signature (official example). It has no duplicate-event protection, so keep processed event ids in a table. Refunds, disputes and reconciliation are yours.",
        },
        convex: {
          how: 'partly',
          note: 'A webhook is an HTTP action; there is no automatic retry. An official component lists checkout, subscriptions and data sync with signature checks. Not confirmed: one-time payments and refunds in that component. Actions run at most once, so webhook work must be safe to repeat.',
        },
        custom: {
          how: 'custom',
          note: 'You build the webhook endpoint, the payment states, refunds and reconciliation.',
        },
      },
    },
    {
      id: 'shipping',
      name: 'Shipping and delivery',
      class: 'build',
      role: 'Where you ship, what it costs (flat, by weight, free over a total, or live carrier rates), delivery estimates, labels and tracking links. Shipping to other countries can add duties and import tax for the shopper. Ptah gives no tax or legal advice.',
      talksTo: ['cart', 'orders', 'tax', 'backoffice', 'carrier'],
      removable: false,
      color: 'c7',
      glyph: 'H',
      grid: {
        col: 1,
        row: 3,
      },
      simple: {
        what: 'Works out how an order travels and what the shopper pays for it.',
        meaning:
          'Shipping cost is a top reason shoppers leave. Wrong rates cost you margin.',
      },
      pathMap: {
        supabase: {
          how: 'custom',
          note: 'Zones, rates and carrier calls are yours. Carrier calls run from Edge Functions (time cap 150 s on Free, 400 s on Pro).',
        },
        convex: {
          how: 'custom',
          note: 'Zones, rates and carrier calls are yours. Carrier calls are actions, which run at most once with no automatic retry.',
        },
        custom: {
          how: 'custom',
          note: 'You build the rules and the carrier connection.',
        },
      },
    },
    {
      id: 'tax',
      name: 'Tax and invoices',
      class: 'adopt',
      vendorClass: "tax calculation service or the payment provider's tax tool",
      role: "Works out the tax on each order from the product, the destination and the legal seller's registrations, and produces the invoice or receipt. Who owes the tax is decided by the legal seller. Ptah gives no tax or legal advice.",
      talksTo: [
        'cart',
        'orders',
        'payments',
        'shipping',
        'returns',
        'backoffice',
        'currency',
      ],
      removable: false,
      color: 'c8',
      glyph: 'X',
      grid: {
        col: 2,
        row: 3,
      },
      simple: {
        what: 'Adds the right sales tax or VAT and prints invoices.',
        meaning:
          'Wrong tax is a legal and money problem. Ptah gives no tax or legal advice.',
      },
      pathMap: {
        supabase: {
          how: 'gap',
          note: "No tax product was found in the sources read; not confirmed. You connect a tax service or the provider's tax tool.",
        },
        convex: {
          how: 'gap',
          note: "No tax product was found in the sources read; not confirmed. You connect a tax service or the provider's tax tool.",
        },
        custom: {
          how: 'custom',
          note: 'You connect a tax service or build the rules with a specialist.',
        },
      },
    },
    {
      id: 'returns',
      name: 'Returns, refunds and disputes',
      class: 'build',
      role: "A shopper asks to return an item inside the return window. Staff approve, the item comes back, stock is restored if it can be resold, and a refund goes through the payment provider. A chargeback is a reversal that the shopper's bank starts; the evidence goes to the provider before its deadline. Every step goes into the audit log.",
      talksTo: [
        'inventory',
        'orders',
        'payments',
        'tax',
        'notify',
        'backoffice',
      ],
      removable: false,
      color: 'c1',
      glyph: 'R',
      grid: {
        col: 3,
        row: 3,
      },
      simple: {
        what: 'Handles returns, refunds and bank disputes.',
        meaning:
          'A clear process protects your money and your reviews. Chargebacks have hard deadlines.',
      },
      pathMap: {
        supabase: {
          how: 'custom',
          note: 'Return states, refund logic and the evidence pack are yours. Database tables and functions hold them.',
        },
        convex: {
          how: 'custom',
          note: 'Return states, refund logic and the evidence pack are yours. Tables and functions hold them.',
        },
        custom: {
          how: 'custom',
          note: 'You build the return flow, the refund logic and the dispute handling.',
        },
      },
    },
    {
      id: 'notify',
      name: 'Notifications',
      class: 'adopt',
      vendorClass: 'transactional email service',
      role: 'Order confirmation, payment receipt, shipping and delivery notices, return and refund notices, password resets, and a low-stock alert for staff. Marketing mail is a separate list with its own consent.',
      talksTo: [
        'inventory',
        'orders',
        'payments',
        'returns',
        'email',
        'subscriptions',
      ],
      removable: false,
      color: 'c2',
      glyph: 'N',
      grid: {
        col: 1,
        row: 4,
      },
      simple: {
        what: 'Sends the emails shoppers expect about their order.',
        meaning: 'Missing emails create support questions and doubt.',
      },
      pathMap: {
        supabase: {
          how: 'partly',
          note: 'Sign-in emails are built in and a custom mail server can be set. The docs advise your own email provider before production. Order emails go through an outside service. Not confirmed: any other email product.',
        },
        convex: {
          how: 'partly',
          note: 'Actions can call an email service. No sender product was read. Not confirmed.',
        },
        custom: {
          how: 'custom',
          note: 'You connect an email service and build the templates and the send queue.',
        },
      },
    },
    {
      id: 'backoffice',
      name: 'Back office',
      class: 'build',
      role: 'The screens for your team: products, stock, orders, packing, customers, refunds, reports, and the audit log. Roles: owner, manager, fulfilment and support. Every money, stock and role action goes into the audit log with a reason.',
      talksTo: [
        'identity',
        'catalog',
        'inventory',
        'orders',
        'payments',
        'shipping',
        'tax',
        'returns',
        'discounts',
        'reviews',
        'subscriptions',
      ],
      removable: false,
      color: 'c3',
      glyph: 'A',
      grid: {
        col: 2,
        row: 4,
      },
      simple: {
        what: 'The control panel where your team runs the shop.',
        meaning: 'Without it, every change needs a developer.',
      },
      pathMap: {
        supabase: {
          how: 'partly',
          note: 'The platform dashboard is for developers, not for shop staff. Roles come from token claims and row rules; the screens and the audit table are yours.',
        },
        convex: {
          how: 'partly',
          note: "The platform dashboard is for developers, not for shop staff. Roles come from function checks; the screens and the audit table are yours. The team audit log covers Convex team actions, not your shop's.",
        },
        custom: {
          how: 'custom',
          note: 'You build the screens, the staff roles and the audit log.',
        },
      },
    },
    {
      id: 'payment',
      name: 'Payment provider',
      class: 'outside',
      role: 'Moves the card money, keeps card data, handles disputes and pays you out.',
      talksTo: ['payments'],
      removable: false,
      color: 'outside',
      glyph: 'M',
      grid: {
        col: 3,
        row: 4,
      },
      simple: {
        what: 'The outside company that handles card payments.',
        meaning:
          'You never store card numbers. Its fees and rules apply to every sale.',
      },
      pathMap: {
        supabase: {
          how: 'custom',
          note: 'An outside service on every path. You connect it yourself.',
        },
        convex: {
          how: 'custom',
          note: 'An outside service on every path. You connect it yourself.',
        },
        custom: {
          how: 'custom',
          note: 'An outside service on every path. You connect it yourself.',
        },
      },
    },
    {
      id: 'email',
      name: 'Email service',
      class: 'outside',
      role: 'Sends the notices.',
      talksTo: ['notify'],
      removable: false,
      color: 'outside',
      glyph: 'E',
      grid: {
        col: 1,
        row: 5,
      },
      simple: {
        what: 'The outside company that delivers your emails.',
        meaning: 'It decides whether emails reach the inbox.',
      },
      pathMap: {
        supabase: {
          how: 'custom',
          note: 'An outside service. Supabase lets you set a custom mail server for sign-in emails.',
        },
        convex: {
          how: 'custom',
          note: 'An outside service that actions call.',
        },
        custom: {
          how: 'custom',
          note: 'An outside service you connect yourself.',
        },
      },
    },
    {
      id: 'storage',
      name: 'File storage',
      class: 'outside',
      role: 'Stores product pictures and invoice files.',
      talksTo: ['catalog'],
      removable: false,
      color: 'outside',
      glyph: 'D',
      grid: {
        col: 2,
        row: 5,
      },
      simple: {
        what: 'The outside place where pictures and documents are kept.',
        meaning: 'Product pictures are public, invoices must not be.',
      },
      pathMap: {
        supabase: {
          how: 'covered',
          note: 'Storage: public buckets for pictures, private buckets with expiring links for invoices. Daily database backups do not include stored files. Picture resizing: not confirmed.',
        },
        convex: {
          how: 'partly',
          note: 'File links never expire, which suits product pictures. Private files such as invoices must go through an HTTP action that checks the caller.',
        },
        custom: {
          how: 'custom',
          note: 'You pick and run a storage service, a picture pipeline and the link rules.',
        },
      },
    },
    {
      id: 'carrier',
      name: 'Shipping carrier',
      class: 'outside',
      role: 'Moves the parcel and gives rates, labels and tracking.',
      talksTo: ['orders', 'shipping'],
      removable: false,
      color: 'outside',
      glyph: 'T',
      grid: {
        col: 3,
        row: 5,
      },
      simple: {
        what: 'The outside company that delivers parcels.',
        meaning: 'Its prices, delays and losses are yours to manage.',
      },
      pathMap: {
        supabase: {
          how: 'custom',
          note: 'An outside service on every path. You connect it yourself.',
        },
        convex: {
          how: 'custom',
          note: 'An outside service on every path. You connect it yourself.',
        },
        custom: {
          how: 'custom',
          note: 'An outside service on every path. You connect it yourself.',
        },
      },
    },
    {
      id: 'discounts',
      name: 'Discounts',
      class: 'build',
      role: 'Codes and automatic offers: percent or fixed amount, minimum basket, start and end date, limit of uses. The server applies them at checkout. Optional: off in the smaller first version.',
      talksTo: ['catalog', 'cart', 'backoffice'],
      removable: true,
      color: 'c4',
      glyph: 'F',
      grid: {
        col: 1,
        row: 6,
      },
      simple: {
        what: 'Promo codes and sale prices.',
        meaning:
          'They lift sales but can eat margin and attract abuse if the rules are loose.',
      },
      pathMap: {
        supabase: {
          how: 'custom',
          note: 'Rules are yours; the database and server functions hold them.',
        },
        convex: {
          how: 'custom',
          note: 'Rules are yours; tables and functions hold them.',
        },
        custom: {
          how: 'custom',
          note: 'You build the rules and the checks.',
        },
      },
    },
    {
      id: 'reviews',
      name: 'Reviews',
      class: 'build',
      role: 'A shopper who bought a product can rate and review it. Staff moderate and can reply. Reviews show on the product page. Optional: off in the smaller first version.',
      talksTo: ['catalog', 'orders', 'backoffice'],
      removable: true,
      color: 'c5',
      glyph: 'W',
      grid: {
        col: 2,
        row: 6,
      },
      simple: {
        what: 'Buyers rate and review what they bought.',
        meaning: 'Reviews build trust. Fake or abusive ones need moderation.',
      },
      pathMap: {
        supabase: {
          how: 'custom',
          note: 'Tables and moderation screens are yours. Row rules can limit reviews to buyers.',
        },
        convex: {
          how: 'custom',
          note: 'Tables and moderation screens are yours. Function checks can limit reviews to buyers.',
        },
        custom: {
          how: 'custom',
          note: 'You build the review flow and moderation.',
        },
      },
    },
    {
      id: 'subscriptions',
      name: 'Subscriptions',
      class: 'build',
      role: 'Repeat orders on a schedule, such as "every month". The provider charges the card, a job creates the next order, and the shopper can skip, pause or cancel. Optional: off in the smaller first version.',
      talksTo: ['orders', 'payments', 'notify', 'backoffice'],
      removable: true,
      color: 'c6',
      glyph: 'S',
      grid: {
        col: 3,
        row: 6,
      },
      simple: {
        what: 'Repeat orders on a schedule, like a monthly box.',
        meaning: 'Steady income, but failed cards and cancellations need care.',
      },
      pathMap: {
        supabase: {
          how: 'partly',
          note: 'The provider handles the charging; scheduled jobs create the next order (Cron is Beta). Skip, pause and failed-payment rules are yours.',
        },
        convex: {
          how: 'partly',
          note: 'An official component lists subscriptions; cron and scheduled functions are built in. Skip, pause and failed-payment rules are yours. Not confirmed: shipped-goods use of that component.',
        },
        custom: {
          how: 'custom',
          note: 'You build the schedule, the charge retry and the shopper screens.',
        },
      },
    },
    {
      id: 'currency',
      name: 'Multi-currency',
      class: 'build',
      role: "Prices in more than one currency, a rate rule, and checkout in the shopper's currency. Tax, invoice and payout rules multiply with each currency. Optional: off in the smaller first version.",
      talksTo: ['catalog', 'cart', 'payments', 'tax'],
      removable: true,
      color: 'c7',
      glyph: 'Y',
      grid: {
        col: 1,
        row: 7,
      },
      simple: {
        what: "Shows and charges prices in the shopper's own currency.",
        meaning:
          'It helps sales abroad, but tax and bank fees get more complex. Ptah gives no tax or legal advice.',
      },
      pathMap: {
        supabase: {
          how: 'custom',
          note: 'Price tables and rounding rules are yours.',
        },
        convex: {
          how: 'custom',
          note: 'Price tables and rounding rules are yours.',
        },
        custom: {
          how: 'custom',
          note: 'You build price tables, rate rules and rounding.',
        },
      },
    },
  ],
  entities: [
    {
      id: 'account',
      name: 'Account',
      ownerPartId: 'identity',
      note: 'One person. Email, name, saved addresses. A guest order has no account. Credentials live with the sign-in service.',
    },
    {
      id: 'product',
      name: 'Product and variant',
      ownerPartId: 'catalog',
      note: 'Name, description, pictures, category, variants with price and sku (stock code).',
    },
    {
      id: 'stock',
      name: 'Stock level and hold',
      ownerPartId: 'inventory',
      note: 'Count for each variant, holds with an expiry, a log of changes.',
    },
    {
      id: 'cart',
      name: 'Cart',
      ownerPartId: 'cart',
      note: 'Lines, the shopper or guest, the address, the chosen shipping. Not trusted for prices.',
    },
    {
      id: 'order',
      name: 'Order and lines',
      ownerPartId: 'orders',
      note: 'Lines with the price at the time of sale, address, payment state, fulfilment state, totals and tax.',
    },
    {
      id: 'shipment',
      name: 'Shipment',
      ownerPartId: 'shipping',
      note: 'Order, carrier, label, tracking number, state.',
    },
    {
      id: 'payment',
      name: 'Payment',
      ownerPartId: 'payments',
      note: 'Amount, state, provider ids. Never a card number.',
    },
    {
      id: 'tax-record',
      name: 'Tax record and invoice',
      ownerPartId: 'tax',
      note: 'Order, tax amounts by rate, invoice number, the data your countries require.',
    },
    {
      id: 'return',
      name: 'Return, refund and chargeback',
      ownerPartId: 'returns',
      note: 'Reason, state, amount, restock choice. A chargeback keeps its state and the evidence deadline.',
    },
    {
      id: 'notice',
      name: 'Notice',
      ownerPartId: 'notify',
      note: 'Template, recipient, send state. No message body kept beyond the retention period.',
    },
    {
      id: 'audit',
      name: 'Audit entry',
      ownerPartId: 'backoffice',
      note: 'Who, what, when, why. Append only.',
    },
    {
      id: 'discount',
      name: 'Discount and use',
      ownerPartId: 'discounts',
      note: 'Code or rule, amount, dates, use limits, uses by order.',
    },
    {
      id: 'review',
      name: 'Review',
      ownerPartId: 'reviews',
      note: 'Product, shopper, rating, text, state. Linked to a real order.',
    },
    {
      id: 'repeat',
      name: 'Repeat order',
      ownerPartId: 'subscriptions',
      note: 'Shopper, items, schedule, next date, state.',
    },
    {
      id: 'price',
      name: 'Price in a currency',
      ownerPartId: 'currency',
      note: 'Variant, currency, amount, rounding rule.',
    },
  ],
  decisions: [
    buildPathDecisionFor({
      affects: [
        'identity',
        'catalog',
        'cart',
        'inventory',
        'orders',
        'storage',
      ],
      mistakes: [
        'Choosing on price alone. Check the limits at your expected orders and pictures.',
        "Skipping the test that one shopper cannot read another's orders.",
      ],
      ask: 'Compare Supabase, Convex and a custom build for my online store. Which fits best and why?',
    }),
    {
      id: 'stores',
      title: 'One store or several?',
      explain:
        'A store here means one shop front with its own products, prices and branding. One system can serve several stores (for example two brands) if every record carries a store id. Adding that later means moving every record.',
      simple: {
        what: 'Decides if the system serves one shop or several brands.',
        meaning: 'Adding more shops later means changing every record.',
      },
      expensive: true,
      affects: ['catalog', 'orders', 'backoffice', 'identity'],
      options: [
        {
          id: 'one',
          label: 'One store',
          recommended: true,
          description: 'The simplest data model. Easiest to test and to run.',
          costNow: 'Low.',
          costLater: 'High if you later need a second store.',
        },
        {
          id: 'several',
          label: 'Several stores in one system',
          description:
            'Shared tables with a store id on every row. Each store has its own catalog, prices and staff.',
          costNow: 'Medium: every query checks the store id.',
          costLater: 'High.',
          simple: {
            label: 'Several shops in one system',
            meaning:
              'All shops share one system and every item says which shop it belongs to. Each shop has its own catalog, prices and staff.',
          },
        },
      ],
    },
    {
      id: 'datastore',
      title: 'Which data store holds the core records?',
      explain:
        'The data store keeps products, stock, orders and money records. Orders and stock must change together or not at all. Moving the store later means moving every record.',
      simple: {
        what: 'Decides where products, stock and orders live.',
        meaning:
          'Moving later is a project to move every record and can take weeks.',
      },
      expensive: true,
      affects: ['catalog', 'inventory', 'orders', 'payments'],
      options: [
        {
          id: 'relational',
          label: 'One relational database',
          recommended: true,
          description:
            'Orders, stock and money need clear relations and all-or-nothing updates. Reports are simple.',
          costNow: 'Low.',
          costLater: 'High.',
          simple: {
            label: 'One well-organised place for the data',
            meaning:
              'Orders, stock and money need clear links between records, and changes that either fully happen or not at all. Reports are simple.',
          },
        },
        {
          id: 'relational-search',
          label: 'Relational database plus a search service',
          description: 'Adds fast search and filters over a large catalog.',
          costNow: 'Medium: a second system to run.',
          costLater: 'Medium: it can be added later without moving records.',
          simple: {
            label: 'A well-organised place plus a search tool',
            meaning: 'Adds fast search and filters over a large catalog.',
          },
        },
        {
          id: 'document',
          label: 'A document database',
          description:
            'Fast to start. Weaker for reports and for stock and money records that must stay consistent.',
          costNow: 'Low.',
          costLater: 'High.',
          simple: {
            label: 'A flexible place for loose records',
            meaning:
              'Fast to start. Weaker for reports and for stock and money records that must stay consistent.',
          },
        },
      ],
    },
    {
      id: 'deployment',
      title: 'One program or separate services?',
      explain:
        'A program is one thing you deploy. Separate services are many programs that deploy on their own.',
      simple: {
        what: 'Decides whether the shop runs as one piece or many pieces.',
        meaning:
          'One piece is cheaper and faster to run. Splitting a live shop later takes weeks.',
      },
      expensive: true,
      affects: ['cart', 'orders', 'inventory', 'payments'],
      options: [
        {
          id: 'one',
          label: 'One program with internal modules',
          recommended: true,
          description:
            'One thing to deploy, watch and pay for. Modules mark where to split later.',
          costNow: 'Low.',
          costLater: 'High. Splitting a live system takes weeks.',
          simple: {
            label: 'One program, split into parts inside',
            meaning:
              'One thing to put online, watch and pay for. The parts inside are marked, so you can split them later.',
          },
        },
        {
          id: 'many',
          label: 'Separate services from day one',
          description:
            'Each part deploys alone. Fits teams that release on their own schedule.',
          costNow: 'About twice the setup. Needs someone to run it.',
          costLater: 'High.',
          simple: {
            label: 'Many small programs from day one',
            meaning:
              'Each part goes online on its own. Fits teams that release on their own schedule.',
          },
        },
      ],
    },
    {
      id: 'variants',
      title: 'How are products modelled?',
      explain:
        'A simple product has one price and one stock count. A product with variants has versions (size, colour) that each have their own stock and sometimes their own price. Orders refer to what was sold, so changing the model after orders exist means rewriting those records.',
      simple: {
        what: 'Decides if each item is one thing or a product with sizes and colours.',
        meaning:
          'Starting simple and adding variants later means rewriting old orders.',
      },
      expensive: false,
      expensiveAfter: 'first-users',
      affects: ['catalog', 'inventory', 'orders'],
      options: [
        {
          id: 'variants',
          label: 'Products with variants',
          recommended: true,
          description:
            'Covers size and colour. Stock is counted for each variant.',
          costNow: 'About 1 week more than simple products.',
          costLater: 'Low before launch. High after.',
        },
        {
          id: 'simple',
          label: 'Simple products only',
          description:
            'One price, one stock count. Fits a small range with no options.',
          costNow: 'Base cost.',
          costLater: 'High: orders must be rewritten when variants arrive.',
        },
      ],
    },
    {
      id: 'stock',
      title: 'How is stock counted at checkout?',
      explain:
        'A hold keeps items for a shopper while they pay. Without a hold, two shoppers can buy the last item. Without stock counting at all, you sell items you may not have.',
      simple: {
        what: 'Decides how you avoid selling the same last item twice.',
        meaning:
          'Selling stock you do not have means refunds and unhappy buyers.',
      },
      expensive: false,
      expensiveAfter: 'first-users',
      affects: ['inventory', 'cart', 'orders'],
      options: [
        {
          id: 'hold',
          label: 'Hold stock while the shopper pays',
          recommended: true,
          description:
            'The count drops when checkout starts and returns if payment fails or time runs out.',
          costNow: 'About 1 week.',
          costLater: 'Low before launch. Medium after.',
        },
        {
          id: 'after-payment',
          label: 'Count stock only after payment',
          description:
            'Simpler. Two buyers can pay for the last item; one must be refunded.',
          costNow: 'Low.',
          costLater: 'Medium.',
        },
        {
          id: 'none',
          label: 'No stock counting',
          description:
            'For made-to-order items or digital goods. You know your own capacity.',
          costNow: 'None.',
          costLater: 'High if you later need counts.',
        },
      ],
    },
    {
      id: 'auth',
      title: 'How do customers and staff sign in?',
      explain:
        'A sign-in service checks who a person is, resets passwords and blocks attacks. Changing it after launch is costly, because every account must move.',
      simple: {
        what: 'Decides who runs the sign-in: a ready service or your own code.',
        meaning:
          'Moving accounts after launch means asking every shopper to reset their password.',
      },
      expensive: false,
      expensiveAfter: 'first-users',
      affects: ['identity'],
      options: [
        {
          id: 'hosted',
          label: 'Managed sign-in service',
          recommended: true,
          description:
            'Email link, password and social sign-in. Multi-factor for staff. You still own your customer records.',
          costNow: 'About 2 days.',
          costLater: 'Low before launch. High after.',
          simple: {
            label: 'Managed sign-in service',
            meaning:
              'Email link, password and social sign-in. A second sign-in step for staff. You still own your customer records.',
          },
        },
        {
          id: 'own',
          label: 'Your own login',
          description:
            'Full control of data. You carry password reset, lockout and breach duty.',
          costNow: 'About 2 to 3 weeks.',
          costLater: 'Medium before launch. High after.',
          simple: {
            label: 'Your own login',
            meaning:
              'Full control of the data. You build password reset and the blocking of repeated wrong guesses, and you carry the duty if data leaks.',
          },
        },
      ],
    },
    {
      id: 'payments',
      title: 'How does the shopper pay?',
      explain:
        'A hosted checkout is a payment page run by the provider, so card numbers never reach your system. A card form inside your own page keeps the look, but you take on more of the card-industry security rules. Changing provider later means new payment records and new refund paths.',
      simple: {
        what: 'Decides where the shopper types their card details.',
        meaning:
          'A provider page keeps card data out of your system. Changing provider later is hard.',
      },
      expensive: false,
      expensiveAfter: 'first-users',
      affects: ['payments', 'cart', 'payment'],
      options: [
        {
          id: 'hosted',
          label: 'Provider-hosted checkout',
          recommended: true,
          description:
            'The provider shows the payment page or a secure card form. The least security work for you.',
          costNow: 'About 1 week.',
          costLater:
            'Low before launch. High after: refunds and records must move.',
          simple: {
            label: 'Payment page run by the provider',
            meaning:
              'The provider shows the payment page or a secure card form. The least security work for you.',
          },
        },
        {
          id: 'embedded',
          label: 'Card form embedded in your page',
          description: 'Fits a custom look. More security checks for you.',
          costNow: 'About 2 weeks.',
          costLater: 'High.',
          simple: {
            label: 'Card form inside your own page',
            meaning: 'Fits a custom look. More security checks for you.',
          },
        },
        {
          id: 'local',
          label: 'Local methods only (bank transfer, pay on delivery)',
          description:
            'Fits markets where cards are rare. More manual work to match payments and orders.',
          costNow: 'Medium.',
          costLater: 'High.',
        },
      ],
    },
    {
      id: 'legal-seller',
      title: 'Who is the legal seller to the shopper?',
      explain:
        "The legal seller is the party that sells the goods to the shopper. It owes the sales tax or VAT, issues the invoice, and carries returns, refunds and chargebacks. A chargeback is a reversal that the shopper's bank starts. It is costly to change after launch, because invoices, registrations and payment accounts must move. Rules differ by country and by kind of goods. Ptah gives no tax or legal advice. Confirm this with a tax adviser or a lawyer before you decide.",
      simple: {
        what: 'Decides which company sells to the shopper and owns tax, invoices and disputes.',
        meaning:
          'Changing it after launch means new registrations and moving every record. Ptah gives no tax or legal advice.',
      },
      expensive: true,
      affects: ['payments', 'tax', 'returns', 'backoffice'],
      options: [
        {
          id: 'your-company',
          label: 'Your company, with a tax tool',
          description:
            'You sell to the shopper. You register for tax where required, issue invoices and handle chargebacks. A tax tool calculates the rates.',
          costNow:
            'Medium to high: tax registration, invoice set-up and professional advice.',
          costLater:
            'Low before launch. High after: records and registrations must move.',
          simple: {
            label: 'Your company, with a tax tool',
            meaning:
              'You sell to the shopper. You register for tax where required, send invoices and handle disputed card payments. A tax tool calculates the rates.',
          },
        },
        {
          id: 'merchant-of-record',
          label: 'A merchant-of-record service',
          description:
            'A service sells to the shopper in its own name and handles tax, invoices and chargebacks. It takes a higher fee. Such services mostly serve digital goods; whether yours supports physical goods and your countries is not confirmed.',
          costNow: 'Medium: a higher fee on each sale.',
          costLater: 'Low before launch. High after.',
          simple: {
            label: 'A service sells for you',
            meaning:
              'A service sells to the shopper in its own name and handles tax, invoices and disputed card payments. It takes a higher fee. Such services mostly serve digital goods; whether yours supports physical goods and your countries is not confirmed.',
          },
        },
        {
          id: 'supplier',
          label: 'Your supplier sells and ships (dropshipping)',
          description:
            'The supplier ships; you or the supplier sell. Who owes tax and handles returns depends on the contract. Ask a lawyer.',
          costNow: 'Medium: contracts and professional advice.',
          costLater: 'High.',
          simple: {
            label: 'Your supplier sells and ships',
            meaning:
              'The supplier ships; you or the supplier sell. Who owes tax and handles returns depends on the contract. Ask a lawyer.',
          },
        },
      ],
    },
    {
      id: 'prices-tax',
      title: 'Are prices shown with tax included?',
      explain:
        "In some countries shoppers expect the tax to be in the price; in others it is added at checkout. The choice changes every price, every invoice and every refund amount. It must follow your countries' rules. Ptah gives no tax or legal advice. Confirm this with a tax adviser or a lawyer before you decide.",
      simple: {
        what: 'Decides whether the shelf price already includes tax.',
        meaning:
          'It changes every price and invoice. Ptah gives no tax or legal advice.',
      },
      expensive: false,
      expensiveAfter: 'first-users',
      affects: ['catalog', 'cart', 'tax'],
      options: [
        {
          id: 'included',
          label: 'Tax included in the price',
          description:
            'Common for shoppers who are consumers in some regions. The shown price is the paid price.',
          costNow: 'Low.',
          costLater: 'High: every price, invoice and refund changes.',
        },
        {
          id: 'added',
          label: 'Tax added at checkout',
          description:
            'Common where tax differs by state or country. The total is known at the last step.',
          costNow: 'Low.',
          costLater: 'High.',
        },
      ],
    },
    {
      id: 'fulfilment',
      title: 'Who packs and ships?',
      explain:
        'You can pack and ship yourself, hand stock to a fulfilment company that ships for you, or let a supplier ship. Each choice changes where stock is counted and how tracking reaches the shopper.',
      simple: {
        what: 'Decides who puts the parcel in the post.',
        meaning:
          'It sets your costs, your delivery times and where your stock count comes from.',
      },
      expensive: false,
      expensiveAfter: 'first-users',
      affects: ['orders', 'inventory', 'shipping', 'carrier'],
      options: [
        {
          id: 'self',
          label: 'You pack and ship',
          recommended: true,
          description:
            'Staff pack orders and print labels from the back office. You count stock.',
          costNow: 'Medium.',
          costLater: 'Medium.',
        },
        {
          id: 'fulfilment-company',
          label: 'A fulfilment company ships for you',
          description:
            'Stock sits in their warehouse. Orders go to them and tracking comes back.',
          costNow: 'Medium to high: an integration to build and test.',
          costLater: 'High.',
        },
        {
          id: 'supplier',
          label: 'Your supplier ships',
          description:
            'No stock on your side, but you depend on their stock and speed.',
          costNow: 'Medium.',
          costLater: 'High.',
        },
      ],
    },
    {
      id: 'files',
      title: 'How are pictures and invoices stored?',
      explain:
        'Object storage keeps files outside the database. Pictures can be public. Invoices need links that expire.',
      simple: {
        what: 'Decides where product pictures and invoices are kept.',
        meaning:
          'Pictures slow the shop if badly stored; invoices must stay private.',
      },
      expensive: false,
      affects: ['catalog', 'storage'],
      options: [
        {
          id: 'object',
          label: 'Object storage, public pictures, private invoices',
          recommended: true,
          description:
            'Size and type limits. Pictures served by a content network. Invoices through expiring links.',
          costNow: 'About 2 days.',
          costLater: 'Low.',
          simple: {
            label: 'Stored files: public pictures, private invoices',
            meaning:
              'Size and type limits. Pictures load fast from nearby copies. Invoices are reached through links that expire.',
          },
        },
        {
          id: 'none',
          label: 'Pictures by link to an outside host',
          description: 'No storage to run. You rely on the outside host.',
          costNow: 'None.',
          costLater: 'Medium.',
        },
      ],
    },
  ],
  crossCutting: [
    {
      id: 'signin',
      concern: 'Sign-in',
      approach:
        'A managed sign-in service. Email link, password and social sign-in. Guest checkout does not need an account. Multi-factor for all staff.',
      decisionId: 'auth',
    },
    {
      id: 'authz',
      concern: 'Authorization',
      approach:
        'Shoppers see only their own orders. Staff roles: owner, manager, fulfilment, support. One policy function answers every access question. Money actions need manager or owner.',
    },
    {
      id: 'money',
      concern: 'Money and prices',
      approach:
        'Amounts are stored as whole units of the smallest coin (for example cents), never as decimals. The server computes every total; the browser is never trusted. An order keeps the price, the tax and the rounding it was sold at.',
      decisionId: 'prices-tax',
    },
    {
      id: 'stock',
      concern: 'Stock and overselling',
      approach:
        'The count and the hold change in one all-or-nothing step. Expired holds are released by a job. A low-stock alert goes to staff.',
      decisionId: 'stock',
    },
    {
      id: 'pay',
      concern: 'Payments, refunds and chargebacks',
      approach:
        "The provider holds card data. Webhooks are verified and safe to repeat. A refund is a provider call plus an order update, recorded in the audit log. A chargeback is a reversal that the shopper's bank starts. The provider sends a webhook. The order is flagged, evidence (proof of delivery, messages, invoice) goes to the provider before the deadline, and the case goes into the audit log. The legal seller decides who bears the loss and the fee.",
      decisionId: 'payments',
    },
    {
      id: 'tax',
      concern: 'Tax and invoices',
      approach:
        'The legal seller decides who owes sales tax or VAT and who issues the invoice. Each order gets an invoice or a receipt with the data your countries require. Tax rates come from a tax tool, the provider or a service, by product and destination. Know who registers, who collects and who files in each country, including sales to other countries. Tax rules differ by country and by kind of goods and change. Confirm these questions with a tax adviser or a lawyer before launch. Ptah gives no tax or legal advice.',
      decisionId: 'legal-seller',
    },
    {
      id: 'shipping',
      concern: 'Shipping and returns policy',
      approach:
        'The return window, who pays the return label and which goods cannot be returned are written on the site before launch. Consumer rights differ by country. A lawyer checks the text. Ptah gives no legal advice.',
      decisionId: 'fulfilment',
    },
    {
      id: 'email',
      concern: 'Email',
      approach:
        'Transactional notices only at first. Marketing mail needs an unsubscribe link and a consent record.',
    },
    {
      id: 'files',
      concern: 'Files',
      approach:
        'Object storage, public pictures, private invoices with signed links, size and type limits, one bucket per environment.',
      decisionId: 'files',
    },
    {
      id: 'audit',
      concern: 'Audit',
      approach:
        'Append-only log for money, stock, role and staff actions. Kept for the period your country requires.',
    },
    {
      id: 'backup',
      concern: 'Backups',
      approach:
        'Daily database backup, 30-day retention, and a restore test before launch. Check whether stored files are in the backup: on the Supabase path they are not.',
    },
    {
      id: 'observe',
      concern: 'Observability',
      approach:
        'Structured logs, error tracking, an uptime check and an alert when payment webhooks fail or when paid orders do not reach the back office.',
    },
    {
      id: 'privacy',
      concern: 'Privacy',
      approach:
        'Collect the minimum. A shopper can export and delete their data, except records the law makes you keep. Marketing needs consent. Rules for cookies, consent and retention differ by country and are a gap you fill. Ptah gives no legal advice.',
    },
    {
      id: 'abuse',
      concern: 'Fraud and abuse',
      approach:
        "Rate limits and bot checks on checkout, sign-in and discount codes. Watch for card testing (many small attempts with stolen cards). The provider's fraud tools help; set a rule for orders you review by hand.",
    },
  ],
  gaps: [
    {
      id: 'name',
      label: 'Project name',
      kind: 'text',
      why: 'Used for the folder, the repository and the first screen.',
    },
    {
      id: 'products',
      label: 'What you sell',
      kind: 'text',
      why: 'Physical goods, digital goods or both; how many products; whether they have sizes or colours. It changes stock, shipping, tax and the legal seller.',
    },
    {
      id: 'groups',
      label: 'User groups',
      kind: 'list',
      why: 'The blueprint assumes shoppers and store staff. Add or remove groups.',
      prefill: ['Shoppers', 'Store staff'],
    },
    {
      id: 'countries',
      label: 'Countries you sell to and ship from',
      kind: 'text',
      why: 'Decides which payment providers can work, tax and consumer rules, currency and carriers. Confirm tax questions with a professional.',
    },
    {
      id: 'shipping',
      label: 'Shipping method and prices',
      kind: 'text',
      why: 'Flat rate, by weight, free over an amount, or live carrier rates; which carrier.',
    },
    {
      id: 'returns',
      label: 'Return window and rules',
      kind: 'text',
      why: 'Sets the return flow, the refund steps and how chargebacks are handled. Consumer rights differ by country.',
    },
    {
      id: 'scale',
      label: 'Orders each month in the first year',
      kind: 'text',
      why: 'Changes hosting and cost. The blueprint is sized for up to about 5,000 products and about 3,000 orders a month.',
    },
    {
      id: 'deadline',
      label: 'Deadline',
      kind: 'text',
      why: 'Checked against the roadmap.',
    },
    {
      id: 'features',
      label: 'Features in or out',
      kind: 'features',
      why: 'The smaller first version is the recommendation. Each optional feature you turn on adds a part to the map and weeks to the roadmap.',
    },
  ],
  // Needs: product-kind knowledge for the build-path suggestion. The user's
  // own facts override each one.
  // - relationalData high: products, variants, stock, orders and prices
  //   link to each other, and the shop owner needs sales reports.
  // - liveScreens low: a shopper rarely needs a screen that updates live;
  //   a page reload is enough for most steps.
  // - specialRules high: tax, shipping, stock holds and rounding per currency
  //   are custom logic on every path.
  needs: {
    relationalData: 'high',
    liveScreens: 'low',
    specialRules: 'high',
  },
  features: [
    {
      id: 'catalog',
      label: 'Catalog',
      summary: 'Products, variants, prices and pictures.',
      kind: 'core',
      partIds: ['catalog'],
      roadmapItemIds: [],
    },
    {
      id: 'checkout',
      label: 'Cart and checkout',
      summary: 'Basket, address, shipping, tax and payment.',
      kind: 'core',
      partIds: ['cart'],
      roadmapItemIds: [],
    },
    {
      id: 'orders',
      label: 'Orders and fulfilment',
      summary: 'From payment to delivery.',
      kind: 'core',
      partIds: ['orders'],
      roadmapItemIds: [],
    },
    {
      id: 'returns',
      label: 'Returns, refunds and chargebacks',
      summary: 'The process when a buyer wants money back.',
      kind: 'core',
      partIds: ['returns'],
      roadmapItemIds: [],
    },
    {
      id: 'discounts',
      label: 'Discounts',
      summary: 'Promo codes and automatic offers.',
      kind: 'optional',
      partIds: ['discounts'],
      roadmapItemIds: ['r7'],
      weeksAdded: 2,
    },
    {
      id: 'reviews',
      label: 'Reviews',
      summary: 'Buyers rate and review products.',
      kind: 'optional',
      partIds: ['reviews'],
      roadmapItemIds: ['r8'],
      weeksAdded: 2,
    },
    {
      id: 'subscriptions',
      label: 'Subscriptions',
      summary: 'Repeat orders on a schedule.',
      kind: 'optional',
      partIds: ['subscriptions'],
      roadmapItemIds: ['r9'],
      weeksAdded: 3,
    },
    {
      id: 'currency',
      label: 'Multi-currency',
      summary: 'Prices and checkout in more than one currency.',
      kind: 'optional',
      partIds: ['currency'],
      roadmapItemIds: ['r10'],
      weeksAdded: 3,
    },
  ],
  scope: {
    v1: [
      'Catalog with products, variants, prices and pictures',
      'Cart and checkout with guest purchase',
      'Payment by card through a hosted page',
      'Stock holds so the last item is not sold twice',
      'Shipping rates and tax set-up, confirmed with a professional',
      'Invoices and receipts',
      'Orders, packing and tracking',
      'Returns, refunds and chargebacks',
      'Back office for products, orders and refunds, with an audit log',
      'Order notices by email',
    ],
    notYet: [
      {
        item: 'Mobile app',
        reason: 'The web shop must work on a phone first.',
        unblocks: 'After 3 months of web usage data.',
      },
      {
        item: 'Gift cards and store credit',
        reason: 'Needs fraud checks and accounting rules.',
        unblocks: 'After refunds are stable.',
      },
      {
        item: 'Loyalty points and referrals',
        reason: 'Needs fraud checks.',
        unblocks: 'After discounts are in use.',
      },
      {
        item: 'Pre-orders and back-orders',
        reason: 'Changes stock and payment timing.',
        unblocks: 'When a product needs it.',
      },
      {
        item: 'Bundles and kits',
        reason: 'Stock of the parts must follow the bundle.',
        unblocks: 'After stock holds are stable.',
      },
      {
        item: 'Selling on outside marketplaces',
        reason: 'Stock must sync in both directions.',
        unblocks: 'After stock counts are stable.',
      },
      {
        item: 'Public API',
        reason: 'No outside caller yet.',
        unblocks: 'When a partner needs it.',
      },
    ],
    v1Note:
      'The smaller first version has no optional feature. This is the recommendation. Add discounts, reviews, subscriptions or more currencies after launch, or turn them on in the next step.',
  },
  roadmap: [
    {
      id: 'r1',
      label: 'Foundation',
      weeks: 'Weeks 1 to 2',
      startWeek: 1,
      endWeek: 2,
      items: ['Sign-in, guest checkout, staff roles', 'Back office shell'],
      dependsOnDecisions: ['auth', 'datastore', 'deployment', 'stores'],
      dependsOnParts: ['identity', 'backoffice'],
    },
    {
      id: 'r1-access-rules',
      label: 'Access rules and tests',
      weeks: 'Weeks 2 to 3',
      items: [
        'Write access rules for customer and order data',
        "Test that one shopper cannot read another shopper's orders",
      ],
      dependsOnDecisions: ['build-path'],
      dependsOnParts: ['identity'],
      paths: ['supabase'],
      startWeek: 2,
      endWeek: 3,
    },
    {
      id: 'r1-function-checks',
      label: 'Access checks in code',
      weeks: 'Weeks 2 to 3',
      items: [
        'Write the access check in every function',
        "Test that one shopper cannot read another shopper's orders",
      ],
      dependsOnDecisions: ['build-path'],
      dependsOnParts: ['identity'],
      paths: ['convex'],
      startWeek: 2,
      endWeek: 3,
    },
    {
      id: 'r1-custom',
      label: 'Set up your own services',
      weeks: 'Weeks 1 to 4',
      items: [
        'Choose and set up your own sign-in, data, files and hosting',
        'Write the access rules in your own code',
      ],
      dependsOnDecisions: ['build-path', 'deployment'],
      dependsOnParts: ['identity'],
      paths: ['custom'],
      startWeek: 1,
      endWeek: 4,
    },
    {
      id: 'r2',
      label: 'Catalog and stock',
      weeks: 'Weeks 3 to 4',
      startWeek: 3,
      endWeek: 4,
      items: ['Products, variants, pictures', 'Stock counts and holds'],
      dependsOnDecisions: ['variants', 'stock', 'files'],
      dependsOnParts: ['catalog', 'inventory', 'storage'],
    },
    {
      id: 'r3',
      label: 'Checkout and payments',
      weeks: 'Weeks 5 to 7',
      startWeek: 5,
      endWeek: 7,
      items: [
        'Cart and checkout steps',
        'Payment page, webhooks, receipts',
        'Server-side price and stock checks',
      ],
      dependsOnDecisions: ['payments', 'legal-seller'],
      dependsOnParts: ['cart', 'payments'],
    },
    {
      id: 'r4',
      label: 'Shipping and tax',
      weeks: 'Weeks 8 to 9',
      startWeek: 8,
      endWeek: 9,
      items: [
        'Zones and rates',
        'Tax calculation, invoices',
        'Tax set-up confirmed with a professional',
      ],
      dependsOnDecisions: ['legal-seller', 'prices-tax', 'fulfilment'],
      dependsOnParts: ['shipping', 'tax', 'carrier'],
    },
    {
      id: 'r5',
      label: 'Orders and fulfilment',
      weeks: 'Weeks 10 to 11',
      startWeek: 10,
      endWeek: 11,
      items: [
        'Order states, packing, labels, tracking',
        'Order notices by email',
      ],
      dependsOnDecisions: ['fulfilment'],
      dependsOnParts: ['orders', 'notify'],
    },
    {
      id: 'r6',
      label: 'Returns, refunds and chargebacks',
      weeks: 'Weeks 12 to 13',
      startWeek: 12,
      endWeek: 13,
      items: [
        'Return requests and approval',
        'Refund and restock',
        'Chargeback evidence flow',
        'Audit log review',
      ],
      dependsOnDecisions: ['payments', 'legal-seller'],
      dependsOnParts: ['returns'],
    },
    {
      id: 'r7',
      label: 'Discounts',
      weeks: 'Adds about 2 weeks',
      startWeek: 16,
      endWeek: 17,
      items: ['Codes and automatic offers', 'Use limits and dates'],
      dependsOnDecisions: [],
      dependsOnParts: ['discounts'],
    },
    {
      id: 'r8',
      label: 'Reviews',
      weeks: 'Adds about 2 weeks',
      startWeek: 18,
      endWeek: 19,
      items: ['Buyer-only reviews', 'Moderation and replies'],
      dependsOnDecisions: [],
      dependsOnParts: ['reviews'],
    },
    {
      id: 'r9',
      label: 'Subscriptions',
      weeks: 'Adds about 3 weeks',
      startWeek: 20,
      endWeek: 22,
      items: [
        'Repeat order schedule',
        'Skip, pause and cancel',
        'Failed card handling',
      ],
      dependsOnDecisions: [],
      dependsOnParts: ['subscriptions'],
    },
    {
      id: 'r10',
      label: 'Multi-currency',
      weeks: 'Adds about 3 weeks',
      startWeek: 23,
      endWeek: 25,
      items: [
        'Prices in each currency',
        'Checkout and invoices in each currency',
        'Tax and rounding checks',
      ],
      dependsOnDecisions: ['prices-tax', 'legal-seller'],
      dependsOnParts: ['currency'],
    },
    {
      id: 'r11',
      label: 'Hardening and launch',
      weeks: 'Weeks 14 to 15',
      startWeek: 14,
      endWeek: 15,
      items: [
        'Backup restore test',
        'Checkout load test',
        'Alerts, privacy export',
        'Launch checklist',
      ],
      dependsOnDecisions: [],
      dependsOnParts: [],
      followsOptional: true,
    },
  ],
  risks: [
    {
      id: 'risk-tax',
      label: 'Tax and prices are not settled',
      kind: 'money',
      level: 'high',
      why: 'Tax rates, tax-inclusive prices and who sells to the shopper are not settled (estimate). Rules differ by country. Ptah gives no tax or legal advice. Ask a tax adviser or a lawyer.',
      decisionId: 'prices-tax',
    },
    {
      id: 'risk-stock',
      label: 'Two shoppers can buy the last item',
      kind: 'money',
      level: 'medium',
      why: 'Without a stock hold at checkout, two shoppers can buy the last item. Refunds and apologies cost money (estimate).',
      decisionId: 'stock',
    },
    {
      id: 'risk-time',
      label: 'The core plan fills about 15 weeks',
      kind: 'time',
      level: 'medium',
      why: 'The core plan fills about 15 weeks (estimate). Each optional feature adds weeks and moves the launch.',
      decisionId: 'build-path',
    },
    {
      id: 'risk-cost',
      label: 'Platform cost grows with orders',
      kind: 'money',
      level: 'medium',
      why: 'Free plans do not fit a live shop. Cost grows with orders, pictures and traffic (estimate). Check current terms.',
      decisionId: 'build-path',
    },
  ],
  terms: [],
};
